// Talks for other plugins' server code (`SpeechDoor.talk` and `.say`): what one needs around it (`talking.ts`), from its start to
// whatever ends it first: the room, whether somebody talks in Pi's page, whether the person may send, that the agent is told,
// and the conversation it follows. A talk lasts no longer than this version of the plugin: a replaced one says so.

import { createHash } from "node:crypto";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	callerKeyOf,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	reportWarning,
	SessionId,
	untilAborted,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { checkValue, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import type { SpeechDoor, Talk, TalkEnd, TalkStart } from "./contract.server.ts";
import { Language } from "./contract.ts";
import { DOOR, steerRoom } from "./door.ts";
import { voicePlugin } from "./plugin.ts";
import { Talking } from "./talking.ts";
import { AGENT_AUDIO, parseRoomFrame, type RoomEvent } from "./voice/protocol.ts";
import { Reading } from "./voice/reading.ts";
import { languageOf, spokenOf } from "./voice/speech-text.ts";

/** How long a room may take to let somebody in. */
const ENTERS_MS = 10_000;

/** The talks there are, by conversation, each with what ends it. */
const talks = new Map<string, (why: TalkEnd) => void>();
/** The server, while this version of the plugin runs. */
let runtime: ServerRuntime | undefined;

/** Lets talks begin on `host`; they end with it. */
export function serveTalks(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, voicePlugin.id("talks"), (self) => {
		const now = self.registry(ServerRuntime);
		self.onLive(async (ctx) => {
			runtime = now.value;
			try {
				await untilAborted(ctx);
			} finally {
				runtime = undefined;
				for (const end of [...talks.values()]) end("replaced");
			}
		});
	});
}

type Own = Ctx<PiRoamPrincipal>;

/** Runs `fn` as this plugin, until it is done or `ends`. */
async function asOwn<T>(fn: (own: Own) => Promise<T>, ends: AbortSignal): Promise<T> {
	if (runtime === undefined) throw new Error("badlogic.voice: it isn't running");
	return runtime.host.root(fn, withAbortSignal(ends, BACKGROUND_CONTEXT));
}

/** A room of its own for `person` at `session`, open, unless somebody talks or dictates in the page; `yields`: one begins to. */
async function enter(
	{ session, person, language }: Pick<TalkStart, "session" | "person" | "language">,
	yields: () => void,
	own: Own,
): Promise<WebSocket | "page" | "missing"> {
	const speech = await DOOR.at(session as string as WorkspaceId, own);
	if (speech === undefined) return "missing";
	const page = await DOOR.watching!({ session }, own);
	const watch = await page.watch(own);
	if (watch.value) return "page";
	watch.start(async (call) => {
		if (call.kind === "value" && call.value) yields();
	});
	// Another one each time: what the last one asked for is not said again, nor refused as said already.
	const room = `p2-talk-${createHash("sha256").update(`${session}/${person}/${crypto.randomUUID()}`).digest("hex").slice(0, 40)}`;
	const socket = await DOOR.room(speech, room, { id: person, name: "person", language: language ?? "en" }, own);
	if (socket === undefined) return "missing";
	socket.binaryType = "arraybuffer";
	const isIn = await new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => resolve(false), ENTERS_MS);
		const ends = (is: boolean) => () => {
			clearTimeout(timer);
			resolve(is);
		};
		// The first thing it says is its welcome.
		socket.addEventListener("message", ends(true), { once: true });
		for (const end of ["close", "error"] as const) socket.addEventListener(end, ends(false), { once: true });
		own.abortSignal?.addEventListener("abort", ends(false), { once: true });
	});
	if (isIn) return socket;
	socket.close();
	return "missing";
}

function checked({
	session,
	conversation,
	language,
}: Pick<TalkStart, "session" | "language"> & { conversation?: unknown }) {
	const wrong =
		checkValue(SessionId, session) ??
		(conversation === undefined ? undefined : checkValue(ConversationKey, conversation)) ??
		(language === undefined ? undefined : checkValue(Language, language));
	if (wrong !== undefined) throw new Error("badlogic.voice: a talk was given no session, conversation or language");
}

/** `SpeechDoor.talk`. */
export async function openTalk(start: TalkStart, ctx: Ctx): Promise<Talk | TalkEnd> {
	const { session, conversation, person, language } = start;
	checked(start);
	const ends = ctx.abortSignal;
	if (ends === undefined) throw new Error("badlogic.voice: a talk needs a ctx that ends with its caller");
	ends.throwIfAborted();
	const key = `${session}/${conversation}`;
	if (talks.has(key)) return "taken";
	const over = new AbortController();
	const begun = Promise.withResolvers<Talk | TalkEnd>();
	let talking: Talking | undefined;
	let isBegun = false;
	const log = (message: string) => console.log(`[badlogic.voice talk ${session.slice(-8)}] ${message}`);
	/** Ends it; `why`: by itself. */
	const end = (why?: TalkEnd) => {
		if (over.signal.aborted) return;
		talks.delete(key);
		ends.removeEventListener("abort", leave);
		talking?.close();
		log(`ended${why === undefined ? "" : `: ${why}`}`);
		over.abort();
		if (isBegun) {
			if (why !== undefined) start.ended(why);
		} else begun.resolve(why ?? "failed");
	};
	const leave = () => end();
	talks.set(key, end);
	ends.addEventListener("abort", leave, { once: true });
	const run = async (own: Own) => {
		// Whether the person may send, for as long as it lasts.
		const access = await own.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "person", person }) });
		const may = await access.answer.watch(own);
		const sends = (answer: { readonly ticks: readonly string[] } | null) => answer?.ticks.includes("send") ?? false;
		if (!sends(may.value)) return end("mayNot");
		may.start(async (call) => {
			if (call.kind === "value" && !sends(call.value)) end("mayNot");
		});
		const [socket] = await Promise.all([
			enter(start, () => end("page"), own),
			DOOR.speaking!({ session, conversation, person, language }, own),
		]);
		if (typeof socket === "string") return end(socket);
		if (over.signal.aborted) return socket.close();
		socket.addEventListener("close", () => end("gone"));
		const feed = await own.get(AgentConversation, { session, conversation });
		const view = withTicks(feed, "read")?.view;
		if (view === undefined) throw new Error("the conversation can't be read");
		const watch = await view.watch(own);
		if (over.signal.aborted) return socket.close();
		if (socket.readyState !== WebSocket.OPEN) return end("gone");
		const talk = new Talking({
			...start,
			send: (text, requestId) => start.send(text, requestId),
			play: (rate, samples) => start.play(rate, samples),
			hush: () => start.hush(),
			phase: (now) => start.phase(now),
			words: (now) => start.words(now),
			socket,
			stop: async () => {
				await withTicks(feed, "stop")?.abort(own);
			},
			steer: (now) => steerRoom(socket, now),
			log,
		});
		talking = talk;
		isBegun = true;
		begun.resolve({
			hear: (samples) => talk.hear(samples),
			deaf: () => talk.deaf(),
			mute: (on) => talk.mute(on),
			typed: (text) => talk.typed(text),
			say: (markdown, most) => talk.say(markdown, most),
			cut: (why) => talk.cut(why),
			close: () => end(),
		});
		// Nothing is told before the caller has it.
		await new Promise((resolve) => setImmediate(resolve));
		talk.follow(watch.value as ConversationView | null);
		watch.start(async (call) => {
			if (call.kind === "value") talk.follow(call.value as ConversationView | null);
		});
		await untilAborted(own);
	};
	log("begins");
	void asOwn(run, over.signal).catch((error: unknown) => {
		if (over.signal.aborted) return;
		reportWarning(`badlogic.voice: a talk failed: ${String(error)}`, BACKGROUND_CONTEXT);
		end("failed");
	});
	const answer = await begun.promise;
	ends.throwIfAborted();
	return answer;
}

/** `SpeechDoor.say`. */
export async function sayOnce(
	what: Parameters<NonNullable<SpeechDoor["say"]>>[0],
	ctx: Ctx,
): Promise<(() => void) | undefined> {
	checked(what);
	const sentences = spokenOf(what.markdown, what.most);
	const ends = ctx.abortSignal;
	if (ends === undefined) throw new Error("badlogic.voice: saying needs a ctx that ends with its caller");
	ends.throwIfAborted();
	if (sentences.length === 0) return undefined;
	const over = new AbortController();
	const begun = Promise.withResolvers<(() => void) | undefined>();
	let socket: WebSocket | undefined;
	let playsUntil = 0;
	const end = () => {
		if (over.signal.aborted) return;
		ends.removeEventListener("abort", end);
		over.abort();
		socket?.close();
		if (Date.now() < playsUntil) what.hush();
		begun.resolve(undefined);
	};
	ends.addEventListener("abort", end, { once: true });
	void asOwn(async (own) => {
		const language = what.language ?? languageOf(what.markdown, "en");
		const room = await enter({ ...what, language }, end, own);
		if (typeof room === "string") return end();
		if (over.signal.aborted) return room.close();
		socket = room;
		let rate = 0;
		const reading = new Reading({
			send: (command) => room.send(JSON.stringify(command)),
			isOpen: () => room.readyState === WebSocket.OPEN,
			gaveUp: () => end(),
			log: () => {},
		});
		const said = (id: string) => {
			reading.ended(id, playsUntil);
			reading.fill();
			// All of it is made: the room isn't needed any more, and what stops it is there until it was heard.
			if (!reading.isAsked) room.close();
		};
		room.addEventListener("message", ({ data }) => {
			if (over.signal.aborted) return;
			if (typeof data === "string") {
				const event = JSON.parse(data) as RoomEvent;
				if (event.type === "tts_start") rate = event.sampleRate;
				else if (event.type === "tts_done" || event.type === "tts_error") said(event.id);
				return;
			}
			const sound = parseRoomFrame(new Uint8Array(data as ArrayBuffer));
			if (sound?.kind !== AGENT_AUDIO || rate === 0 || !reading.isHeard(sound.id)) return;
			playsUntil = Math.max(playsUntil, Date.now()) + (sound.pcm.length / 2 / rate) * 1000;
			what.play(rate, sound.pcm);
		});
		begun.resolve(end);
		await new Promise((resolve) => setImmediate(resolve));
		reading.say("say", sentences);
		await new Promise((resolve) => room.addEventListener("close", resolve, { once: true }));
		// Somebody who begins to talk in the page meanwhile still has it quiet.
		const left = playsUntil - Date.now();
		if (left > 0 && !over.signal.aborted)
			await new Promise((resolve) => {
				const timer = setTimeout(resolve, left);
				over.signal.addEventListener("abort", () => resolve(clearTimeout(timer)), { once: true });
			});
		reading.forget();
		end();
	}, over.signal).catch((error: unknown) => {
		if (over.signal.aborted) return;
		reportWarning(`badlogic.voice: it could not be said: ${String(error)}`, BACKGROUND_CONTEXT);
		end();
	});
	return begun.promise;
}
