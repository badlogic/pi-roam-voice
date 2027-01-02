// What is read aloud of the agent's answers, for the page's engine (`engine.ts`) and a talk on the server (`talking.ts`):
// which answers count, their sentences as they are written, how many of them the room has at a time and in which pieces,
// what was asked and heard lately (to tell its echo from somebody's words), and what stops being read when it is cut.

import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { responses } from "./answers.ts";
import { CHARS_PER_SECOND, LATE_MS, type Sounded } from "./interruption.ts";
import type { RoomCommand } from "./protocol.ts";
import { inOneGo, SpeechChunker } from "./speech-text.ts";

/** A sentence whose speech has not ended this long after it was asked for is given up (the room queues them). */
const SPEAK_TIMEOUT_MS = 120_000;
/**
 * How many sentences wait in the room at a time; the rest wait here. The room refuses more than 32 pending, and an answer
 * committed at once can bring more: each refused sentence was a gap in the speech.
 */
const MAX_IN_ROOM = 8;
/** How long, and how many of, the sentences asked of the room count for the echo check. */
const SPOKEN_KEPT_MS = 60_000;
const SPOKEN_KEPT = 40;
/** How many answer keys are kept as not to be read: older answers are below the baseline or done anyway. */
const KEPT_ANSWERS = 200;

/** Adds `key` to `set`, dropping the oldest beyond KEPT_ANSWERS (a Set keeps insertion order). */
function remember(set: Set<string>, key: string): void {
	set.delete(key);
	set.add(key);
	for (const old of set) {
		if (set.size <= KEPT_ANSWERS) break;
		set.delete(old);
	}
}

/** A text played: from when, until when once it ended, and how far its sound goes that is there. */
type Played = { id: string; text: string; from: number; to: number | undefined; until: number };

/** What of `one` was heard at `at`: the share of its text whose sound was played, in whole words. */
function heardOf({ text, from, to, until }: Played, at: number): string {
	// While more of it comes, its length is a guess from its text.
	const length = to === undefined ? Math.max(until - from, (text.length / CHARS_PER_SECOND) * 1000) : to - from;
	const share = length <= 0 ? 1 : (at - from) / length;
	if (share >= 1) return text;
	return text.slice(0, Math.max(0, Math.ceil(share * text.length))).replace(/\S*$/u, "");
}

const answerOf = (id: string) => id.slice(0, Math.max(0, id.lastIndexOf("-")));

/** The answers that were there when it began: up to an entry, and the one being written then. */
export type Baseline = { readonly entry: number; readonly live: string | undefined };

export function baselineOf(view: ConversationView): Baseline {
	return {
		entry: view.entries.reduce((last, { id }) => Math.max(last, id), -1),
		live: responses(view).find((answer) => !answer.done)?.key,
	};
}

/** How far it was, for the next one to go on: what was read, and after how many sentences of what was begun. */
export type ReadSoFar = {
	readonly baseline: Baseline | undefined;
	readonly read: readonly string[];
	readonly begun: readonly (readonly [answer: string, sentences: number])[];
};

export type ReadingDeps = {
	send(command: RoomCommand): void;
	/** The room is connected: what is asked of it otherwise is lost, not waited for. */
	isOpen(): boolean;
	/** Nothing is asked of the room for now (somebody is speaking). */
	isHeld?(): boolean;
	/** What is new is passed over, not read later. */
	isMuted?(): boolean;
	/** Called before a text is asked of the room. */
	before?(text: string): void;
	/** A sentence was given up. */
	gaveUp(id: string): void;
	log(message: string): void;
};

export class Reading {
	readonly #deps: ReadingDeps;
	/** Answers never to read: those present when it began, finished ones, and those talked over. */
	readonly #skip = new Set<string>();
	readonly #chunkers = new Map<string, SpeechChunker>();
	#baseline: Baseline | undefined;
	/** Utterances asked for or started in the room, and not ended, with their give-up timers. */
	readonly #outstanding = new Map<string, ReturnType<typeof setTimeout>>();
	/** The sentences not yet sent to the room (MAX_IN_ROOM are there), in order. */
	readonly #unsent: { id: string; answer: string; text: string }[] = [];
	/** Each text asked for, by its utterance id, until it was said. */
	readonly #texts = new Map<string, string>();
	/** Answers (by key) whose speech is no longer played: talked over, tapped, superseded. */
	readonly #silenced = new Set<string>();
	/** The next sentence number per answer (the utterances' ids). */
	readonly #index = new Map<string, number>();
	/** The sentences of an answer that were read before it began: left out. */
	readonly #before = new Map<string, number>();
	/** The sentences asked of the room lately, with when (the echo check's words). */
	readonly #spoken: { text: string; at: number }[] = [];
	/** The sentences played lately, and when: from their first audio on (`isShortEcho`). */
	readonly #sounded: Played[] = [];

	constructor(deps: ReadingDeps) {
		this.#deps = deps;
	}

	/** Something is asked for and not ended, or waits for its turn. */
	get isAsked(): boolean {
		return this.#outstanding.size > 0 || this.#unsent.length > 0;
	}

	/** The room has something of it. */
	get isInRoom(): boolean {
		return this.#outstanding.size > 0;
	}

	/** An answer is being written, and read. */
	get isFollowing(): boolean {
		return this.#chunkers.size > 0;
	}

	get sounded(): readonly Sounded[] {
		return this.#sounded;
	}

	/** Begins anew; `from`: all that is answered from now on, or what comes after the first view it is given. */
	begin(from?: Baseline): void {
		this.forget();
		this.#baseline = from;
	}

	/** It knows which answers were there before it. */
	get isPrimed(): boolean {
		return this.#baseline !== undefined;
	}

	/** Goes on where another one was. */
	resume({ baseline, read, begun }: ReadSoFar): void {
		this.forget();
		this.#baseline = baseline;
		for (const answer of read) this.#skip.add(answer);
		for (const [answer, sentences] of begun) this.#before.set(answer, sentences);
	}

	/** Every answer after `baseline`, whatever was there before. */
	set baseline(baseline: Baseline) {
		this.#baseline = baseline;
	}

	/** Takes the answers in `view` as there before it began. */
	prime(view: ConversationView, when: string): void {
		const baseline = baselineOf(view);
		this.#baseline = baseline;
		this.#deps.log(
			`primed ${when}: ${responses(view).length} answers present, up to entry ${baseline.entry}${baseline.live ? `, streaming ${baseline.live}` : ""}`,
		);
	}

	forget(): void {
		this.drop();
		this.#skip.clear();
		this.#chunkers.clear();
		this.#silenced.clear();
		this.#index.clear();
		this.#before.clear();
		this.#baseline = undefined;
	}

	/** How far it is. */
	left(): ReadSoFar {
		const now = Date.now();
		const begun = new Map<string, number>();
		// What waits, is made, or still sounds.
		const open = [...this.#outstanding.keys(), ...this.#unsent.map(({ id }) => id)];
		for (const { id, to } of this.#sounded) if (to === undefined || to > now) open.push(id);
		for (const answer of [...open.map(answerOf), ...this.#chunkers.keys()])
			if (!this.#silenced.has(answer)) begun.set(answer, this.#index.get(answer) ?? Number.POSITIVE_INFINITY);
		for (const id of open) {
			const answer = answerOf(id);
			const index = Number(id.slice(id.lastIndexOf("-") + 1));
			if (begun.has(answer)) begun.set(answer, Math.min(begun.get(answer)!, index));
		}
		return {
			baseline: this.#baseline,
			read: [...this.#skip].filter((answer) => !begun.has(answer)),
			begun: [...begun].filter(([, sentences]) => Number.isFinite(sentences)),
		};
	}

	/** Reads what is new of the answers in `view`. Only answers that start after it did are read. */
	follow(view: ConversationView): void {
		if (!this.#baseline) this.prime(view, "on the first view");
		const baseline = this.#baseline;
		for (const answer of responses(view)) {
			if (this.#skip.has(answer.key)) continue;
			if (
				baseline &&
				(answer.key === baseline.live || (answer.entry !== undefined && answer.entry <= baseline.entry))
			) {
				remember(this.#skip, answer.key);
				continue;
			}
			let chunker = this.#chunkers.get(answer.key);
			if (!chunker) {
				chunker = new SpeechChunker();
				this.#chunkers.set(answer.key, chunker);
				this.#deps.log(`answer ${answer.key}: new${answer.entry === undefined ? "" : ` (entry ${answer.entry})`}`);
			}
			const sentences = chunker.push(answer.text, answer.done || answer.closed);
			const before = this.#before.get(answer.key) ?? 0;
			if (before > 0) {
				const gone = sentences.splice(0, before).length;
				this.#before.set(answer.key, before - gone);
				this.#index.set(answer.key, (this.#index.get(answer.key) ?? 0) + gone);
			}
			if (sentences.length > 0) this.say(answer.key, sentences);
			if (sentences.length > 0 || answer.done)
				this.#deps.log(`answer ${answer.key}: ${sentences.length} sentences queued${answer.done ? ", done" : ""}`);
			if (answer.done) {
				this.#chunkers.delete(answer.key);
				this.#index.delete(answer.key);
				remember(this.#skip, answer.key);
			}
		}
	}

	/** Has the room say the next sentences of `answer`, each under its stable id. */
	say(answer: string, texts: readonly string[]): void {
		for (const text of texts) {
			const index = this.#index.get(answer) ?? 0;
			this.#index.set(answer, index + 1);
			if (this.#deps.isMuted?.()) continue;
			const id = `${answer}-${index}`;
			if (!this.#deps.isOpen()) {
				this.#deps.log(`sentence ${id}: room not connected, skipped`);
				continue;
			}
			this.#unsent.push({ id, answer, text });
		}
		this.fill();
	}

	/** Sends waiting sentences while the room holds fewer than MAX_IN_ROOM of them. */
	fill(): void {
		while (this.#outstanding.size < MAX_IN_ROOM && !this.#deps.isHeld?.()) {
			const first = this.#unsent[0];
			if (!first) return;
			const { id, answer } = first;
			// Nothing is being said: what is there of the answer goes as one text, under the first sentence's id.
			const other = this.#unsent.findIndex((one) => one.answer !== answer);
			const waiting = this.#unsent.slice(0, this.#outstanding.size > 0 ? 1 : other < 0 ? undefined : other);
			const { count, text } = inOneGo(waiting.map((one) => one.text));
			this.#unsent.splice(0, count);
			this.#texts.set(id, text);
			this.started(id);
			this.#deps.before?.(text);
			this.#deps.send({ type: "speak", id, text });
			this.#spoken.push({ text, at: Date.now() });
			if (this.#spoken.length > SPOKEN_KEPT) this.#spoken.splice(0, this.#spoken.length - SPOKEN_KEPT);
			this.#deps.log(`sentence ${id}: ${text.length} chars, asked${count > 1 ? ` (${count} together)` : ""}`);
		}
	}

	/** An utterance to wait for (asked, or started in the room), given up if it never ends. */
	started(id: string): void {
		if (this.#outstanding.has(id)) return;
		this.#outstanding.set(
			id,
			setTimeout(() => {
				if (!this.#outstanding.has(id)) return;
				this.#deps.log(`sentence ${id}: never ended; given up`);
				this.#deps.gaveUp(id);
			}, SPEAK_TIMEOUT_MS),
		);
	}

	/** The room is through with `id`, whose sound ends at `until`; whether it was waited for. */
	ended(id: string, until: number): boolean {
		clearTimeout(this.#outstanding.get(id));
		const sounded = this.#sounded.find((one) => one.id === id);
		if (sounded) sounded.to = until;
		if (!this.#outstanding.delete(id)) return false;
		this.#texts.delete(id);
		return true;
	}

	/** The text asked for as `id`, until it was said. */
	textOf(id: string): string | undefined {
		return this.#texts.get(id);
	}

	/** Whether sound of `id` is to be played: waited for, and not talked over. */
	isHeard(id: string): boolean {
		return this.#outstanding.has(id) && !this.isSilenced(id);
	}

	isSilenced(id: string): boolean {
		const answer = answerOf(id);
		return answer !== "" && this.#silenced.has(answer);
	}

	/** Sound of `id` arrived that is heard from `from` on, until `until` where that is known. */
	sounds(id: string, from: number, until = from): void {
		const known = this.#sounded.find((one) => one.id === id);
		if (known !== undefined) {
			known.until = until;
			return;
		}
		const text = this.#texts.get(id);
		if (text === undefined) return;
		this.#sounded.push({ id, text, from, to: undefined, until });
		if (this.#sounded.length > SPOKEN_KEPT) this.#sounded.shift();
	}

	/** Reads no more of the answers known so far; `view` has them. What is being said is `drop`'s. */
	silence(view: ConversationView | null, reason: string): void {
		if (this.isAsked || this.#chunkers.size > 0)
			this.#deps.log(`muted (${reason}): ${[...this.#chunkers.keys()].join(", ") || "the queue"}`);
		const known = [...this.#chunkers.keys(), ...(view ? responses(view).map(({ key }) => key) : [])];
		for (const answer of known) remember(this.#skip, answer);
		// What plays now, too (one may not know its answer yet).
		for (const answer of [...known, ...[...this.#outstanding.keys()].map(answerOf)])
			if (answer !== "") remember(this.#silenced, answer);
		this.#chunkers.clear();
	}

	/** Drops what is pending. */
	drop(): void {
		for (const timer of this.#outstanding.values()) clearTimeout(timer);
		this.#outstanding.clear();
		this.#unsent.length = 0;
		this.#texts.clear();
	}

	/** What was to be heard after now isn't: of what sounds just now, the share counts that was heard. */
	cutSound(): void {
		const now = Date.now();
		const heard = this.#sounded.filter(({ from }) => from < now);
		for (const one of heard) {
			if ((one.to ?? one.until) <= now && one.to !== undefined) continue;
			one.text = heardOf(one, now);
			one.to = Math.min(one.to ?? now, now);
		}
		this.#sounded.splice(0, this.#sounded.length, ...heard);
	}

	/** What was heard lately, and is within a moment (to tell its echo from somebody's words). */
	heard(): string[] {
		const now = Date.now();
		return this.#sounded
			.filter(({ from, to, until }) => from <= now && Math.max(to ?? 0, until) >= now - SPOKEN_KEPT_MS)
			.map((one) => heardOf(one, now + LATE_MS))
			.filter((text) => text !== "");
	}

	/**
	 * What the agent may be saying now or said a moment ago (to tell its echo from the speaker): the latest answers' text,
	 * and the sentences asked of the room lately (an answer cut or older than the latest two included).
	 */
	said(view: ConversationView | null): string[] {
		const answers = view
			? responses(view)
					.slice(-2)
					.map(({ text }) => text)
			: [];
		const since = Date.now() - SPOKEN_KEPT_MS;
		return [...answers, ...this.#spoken.filter((one) => one.at >= since).map((one) => one.text)];
	}
}
