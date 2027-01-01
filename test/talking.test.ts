// A talk on the server (`talking.ts`) against a room and a conversation made by hand: what is read aloud and how, what
// interrupts and what doesn't, "stop", sentences broken off, and what its caller is told. What the page does by the same
// files is in `pipeline.test.ts`.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import type { TalkPhase, TalkWords } from "../contract.server.ts";
import { Talking, type TalkingDeps } from "../talking.ts";

const RATE = 24_000;
type Command = { type: string; id?: string; text?: string };

/** The room's end of the socket: what it was told, and what it says. */
class Room extends EventTarget {
	readyState: number = WebSocket.OPEN;
	readonly commands: Command[] = [];
	heard = 0;
	readonly pieces: number[] = [];
	send(data: string | Int16Array): void {
		if (typeof data === "string") this.commands.push(JSON.parse(data) as Command);
		else {
			this.heard += data.byteLength;
			this.pieces.push(data.byteLength);
		}
	}
	close(): void {
		this.readyState = WebSocket.CLOSED;
	}
	tell(event: object): void {
		this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
	}
	/** `seconds` of sound for `id`. */
	sound(id: string, seconds: number): void {
		const pad = (2 + id.length) & 1;
		const frame = new Uint8Array(2 + id.length + pad + seconds * RATE * 2);
		frame.set([1, id.length, ...Buffer.from(id)]);
		this.dispatchEvent(new MessageEvent("message", { data: frame.buffer }));
	}
	get asked(): string[] {
		return this.commands.filter(({ type }) => type === "speak").map(({ text }) => text!);
	}
	get cancels(): number {
		return this.commands.filter(({ type }) => type === "cancel").length;
	}
	/** Says all of a text it was asked for: `seconds` long. */
	says(text: string, seconds: number): string {
		const id = this.commands.findLast((one) => one.type === "speak" && one.text === text)!.id!;
		this.tell({ type: "tts_start", id, voice: "v", sampleRate: RATE });
		this.sound(id, seconds);
		this.tell({ type: "tts_done", id, cancelled: false });
		return id;
	}
	hears(text: string, more: object = {}): void {
		this.tell({ type: "speech_start" });
		this.tell({ type: "speech_end" });
		this.tell({ type: "final", text, ms: 1, silence: 0.5, ...more });
	}
}

/** The conversation, as its view tells it. */
class Chat {
	#id = 0;
	readonly #entries: object[] = [];
	#live: object | undefined;
	#key = 1000;
	isBusy = false;
	get view(): ConversationView {
		const docs = { "pi.live": { run: this.isBusy ? {} : undefined, generation: this.#live } };
		return { entries: [...this.#entries], docs } as unknown as ConversationView;
	}
	writes(text: string): void {
		this.isBusy = true;
		this.#live = { message: { role: "assistant", timestamp: this.#key, content: [{ type: "text", text }] } };
	}
	/** `goesOn`: a tool runs after it. */
	wrote(text: string, goesOn = false): void {
		const content = [{ type: "text", text }, ...(goesOn ? [{ type: "toolCall", name: "bash" }] : [])];
		this.#entries.push({ id: ++this.#id, model: [{ role: "assistant", timestamp: this.#key++, content }] });
		this.#live = undefined;
		this.isBusy = goesOn;
	}
	/** Stopped: what was written stands there. */
	halts(): void {
		const live = this.#live as { message: object } | undefined;
		if (live !== undefined) this.#entries.push({ id: ++this.#id, model: [live.message] });
		this.#live = undefined;
		this.#key++;
		this.isBusy = false;
	}
	takes(text: string): void {
		this.#entries.push({ id: ++this.#id, model: [{ role: "user", content: [{ type: "text", text }] }] });
		this.isBusy = true;
	}
}

let room: Room;
let chat: Chat;
let talk: Talking;
let sent: string[];
let stops: number;
let played: number;
let hushes: number;
let phases: TalkPhase[];
let words: TalkWords[];
const now = () => words.at(-1)!;
const follow = () => talk.follow(chat.view);
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
const begin = (more: Partial<TalkingDeps> = {}) => {
	talk = new Talking({
		socket: room as unknown as WebSocket,
		send: async (text) => {
			sent.push(text);
			chat.takes(text);
			follow();
		},
		stop: async () => {
			stops++;
			chat.halts();
			follow();
		},
		play: (_rate, samples) => {
			played += samples.length / 2 / RATE;
		},
		hush: () => hushes++,
		phase: (phase) => phases.push(phase),
		words: (told) => words.push(told),
		steer: () => {},
		log: () => {},
		...more,
	});
	follow();
};
beforeEach(() => {
	mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
	[room, chat, sent, phases, words] = [new Room(), new Chat(), [], [], []];
	[stops, played, hushes] = [0, 0, 0];
});
afterEach(() => {
	talk.close();
	mock.timers.reset();
});

const STORY = "It is noon. The sun is high. Nobody is about.";

describe("a talk on the server", () => {
	it("sends what is said, reads the answer with its first sentences together, and tells its caller", async () => {
		chat.wrote("An old answer.");
		chat.writes("One being written");
		begin();
		assert.deepEqual([words, room.asked, phases], [[], [], ["thinking"]], "nothing of before");
		chat.wrote("One being written as it began.");
		follow();
		assert.deepEqual([words, room.asked], [[], []]);

		room.tell({ type: "speech_start" });
		room.tell({ type: "interim", text: "what time", ms: 1 });
		assert.deepEqual(now(), { mine: "what time", answer: "", thinks: false, done: false });
		room.tell({ type: "speech_end" });
		room.tell({ type: "final", text: "What time is it?", ms: 1, silence: 0.5 });
		await settled();
		assert.deepEqual(sent, ["What time is it?"]);
		assert.deepEqual(now(), { mine: "What time is it?", answer: "", thinks: true, done: false });
		chat.writes(`${STORY} The dog`);
		follow();
		assert.deepEqual(room.asked, [STORY], "three sentences that are there are one text");
		assert.deepEqual(now(), {
			mine: "What time is it?",
			answer: `${STORY} The dog`,
			thinks: false,
			done: false,
		});
		chat.wrote(`${STORY} The dog sleeps.`);
		follow();
		assert.deepEqual(room.asked, [STORY, "The dog sleeps."]);
		assert.equal(now().done, true);
		room.says(STORY, 3);
		room.says("The dog sleeps.", 1);
		assert.equal(played, 4);
		assert.deepEqual(phases, ["thinking", "listening", "hearing", "listening", "thinking", "speaking"]);
		mock.timers.tick(3900);
		assert.equal(phases.at(-1), "speaking", "it is known from its length how long it is heard");
		mock.timers.tick(200);
		assert.equal(phases.at(-1), "listening");
	});

	it("isn't done while the agent works on, and is the same for what was typed and while muted", async () => {
		begin();
		talk.typed("Look into it");
		assert.deepEqual(now(), { mine: "Look into it", answer: "", thinks: true, done: false });
		chat.takes("Look into it");
		chat.wrote("I look.", true);
		follow();
		assert.deepEqual([now().answer, now().done, room.asked], ["I look.", false, ["I look."]]);
		talk.mute(true);
		assert.equal(room.cancels, 1);
		chat.wrote("It is **fine**.");
		follow();
		assert.deepEqual(now(), { mine: "Look into it", answer: "It is **fine**.", thinks: false, done: true });
		assert.equal(room.asked.length, 1, "muted, nothing is said");
		talk.mute(false);
		talk.typed("");
		assert.deepEqual(now(), { mine: "", answer: "", thinks: true, done: false });
		chat.takes("a window");
		chat.wrote("A window.");
		follow();
		assert.deepEqual([now().answer, now().done, room.asked.at(-1)], ["A window.", true, "A window."]);
	});

	it("is interrupted by words, not by noise nor by what it says itself; then by what was really heard", async () => {
		begin();
		talk.typed("Tell me");
		chat.writes(`${STORY} `);
		follow();
		room.says(STORY, 3);
		mock.timers.tick(1500);
		room.hears("");
		room.hears("The sun is high.");
		assert.deepEqual([room.cancels, hushes, stops, sent], [0, 0, 0, []]);
		const calls: string[] = [];
		room.tell({ type: "speech_start" });
		room.tell({ type: "interim", text: "no wait please tell me something else", ms: 1 });
		calls.push(`${hushes} hush`);
		assert.deepEqual([calls, stops], [["1 hush"], 1], "cut and stopped by the first words");
		// He never came to say these: they are somebody's.
		room.tell({ type: "speech_end" });
		room.tell({ type: "final", text: "No wait, please tell me something else.", ms: 1, silence: 0.5 });
		await settled();
		assert.deepEqual(sent, ["No wait, please tell me something else."]);
		assert.deepEqual(now(), {
			mine: "No wait, please tell me something else.",
			answer: "",
			thinks: true,
			done: false,
		});
		talk.cut("for the next");
		mock.timers.tick(500);
		chat.isBusy = false;
		follow();
		room.hears("Nobody is about.");
		await settled();
		assert.equal(sent.at(-1), "Nobody is about.", "what was cut before it sounded is no echo");
	});

	it("lets nothing but a voice through while its answer sounds", async () => {
		begin();
		let id = "";
		/** `seconds` of the microphone, as they pass: noise `loud`. */
		const mic = (seconds: number, loud: number) => {
			const before = room.heard;
			for (let n = 0; n < seconds * 50; n++) {
				mock.timers.tick(20);
				// More of the speech comes all the while.
				if (id !== "" && n % 3 === 0) room.sound(id, 0.1);
				talk.hear(
					new Uint8Array(Int16Array.from({ length: 320 }, () => (Math.random() - 0.5) * 65_536 * loud).buffer),
				);
			}
			return room.heard - before;
		};
		assert.equal(mic(1, 0.0005), 32_000);
		talk.say(STORY);
		id = room.commands.findLast(({ type }) => type === "speak")!.id!;
		room.tell({ type: "tts_start", id, voice: "v", sampleRate: RATE });
		room.sound(id, 1);
		assert.equal(mic(2, 0.002), 0, "what is left of it after echo cancellation is no voice");
		assert.ok(mic(1, 0.1) > 32_000, "a voice goes with the second before it");
		mic(2, 0.0005);
		assert.equal(mic(0.5, 0.0005), 0, "nobody said a word: it is over");
	});

	it("stops at a stop, and sends nothing", async () => {
		begin();
		talk.typed("Go");
		chat.writes(`${STORY} `);
		follow();
		room.says(STORY, 3);
		room.hears("Stop.");
		await settled();
		assert.deepEqual([sent, stops > 0, hushes], [[], true, 1]);
		// The run is over, and its answer is still read: the first words end that.
		talk.say(STORY);
		room.says(STORY, 3);
		room.tell({ type: "speech_start" });
		room.tell({ type: "interim", text: "Stop", ms: 1 });
		assert.equal(hushes, 2);
		room.tell({ type: "speech_end" });
		room.tell({ type: "final", text: "Stop.", ms: 1 });
		await settled();
		assert.deepEqual(sent, [], "it is no message either");
		follow();
		assert.deepEqual(room.asked, [STORY, STORY], "what was being written is not read any further");
		talk.typed("And now?");
		chat.takes("And now?");
		chat.wrote("The one after.");
		follow();
		assert.equal(room.asked.at(-1), "The one after.");
	});

	it("waits for the rest of a sentence broken off, and sends it alone after ten seconds", async () => {
		begin();
		room.hears("I would like to", { unfinished: true });
		await settled();
		assert.deepEqual(sent, []);
		mock.timers.tick(3000);
		room.hears("go home now.");
		await settled();
		assert.deepEqual(sent, ["I would like to go home now."]);
		room.hears("And then we", { unfinished: true });
		mock.timers.tick(9000);
		await settled();
		assert.equal(sent.length, 1);
		mock.timers.tick(1000);
		await settled();
		assert.equal(sent.at(-1), "And then we");
	});

	it("takes the microphone in any pieces, and what was begun as said once it is closed", async () => {
		begin();
		talk.hear(new Uint8Array(641));
		talk.hear(new Uint8Array(40_001));
		assert.deepEqual([room.heard, room.pieces.every((size) => size <= 16_000)], [40_320, true]);
		room.hears("Half a", { unfinished: true });
		talk.deaf();
		await settled();
		assert.deepEqual(sent, ["Half a"]);
		room.readyState = WebSocket.CLOSED;
		talk.hear(new Uint8Array(640));
		assert.equal(room.heard, 40_320, "dropped while the room isn't open");
	});

	it("has at most eight texts asked ahead, says what it is told besides, and nothing after it is closed", () => {
		begin();
		talk.say("See https://a.b/c.\n\n```js\ncode\n```\nA long one that is left out.", 20);
		assert.deepEqual(room.asked, ["See a link"]);
		talk.say("One is a sentence. ".repeat(20));
		assert.equal(room.asked.length, 8);
		const before = [phases.length, words.length];
		talk.close();
		assert.equal(hushes, 1);
		room.hears("Hello?");
		chat.wrote("Hello.");
		follow();
		talk.say("Hello.");
		mock.timers.tick(20_000);
		assert.deepEqual([phases.length, words.length, room.asked.length, sent], [...before, 8, []]);
	});
});
