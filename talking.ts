// One talk between a person and a session's agent, run on the server for another plugin that only hears, plays and shows
// (`SpeechDoor.talk`, which `talk.ts` opens): what the microphone hears goes to a voice room and comes back as words; those
// are messages; the answers are read aloud while they are written. It is the page's engine (`voice/engine.ts`) without a
// browser: what of the microphone counts while the answer sounds (`voice/barge-in.ts`), what is read (`voice/reading.ts`), what interrupts (`voice/interruption.ts`) and how messages wait
// (`voice/transcripts.ts`) are the very same.

import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import type { TalkPhase, TalkStart } from "./contract.server.ts";
import { Times } from "./talk-times.ts";
import { responses } from "./voice/answers.ts";
import { BargeInDetector, Pcm16kResampler, speechLevel } from "./voice/barge-in.ts";
import { ECHO_TAIL_MS, Interruption, type Said, takeWords } from "./voice/interruption.ts";
import { bargeInPhase, ECHO_END_MS } from "./voice/policy.ts";
import { AGENT_AUDIO, parseRoomFrame, type RoomCommand, type RoomEvent } from "./voice/protocol.ts";
import { baselineOf, Reading } from "./voice/reading.ts";
import { languageOf, spokenOf } from "./voice/speech-text.ts";
import { PendingTranscripts } from "./voice/transcripts.ts";

/** The largest piece of the microphone the room takes at once, in samples; its rate; and how much is looked at at a time. */
const PIECE = 8000;
const MIC_RATE = 16_000;
const FRAME = 320;
/** So long after something loud the microphone still counts as somebody's voice while the answer sounds: the end of a word. */
const VOICE_MS = 300;

export type TalkingDeps = Pick<TalkStart, "language" | "send" | "play" | "hush" | "phase" | "words"> & {
	/** The room, open. */
	readonly socket: WebSocket;
	/** Stops the conversation's run. */
	stop(): Promise<unknown>;
	/** Tells the room another language, or whether what it says is heard just now. */
	steer(now: { readonly language?: string; readonly isHeard?: boolean }): void;
	log(message: string): void;
};

const lastOf = (view: ConversationView): number => view.entries.reduce((last, { id }) => Math.max(last, id), -1);

const loudnessOf = (pcm: Int16Array): number =>
	Math.sqrt(pcm.reduce((sum, sample) => sum + (sample / 0x8000) ** 2, 0) / Math.max(1, pcm.length));

/** `pcm` with silence wherever nothing as loud as `level` is near (`VOICE_MS`): what is left of the answer is no voice. */
function voiceOf(pcm: Int16Array, level: number): Int16Array {
	const near = Math.ceil(((VOICE_MS / 1000) * MIC_RATE) / FRAME);
	const out = new Int16Array(pcm.length);
	for (let at = 0; at < pcm.length; at += FRAME)
		if (loudnessOf(pcm.subarray(at, at + FRAME)) >= level) {
			const [from, to] = [Math.max(0, at - (near / 2) * FRAME), at + (near + 1) * FRAME];
			out.set(pcm.subarray(from, to), from);
		}
	return out;
}

export class Talking {
	readonly #deps: TalkingDeps;
	readonly #reading: Reading;
	readonly #interruption: Interruption;
	readonly #transcripts: PendingTranscripts;
	#view: ConversationView | null = null;
	/** Until when what was sent to be played is heard. */
	#playsUntil = 0;
	/** It sounds, or will go on to after a gap: from the first sound on until nothing more is to come. */
	#isSounding = false;
	#rate = 0;
	#language: string | undefined;
	#isHeard = false;
	#isBusy = false;
	#isHearing = false;
	#isMuted = false;
	#isOver = false;
	/** What the microphone heard that makes no whole frame yet, in bytes. */
	#rest: Uint8Array = new Uint8Array();
	/** While the answer sounds, only what is louder than what may be left of it goes to the room. */
	readonly #bargeIn = new BargeInDetector(MIC_RATE);
	/** What is played, as the microphone may hear it: from when on, at its rate. */
	#sound: { readonly from: number; readonly samples: Float32Array }[] = [];
	readonly #resampler = new Pcm16kResampler();
	/** When the microphone last heard something loud. */
	#loudAt = 0;
	/** Until when of that the detector knows. */
	#knownUntil = 0;
	/** What was said last, as it was understood, and what is being said. */
	#mine = "";
	#hearing = "";
	/** The last entry when somebody spoke last, at first when it began: what came after is the answer. */
	#asked: number | undefined;
	/** The answer that was being written then: none of its. */
	#old: string | undefined;
	/** An answer is to come: to words on their way to the session, or that arrived there. */
	#isAwaited = false;
	#isArrived = false;
	/** Something was said or typed since it began. */
	#isAsked = false;
	#sayings = 0;
	#times: Times | undefined;
	#phase: TalkPhase | undefined;
	#told = "";
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(deps: TalkingDeps) {
		this.#deps = deps;
		this.#language = deps.language;
		this.#reading = new Reading({
			send: (command) => this.#send(command),
			isOpen: () => deps.socket.readyState === WebSocket.OPEN,
			// Nothing is said into what somebody is just saying; their next word decides what becomes of it.
			isHeld: () => this.#isHearing,
			isMuted: () => this.#isMuted,
			before: (text) => {
				this.#times?.mark("sentence");
				if (deps.language !== undefined) return;
				const language = languageOf(text, this.#language ?? "en");
				if (language !== this.#language) deps.steer({ language });
				this.#language = language;
			},
			gaveUp: (id) => this.#said(id),
			log: deps.log,
		});
		this.#interruption = new Interruption({
			state: () => ({
				busy: this.#isBusy,
				speaking: this.#speaks(),
				echoing: Date.now() < this.#playsUntil + ECHO_TAIL_MS,
				chatMode: false,
				agentName: undefined,
				said: () => this.#reading.heard(),
				sounded: () => this.#reading.sounded,
			}),
			cutSpeech: () => this.cut("words over it"),
			stopRun: () => this.#transcripts.stopping(this.#stop()),
			dropStream: () => {
				this.#bargeIn.resetStreaming();
				this.#send({ type: "reset" });
			},
			release: (held) => this.#take(held),
			log: deps.log,
		});
		this.#transcripts = new PendingTranscripts({
			target: () =>
				this.#isOver
					? undefined
					: {
							send: async (text, requestId) => {
								await deps.send(text, requestId);
								this.#isArrived = true;
								this.#times?.mark("arrived");
							},
							stop: () => this.#stop(),
						},
			busy: () => this.#isBusy,
			log: deps.log,
			onError: deps.log,
			onChange: () => this.#show(),
		});
		deps.socket.addEventListener("message", ({ data }) => this.#onRoom(data as string | ArrayBuffer));
	}

	/** The conversation as it is now. */
	follow(view: ConversationView | null): void {
		if (view === null || this.#isOver) return;
		this.#view = view;
		this.#times?.look(view);
		if (this.#asked === undefined) {
			this.#asked = lastOf(view);
			this.#old = baselineOf(view).live;
		}
		const wasBusy = this.#isBusy;
		this.#isBusy = Boolean((view.docs["pi.live"] as { readonly run?: unknown } | undefined)?.run);
		// The run that was stopped for what is said now ends before that arrives.
		if (wasBusy && !this.#isBusy && this.#isArrived) this.#isAwaited = false;
		this.#reading.follow(view);
		this.#show();
	}

	hear(samples: Uint8Array): void {
		if (this.#isOver || this.#deps.socket.readyState !== WebSocket.OPEN) return;
		const all = new Uint8Array(this.#rest.length + samples.length);
		all.set(this.#rest);
		all.set(samples, this.#rest.length);
		const whole = all.length - (all.length % (2 * FRAME));
		this.#rest = all.slice(whole);
		const pcm = new Int16Array(all.buffer, 0, whole / 2);
		const out: number[] = [];
		for (let at = 0; at < pcm.length; at += FRAME) {
			const frame = pcm.subarray(at, at + FRAME);
			// The last frame of a piece was heard now, the ones before it earlier.
			const passes = this.#listen(frame, Date.now() - ((pcm.length - at - FRAME) / MIC_RATE) * 1000);
			if (passes !== undefined) out.push(...passes);
		}
		for (let at = 0; at < out.length; at += PIECE) this.#deps.socket.send(Int16Array.from(out.slice(at, at + PIECE)));
	}

	/** What of a frame heard at `now` goes to the room, as the page's engine has it: nothing, or with the second before it. */
	#listen(pcm: Int16Array, now: number): Int16Array | undefined {
		this.#interruption.tick();
		this.#isSounding &&= this.#speaks();
		const isPlaying = this.#isSounding;
		this.#knows(now);
		const input = Float32Array.from(pcm, (sample) => sample / 0x8000);
		const phase = bargeInPhase({ hearing: this.#isHearing || this.#bargeIn.isStreaming(), playing: isPlaying });
		const { triggered, preroll } = this.#bargeIn.observeMic(input, MIC_RATE, pcm, phase, isPlaying);
		if (triggered) {
			this.#interruption.trigger();
			this.#loudAt = now;
			return preroll && voiceOf(preroll, speechLevel(this.#bargeIn.floor));
		}
		if (!this.#bargeIn.isStreaming() && !this.#bargeIn.shouldStreamMicNormally(phase)) return undefined;
		// What is left of the answer in a voice's pauses would keep the utterance from ending.
		if (loudnessOf(pcm) >= speechLevel(this.#bargeIn.floor)) this.#loudAt = now;
		return isPlaying && now - this.#loudAt > VOICE_MS ? new Int16Array(pcm.length) : pcm;
	}

	/** Tells the detector what was played until `now`, silence where nothing was. */
	#knows(now: number): void {
		if (this.#sound.length === 0 && now >= this.#playsUntil) {
			this.#knownUntil = now;
			return;
		}
		const from = Math.max(this.#knownUntil, now - 1000);
		const played = new Float32Array(Math.max(0, Math.round(((now - from) * MIC_RATE) / 1000)));
		for (const piece of this.#sound) {
			const at = Math.round(((piece.from - from) * MIC_RATE) / 1000);
			const first = Math.max(0, -at);
			const some = piece.samples.subarray(first, Math.max(first, played.length - at));
			if (some.length > 0) played.set(some, at + first);
		}
		if (played.length > 0) this.#bargeIn.handlePlaybackAudio(played, MIC_RATE);
		this.#knownUntil = now;
		this.#sound = this.#sound.filter(({ from: at, samples }) => at + (samples.length / MIC_RATE) * 1000 > now);
	}

	deaf(): void {
		if (this.#isOver) return;
		this.#rest = new Uint8Array();
		this.#bargeIn.resetStreaming();
		this.#isHearing = false;
		this.#send({ type: "reset" });
		const { text, ...how } = this.#interruption.reset();
		if (text !== undefined) this.#take({ text, ...how });
		else this.#hearing = "";
		this.#reading.fill();
		this.#show();
	}

	mute(on: boolean): void {
		if (this.#isOver || on === this.#isMuted) return;
		this.#isMuted = on;
		if (on) {
			this.#times?.tell("muted", this.#view);
			this.#quiet("muted");
		}
		this.#show();
	}

	typed(text: string): void {
		if (this.#isOver) return;
		this.#ask(text, 0);
		this.#isArrived = true;
		this.#show();
	}

	say(markdown: string, most?: number): void {
		const sentences = spokenOf(markdown, most);
		// A room says an id once, also when another talk asked for it.
		if (!this.#isOver && sentences.length > 0)
			this.#reading.say(`say${Date.now().toString(36)}x${++this.#sayings}`, sentences);
		this.#show();
	}

	cut(why: string): void {
		if (this.#isOver) return;
		this.#reading.silence(this.#view, why);
		this.#quiet(why);
		this.#show();
	}

	close(): void {
		if (this.#isOver) return;
		this.#isOver = true;
		clearTimeout(this.#timer);
		this.#interruption.reset();
		this.#transcripts.clear();
		const isHeard = this.#speaks();
		this.#reading.forget();
		if (isHeard) this.#deps.hush();
		this.#deps.socket.close();
	}

	#speaks(): boolean {
		return this.#reading.isAsked || Date.now() < this.#playsUntil;
	}

	#send(command: RoomCommand): void {
		if (this.#deps.socket.readyState === WebSocket.OPEN) this.#deps.socket.send(JSON.stringify(command));
	}

	async #stop(): Promise<{ readonly restored: readonly string[] }> {
		await this.#deps.stop();
		return { restored: [] };
	}

	/** Ends what is being said. */
	#quiet(why: string): void {
		if (!this.#speaks()) return;
		this.#times?.tell(`not heard, cut: ${why}`, this.#view);
		if (this.#reading.isInRoom) this.#send({ type: "cancel" });
		this.#reading.cutSound();
		this.#sound = [];
		this.#reading.drop();
		this.#playsUntil = Date.now();
		this.#deps.hush();
	}

	#onRoom(data: string | ArrayBuffer): void {
		if (this.#isOver) return;
		if (typeof data !== "string") {
			this.#onSound(new Uint8Array(data));
			return;
		}
		const event = JSON.parse(data) as RoomEvent;
		switch (event.type) {
			case "tts_start":
				this.#rate = event.sampleRate;
				return;
			case "tts_done":
				this.#said(event.id);
				break;
			case "tts_error":
				this.#deps.log(`speech failed: ${event.message}`);
				this.#said(event.id);
				break;
			case "speech_start":
				this.#isHearing = true;
				this.#interruption.speechStart();
				break;
			case "speech_end":
				this.#isHearing = false;
				this.#reading.fill();
				break;
			case "interim":
				this.#interruption.interim(event.text);
				// Over the answer it may be the answer coming back.
				if (!this.#speaks() && event.text.trim() !== "") this.#hearing = event.text;
				break;
			case "final": {
				const { text, ...how } = this.#interruption.final(event.text.trim(), event.unfinished, event.silence);
				if (text !== undefined) this.#take({ text, ...how }, event.silence);
				// Noise: what was there before counts again.
				else if (!this.#interruption.isHolding) this.#hearing = "";
				break;
			}
			case "error":
				this.#deps.log(`room: ${event.message}`);
				if (event.id !== undefined) this.#said(event.id);
				break;
			default:
				return;
		}
		this.#show();
	}

	#onSound(frame: Uint8Array): void {
		const sound = parseRoomFrame(frame);
		// The last of what was cut off may still come.
		if (sound?.kind !== AGENT_AUDIO || !this.#reading.isHeard(sound.id) || this.#rate === 0) return;
		const from = Math.max(this.#playsUntil, Date.now());
		this.#playsUntil = from + (sound.pcm.length / 2 / this.#rate) * 1000;
		this.#isSounding = true;
		this.#reading.sounds(sound.id, from, this.#playsUntil);
		this.#deps.play(this.#rate, sound.pcm);
		const played = new Int16Array(sound.pcm.slice().buffer);
		const heard = this.#resampler.push(
			Float32Array.from(played, (sample) => sample / 0x8000),
			this.#rate,
		);
		this.#sound.push({ from, samples: Float32Array.from(heard, (sample) => sample / 0x8000) });
		this.#times?.mark("sound");
		this.#times?.tell("heard", this.#view);
		this.#show();
	}

	/** The room is through with `id`. */
	#said(id: string): void {
		this.#reading.ended(id, this.#playsUntil);
		this.#reading.fill();
	}

	/** Words of somebody's: "stop", or a message. */
	#take(said: Said, silence = 0): void {
		// Until it is known what becomes of them, the words stand as they are understood.
		this.#hearing = said.text;
		takeWords(said, {
			isActive: this.#isBusy || this.#speaks(),
			cut: (why) => this.cut(why),
			stop: () => {
				this.#hearing = "";
				this.#isAwaited = false;
				void this.#stop().catch((error: unknown) => this.#deps.log(`stop failed: ${String(error)}`));
			},
			push: (message, interrupts) => {
				this.#ask(message, silence);
				this.#transcripts.push(message, interrupts);
			},
		});
		this.#show();
	}

	/** The next answer is to `text`. */
	#ask(text: string, silence: number): void {
		this.#times?.tell("not heard, another word came", this.#view);
		this.#hearing = "";
		this.#mine = text;
		this.#asked = this.#view === null ? undefined : lastOf(this.#view);
		// What is being written belongs to what was said before, also once it is stopped and stands there.
		this.#old = this.#view === null ? undefined : baselineOf(this.#view).live;
		[this.#isAwaited, this.#isArrived, this.#isAsked] = [true, false, true];
		this.#times = new Times(silence, this.#asked ?? -1, this.#deps.log);
	}

	/** Tells what changed of the phase and the words. */
	#show(): void {
		if (this.#isOver) return;
		clearTimeout(this.#timer);
		const now = Date.now();
		const phase: TalkPhase = this.#isHearing
			? "hearing"
			: this.#speaks()
				? "speaking"
				: this.#isBusy
					? "thinking"
					: "listening";
		// While it is heard, and a moment after, a pause alone ends an utterance, as on the page (`endNow`).
		const isHeard = this.#speaks() || now < this.#playsUntil + ECHO_END_MS;
		if (isHeard !== this.#isHeard) {
			this.#isHeard = isHeard;
			this.#deps.steer({ isHeard });
		}
		// Nobody says when the last sound was heard: it is known from how long it is.
		if (isHeard && !this.#reading.isAsked) {
			const next = now < this.#playsUntil ? this.#playsUntil : this.#playsUntil + ECHO_END_MS;
			this.#timer = setTimeout(() => this.#show(), Math.max(20, next - now + 10));
		}
		// What was let through over the answer ends with it, unless the room hears somebody.
		// Asked only then: it also forgets the loud frames counted so far, and this is called with each piece of speech.
		if (this.#bargeIn.isStreaming() && !this.#isHearing && !this.#interruption.pending)
			this.#bargeIn.resetStreaming();
		if (phase !== this.#phase) {
			this.#phase = phase;
			this.#deps.phase(phase);
		}
		this.#tell();
	}

	#tell(): void {
		const isNew = this.#hearing !== "";
		const mine = isNew ? this.#hearing : this.#mine;
		const answers =
			isNew || this.#view === null
				? []
				: responses(this.#view).filter(
						({ key, entry }) => key !== this.#old && (entry === undefined || entry > (this.#asked ?? -1)),
					);
		const answer = answers.findLast(({ text }) => text.trim() !== "");
		if (answer?.done && !this.#isBusy) this.#isAwaited = false;
		const text = answer?.text ?? "";
		const words = {
			mine,
			answer: text,
			thinks: !isNew && text === "" && this.#isAsked && (this.#isBusy || this.#isAwaited),
			done: !isNew && answer?.done === true && !this.#isBusy && !this.#isAwaited,
		};
		const now = JSON.stringify(words);
		if (now === this.#told || (this.#told === "" && mine === "" && text === "" && !words.thinks)) return;
		this.#told = now;
		this.#deps.words(words);
	}
}
