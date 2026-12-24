// Voice mode end to end on a test server with the plugin, against a stand-in speech service (`fake-speech.ts`): the
// Speech service seeded in Global, its address set by its admin and its token dropped from a shell (single use, kept in
// Secrets only: the store holds a handle); the service's voices for people; a person's voice room bridged to the
// service's `/room` with the identity the server sets (the room the person's own, their id and name, owner), the
// page's text commands filtered and its audio passed, both ways; refused for a reader who may not send to the session's
// agent; a voice's sample and the voice log for a signed-in person, refused without a sign-in.
//
// With `BADLOGIC_VOICE_REAL=<.env file holding VOICE_TOKEN>` it also runs the round trip against the real service
// (https://voice.mariozechner.at): the voices, a sample, a sentence spoken in the room (its audio comes back), and that
// audio sent back as the microphone (its transcript comes back). The token is read from the file and dropped, never
// printed.
// roam-test: heavy (a test server with workers)

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	type SignInId,
	sessionOf,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	person,
	refused,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	AnswersPreference,
	LOG_PATH,
	PausePreference,
	SAMPLE_PATH,
	SAMPLE_TEXT,
	SpeechKind,
	UtterancePreference,
	VoicePreference,
	VoiceService,
} from "../contract.ts";
import { VoiceStore } from "../store.ts";
import { FAKE_WAV, type FakeSpeech, fakeSpeech } from "./fake-speech.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TOKEN = "fake-token-123";
const CONVERSATION = "1" as ConversationKey;

/**
 * The plugin's files in a folder of their own, without its `node_modules` (Pi Roam's own plugins lie there: a plugin
 * never holds another). Under the home's cache, not `/tmp`, whose many entries slow every build under it.
 */
async function pluginCopy(): Promise<string> {
	const parent = join(homedir(), ".cache", "badlogic-voice-test");
	await mkdir(parent, { recursive: true });
	const copy = await mkdtemp(join(parent, "plugin-"));
	for (const name of await readdir(ROOT))
		if ((/\.(ts|tsx|css|json|md)$/.test(name) && name !== "package-lock.json") || name === "voice")
			await cp(join(ROOT, name), join(copy, name), { recursive: true });
	return copy;
}

let copy: string | undefined;

type Signed = PagePerson & { readonly signIn: SignInId; readonly token: string };

let t: TestServer;
let fake: FakeSpeech;
let pi: WorkspaceId;
let session: SessionId;
let place: WorkspaceId;
let speech: string;
let anna: Signed;
let leo: Signed;

/** `who` with a real sign-in (a single-use address signs in as one; a route takes its token). */
async function signedIn(who: PagePerson): Promise<Signed> {
	const issued = await t.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{
					person: who.person,
					name: who.name,
					provider: "test",
					subject: who.person,
					label: "test",
					kind: "browser",
				},
				ctx,
			),
		context,
	);
	return { ...who, signIn: issued.signIn, token: issued.token };
}

/** Runs `fn` as `who` on the server, their sign-in the call's (as a page's call carries it). */
function as<T>(who: Signed, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	const principal = { kind: "person", person: who.person, name: who.name, signIn: who.signIn } as PiRoamPrincipal;
	return t.host.root(fn, context, { principal });
}

const http = (path: string) => `http://127.0.0.1:${t.port}${path}`;

/** The speech service's address and a token dropped as Anna, its admin. */
async function setUp(url: string, token: string): Promise<void> {
	const drop = await as(anna, async (ctx) => {
		const ref = await ctx.get(SpeechKind.contract, { workspace: pi, thing: speech as never });
		await ref.setUrl!({ url }, ctx);
		return ref.tokenDrop!({}, ctx);
	});
	const stored = await fetch(http(drop.path), { method: "POST", body: token });
	assert.equal(stored.status, 200, await stored.clone().text());
	assert.equal((await fetch(http(drop.path), { method: "POST", body: token })).status, 404, "a drop is used once");
}

/** A voice room's socket for `who`: its messages as they come, and a way to wait for one. */
async function room(who: Signed) {
	const { url } = await as(who, async (ctx) =>
		(await ctx.get(VoiceService, {})).roomUrl({ session, conversation: CONVERSATION }, ctx),
	);
	const socket = new WebSocket(`ws://127.0.0.1:${t.port}${url}`);
	socket.binaryType = "arraybuffer";
	const texts: { type: string; [key: string]: unknown }[] = [];
	const frames: Uint8Array[] = [];
	const waiters = new Set<() => void>();
	socket.addEventListener("message", (event) => {
		if (typeof event.data === "string") texts.push(JSON.parse(event.data));
		else frames.push(new Uint8Array(event.data as ArrayBuffer));
		for (const wake of [...waiters]) wake();
	});
	await new Promise<void>((resolve, reject) => {
		socket.addEventListener("open", () => resolve(), { once: true });
		socket.addEventListener("error", () => reject(new Error("the room's socket failed")), { once: true });
	});
	/** Resolves once `check` holds over what came (within `ms`). */
	const wait = (check: () => boolean, what: string, ms = 10_000) =>
		new Promise<void>((resolve, reject) => {
			if (check()) return resolve();
			const timer = setTimeout(() => {
				waiters.delete(wake);
				reject(new Error(`timed out waiting for ${what}: ${JSON.stringify(texts.map((m) => m.type))}`));
			}, ms);
			const wake = () => {
				if (!check()) return;
				clearTimeout(timer);
				waiters.delete(wake);
				resolve();
			};
			waiters.add(wake);
		});
	return { socket, texts, frames, wait };
}

before(async () => {
	fake = await fakeSpeech(TOKEN);
	copy = await pluginCopy();
	t = await testServer({ plugins: [copy] }, context);
	const owner = await machineOwner(t, context);
	anna = await signedIn(owner);
	pi = (await thingsStore(t.host, context)).pi;
	place = await t.host.root(async (ctx) => {
		const made = await makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{ workspace: pi, name: "Talking", input: {}, by: { kind: "person", person: anna.person } },
			ctx,
		);
		return made.workspace;
	}, context);
	session = sessionOf(place);
	leo = await signedIn(await person(t, { name: "Leo", in: [place], role: "viewer" }, context));
	speech = await t.host.root(async (ctx) => {
		// Pi's file vault is made when its kind registers: a secret put before it is refused.
		const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
		await until(vault.thing, (id) => id !== "", within("the file vault", ctx));
		const one = await ctx.get(OneThing, { kind: SpeechKind.name });
		return until(one.thing, (id) => id !== "", within("the seeded speech service", ctx));
	}, context);
});

after(async () => {
	await t?.close(context);
	await fake?.close();
	if (copy !== undefined) await rm(copy, { recursive: true, force: true });
});

describe("the speech service", () => {
	it("is seeded in Global, set by its admin, its token dropped once and kept in Secrets only", async () => {
		await setUp(fake.url, TOKEN);
		await as(anna, async (ctx) => {
			const ref = await ctx.get(SpeechKind.contract, { workspace: pi, thing: speech as never });
			await until(ref.tokenSet!, (set) => set, within("the token set", ctx));
			await until(ref.url!, (url) => url === fake.url, within("the address", ctx));
		});
		const row = await t.host.root(
			async (ctx) => (await (await ctx.get(VoiceStore, {})).speeches.one.page({ speech }, 1, ctx)).items[0],
			context,
		);
		assert.ok(row !== undefined && row.token !== "" && !row.token.includes(TOKEN), "the store keeps a handle only");
		// Leo, a Viewer of the session, reads it where it comes down to him, and changes nothing.
		await as(leo, async (ctx) => {
			const ref = await ctx.get(SpeechKind.contract, { workspace: place, thing: speech as never });
			assert.equal(ref.setToken, undefined);
			assert.equal(ref.tokenDrop, undefined);
			await until(ref.url!, (url) => url === fake.url, within("Leo reads the address", ctx));
		});
	});

	it("lists its engines and voices for people", async () => {
		await as(leo, async (ctx) => {
			const service = await ctx.get(VoiceService, {});
			await until(service.configured, (on) => on, within("configured", ctx));
			const voices = await until(service.voices, (value) => value !== null, within("the voices", ctx));
			assert.deepEqual(
				voices?.engines.map((engine) => [engine.id, engine.voices.length, engine.languages.length]),
				[
					["supertonic", 2, 2],
					["pocket", 1, 0],
				],
			);
		});
	});
});

describe("a person's voice room", () => {
	it("bridges to the service's room as the person, the page's commands filtered, audio both ways", async () => {
		const r = await room(anna);
		await r.wait(() => r.texts.some((m) => m.type === "welcome"), "welcome");
		r.socket.send(JSON.stringify({ type: "config", engine: "supertonic", voice: "supertonic-M1", speed: 1.1 }));
		r.socket.send(JSON.stringify({ type: "bogus" }));
		r.socket.send(JSON.stringify({ type: "speak", id: "a-0", text: "Hello." }));
		await r.wait(() => r.texts.some((m) => m.type === "tts_done"), "the sentence said");
		assert.equal(r.frames.length, 1, "the speech's audio");
		assert.equal(r.frames[0]?.[0], 1, "kind 1: the agent's speech");
		r.socket.send(new Uint8Array(640));
		await r.wait(() => r.texts.some((m) => m.type === "final"), "the transcript");
		const connection = fake.rooms.at(-1)!;
		assert.match(connection.headers.room ?? "", /^p2-roam-[0-9a-f]{40}$/);
		assert.equal(connection.headers.id, anna.person.replace(/[^A-Za-z0-9_-]/g, ""));
		assert.equal(connection.headers.role, "owner");
		assert.equal(decodeURIComponent(connection.headers.name ?? ""), anna.name);
		assert.deepEqual(
			connection.commands.map((command) => command.type),
			["config", "speak"],
			"only the room's commands pass",
		);
		assert.equal(connection.audioBytes, 640);
		r.socket.close();
	});

	it("is refused for a reader who may not send to the session's agent", async () => {
		await refused(
			as(leo, async (ctx) =>
				(await ctx.get(VoiceService, {})).roomUrl({ session, conversation: CONVERSATION }, ctx),
			),
			"forbidden",
		);
	});
});

describe("the preferences", () => {
	it("are kept by the server for the person who sets them", async () => {
		const chosen = [
			[VoicePreference, { engine: "supertonic", voice: "supertonic-F1", speed: 1.2, language: "de" }],
			[PausePreference, 0.7],
			[UtterancePreference, "write"],
			[AnswersPreference, "show"],
		] as const;
		for (const [{ name, version }, value] of chosen) {
			await as(anna, async (ctx) => (await ctx.get(MyPreferences, { key: name })).set({ version, value }, ctx));
			const kept = await as(anna, async (ctx) => (await ctx.get(MyPreferences, { key: name })).current.value);
			assert.deepEqual(kept, { version, value });
		}
	});
});

describe("the routes", () => {
	it("plays a voice's sample and takes the voice log for a signed-in person, nobody else", async () => {
		const query = new URLSearchParams({ engine: "supertonic", voice: "supertonic-F1", speed: "1.1", language: "de" });
		const auth = { Authorization: `Bearer ${anna.token}` };
		const sample = await fetch(http(`${SAMPLE_PATH}?${query}`), { headers: auth });
		assert.equal(sample.status, 200);
		assert.equal(sample.headers.get("content-type"), "audio/wav");
		assert.deepEqual(Buffer.from(await sample.arrayBuffer()), FAKE_WAV);
		assert.deepEqual(fake.spoken.at(-1), {
			text: SAMPLE_TEXT.de,
			engine: "supertonic",
			voice: "supertonic-F1",
			speed: 1.1,
			language: "de",
		});
		assert.equal((await fetch(http(`${SAMPLE_PATH}?${query}`))).status, 401);
		const logged = await fetch(http(LOG_PATH), {
			method: "POST",
			headers: { ...auth, "Content-Type": "application/json" },
			body: JSON.stringify({ client: "abc", events: [{ t: Date.now(), message: "hello from the test" }] }),
		});
		assert.equal(logged.status, 200);
	});
});

/** The real service's token file, when the real round trip is asked for. */
const REAL = process.env.BADLOGIC_VOICE_REAL;

describe("the real speech service", { skip: REAL === undefined ? "BADLOGIC_VOICE_REAL is not set" : false }, () => {
	it("speaks a sentence in the room and hears it back as the microphone, through the bridge", async () => {
		const env = readFileSync(REAL!, "utf8");
		const token = /^VOICE_TOKEN=(.*)$/m.exec(env)?.[1]?.trim() ?? "";
		assert.ok(token !== "", "VOICE_TOKEN in the file");
		await setUp("https://voice.mariozechner.at", token);
		const voices = await as(anna, async (ctx) => {
			const service = await ctx.get(VoiceService, {});
			return until(
				service.voices,
				(value) => value?.engines.some((engine) => engine.voices.length > 0) ?? false,
				within("the real voices", ctx),
			);
		});
		console.log(
			`real voices: ${voices?.engines.map((engine) => `${engine.id} (${engine.voices.length})`).join(", ")}`,
		);
		// A sample through the route: a WAV of the sentence.
		const query = new URLSearchParams({ engine: "supertonic", voice: "supertonic-F1", speed: "1", language: "en" });
		const sample = await fetch(http(`${SAMPLE_PATH}?${query}`), {
			headers: { Authorization: `Bearer ${anna.token}` },
		});
		assert.equal(sample.status, 200);
		const wav = new Uint8Array(await sample.arrayBuffer());
		console.log(`real sample: ${wav.byteLength} bytes of audio/wav`);
		// The room: a sentence spoken comes back as audio.
		const r = await room(anna);
		await r.wait(() => r.texts.some((m) => m.type === "welcome"), "welcome", 20_000);
		r.socket.send(JSON.stringify({ type: "config", engine: "supertonic", voice: "supertonic-F1", speed: 1 }));
		r.socket.send(JSON.stringify({ type: "speak", id: "real-0", text: "Hello from Pi Roam's voice mode." }));
		await r.wait(() => r.texts.some((m) => m.type === "tts_done" && m.id === "real-0"), "the sentence said", 60_000);
		const audio = r.frames.filter((frame) => frame[0] === 1).reduce((sum, frame) => sum + frame.byteLength, 0);
		const start = r.texts.find((m) => m.type === "tts_start");
		console.log(`real speech: ${audio} bytes of PCM at ${String(start?.sampleRate)} Hz`);
		assert.ok(audio > 10_000, "the sentence's audio came back");
		// The sample's sentence as the microphone (16 kHz PCM16, 20 ms frames, then a second of silence): its words come
		// back as the transcript.
		// In real time, as a microphone sends it: the room drops audio that comes faster.
		const pcm = pcm16k(wav);
		const frame = 320;
		const audioFrames = [];
		for (let at = 0; at < pcm.length; at += frame) audioFrames.push(pcm.slice(at, at + frame));
		for (let index = 0; index < 75; index++) audioFrames.push(new Int16Array(frame));
		const started = performance.now();
		for (const [index, each] of audioFrames.entries()) {
			const due = started + index * 20 - performance.now();
			if (due > 0) await new Promise((resolve) => setTimeout(resolve, due));
			r.socket.send(each);
		}
		// The service ends an utterance at each pause: "Hi." comes first, the rest after it.
		const heard = () =>
			r.texts
				.filter((m) => m.type === "final")
				.map((m) => String(m.text))
				.join(" ");
		await r
			.wait(() => /sound|answers|read/i.test(heard()), "the transcript", 60_000)
			.catch((error: unknown) => {
				console.log(
					`real room said: ${JSON.stringify(r.texts.filter((m) => m.type === "final" || m.type === "error"))}`,
				);
				throw error;
			});
		console.log(`real transcript: ${JSON.stringify(heard())}`);
		r.socket.close();
	});
});

/** A 16-bit mono WAV's samples at 16 kHz (linear resampling). */
function pcm16k(wav: Uint8Array): Int16Array {
	const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
	let rate = 16000;
	let at = 12;
	while (at + 8 <= wav.byteLength) {
		const id = String.fromCharCode(...wav.slice(at, at + 4));
		const size = view.getUint32(at + 4, true);
		if (id === "fmt ") rate = view.getUint32(at + 12, true);
		if (id === "data") {
			const count = Math.floor(Math.min(size, wav.byteLength - at - 8) / 2);
			const samples = new Int16Array(count);
			for (let index = 0; index < count; index++) samples[index] = view.getInt16(at + 8 + index * 2, true);
			const out = new Int16Array(Math.floor((count * 16000) / rate));
			for (let index = 0; index < out.length; index++) {
				const position = (index * rate) / 16000;
				const left = Math.floor(position);
				const right = Math.min(left + 1, count - 1);
				const fraction = position - left;
				out[index] = Math.round((samples[left] ?? 0) * (1 - fraction) + (samples[right] ?? 0) * fraction);
			}
			return out;
		}
		at += 8 + size + (size % 2);
	}
	throw new Error("no data chunk in the WAV");
}
