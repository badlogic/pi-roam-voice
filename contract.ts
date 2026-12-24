// Voice mode's names, as data every facet imports:
//
// - the Speech service (`badlogic.voice.speech`): the speech service's address and whether its token is set, one in
//   Pi, seeded in Global so every session reaches it; the token is kept in Secrets and never leaves the server. Admins
//   of Global (the owner) manage it.
// - `VoiceService` (on the server): the service's engines and voices for every person, and a single-use address of a
//   conversation's voice room for a person who may send to its agent.
// - `VoiceMode` (on a session's worker): a person's voice mode in one conversation, which turns the prompt section on
//   (short spoken answers), for whoever may send there.
// - the person's voice (engine, voice, speed, language), their pause before an utterance is sent, whether it is sent or
//   written into the message box, and whether answers are read to them: preferences, so each person keeps one choice on
//   every browser and in every conversation.
// - the routes: the voice room's socket, a voice's sample, the page's voice log, and the token drop.

import {
	admin,
	arr,
	bool,
	EpochMs,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { voicePlugin } from "./plugin.ts";

/** A speech service's address (`https://voice.example.com`). */
export const SpeechUrl = str({ min: 1, max: 500, pattern: "^https?://[^\\s/]+(/[^\\s]*)?$" });

/** A speech service's bearer token. */
export const SpeechToken = str({ min: 1, max: 4096 });

/** A voice id of the speech service (`supertonic-F1`), or an engine's (`supertonic`). */
const VoiceId = str({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** A language: the service's ISO 639-1 code ("en", "de"), a BCP 47 tag accepted too ("pt-BR"). */
export const Language = str({ min: 2, max: 20, pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$" });

/** The speech service's `GET /voices`: its engines (their voices and languages) and its default. */
export const Voices = obj({
	engines: arr(
		obj({
			id: str(),
			name: str(),
			streaming: bool(),
			voices: arr(obj({ id: str(), name: str() })),
			languages: arr(obj({ id: str(), name: str() })),
			defaultLanguage: opt(str()),
		}),
	),
	default: obj({ engine: str(), voice: str(), language: opt(str()) }),
});
export type Voices = Static<typeof Voices>;

/** One engine of `Voices`. */
export type TtsEngine = Voices["engines"][number];

/** A person's voice: an engine of the speech service, one of its voices, the speed, and the language it speaks. */
export const VoiceChoice = obj({
	engine: VoiceId,
	voice: VoiceId,
	speed: num({ min: 0.5, max: 2 }),
	language: opt(Language),
});
export type VoiceChoice = Static<typeof VoiceChoice>;

/** The speech service: one in Pi, in Global; its address and whether its token is set (the token stays in Secrets). */
export const SpeechKind = voicePlugin.thing("speech", {
	version: 1,
	state: { url: str(), tokenSet: bool() },
	methods: {
		/** Sets the service's address. */
		setUrl: method(obj({ url: SpeechUrl })),
		/** Replaces the token (kept in Secrets). */
		setToken: method(obj({ token: SpeechToken })),
		/**
		 * A single-use address (5 minutes) that takes the token as a POST's body from a shell on the server's machine
		 * (`curl --data-binary @-`), so the token never passes through a transcript or a tool call.
		 */
		tokenDrop: method(obj({}), obj({ path: str(), expiresAt: EpochMs })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["url", "tokenSet"], atLeast: viewer },
		manage: {
			label: messages.message("tickManage"),
			gives: ["read", "setUrl", "setToken", "tokenDrop"],
			atLeast: admin,
		},
	},
	seed: { name: "Speech service", input: {} },
});

/** The address a speech service starts with: none until its admin sets one. */
export const NO_URL = "";

/**
 * The speech service as people use it (on the server): its engines and voices (`voices`, null while it has no address
 * or token, or doesn't answer: `failure` says why), `refresh` asking it again, and `roomUrl`, a single-use address of
 * a conversation's voice room for the calling person, who may send to the conversation's agent.
 */
export const VoiceService = voicePlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		/** Whether the speech service has an address and a token: voice mode is offered. */
		configured: bool(),
		voices: union([Voices, nul()]),
		failure: union([str(), nul()]),
	},
	methods: {
		refresh: method(),
		roomUrl: method(obj({ session: SessionId, conversation: ConversationKey }), obj({ url: str() })),
	},
});

/**
 * A person's voice mode in one conversation (on the session's worker): `on` is the caller's, while answers are read to
 * them; while anyone's is on, the conversation's prompt asks for short spoken answers, in `language` when it isn't
 * English. Send (whoever may send to the agent) switches it; it lasts while the person's page holds it.
 */
export const VoiceMode = voicePlugin.remote("mode", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { on: bool() },
	methods: { set: method(obj({ on: bool(), language: opt(Language) })) },
	ticks: {
		read: { gives: ["on"] },
		send: { gives: ["on", "set"] },
	},
});

/** The person's voice; null: the speech service's default. */
export const VoicePreference = voicePlugin.preference<VoiceChoice | null>("voice", {
	version: 1,
	schema: union([VoiceChoice, nul()]),
	default: null,
});

/** The shortest, longest and default pause (seconds of silence) that ends an utterance. */
export const MIN_PAUSE = 0.5;
export const MAX_PAUSE = 2;
export const DEFAULT_PAUSE = 0.8;

/** The person's pause before what they said is sent. */
export const PausePreference = voicePlugin.preference<number>("pause", {
	version: 1,
	schema: num({ min: MIN_PAUSE, max: MAX_PAUSE }),
	default: DEFAULT_PAUSE,
});

/** What becomes of an utterance: sent as the person's message, or written into the message box for them to send. */
export const UtterancePreference = voicePlugin.preference<"send" | "write">("utterance", {
	version: 1,
	schema: oneOf("send", "write"),
	default: "send",
});

/** What becomes of an answer: read aloud, or only shown in the conversation. */
export const AnswersPreference = voicePlugin.preference<"read" | "show">("answers", {
	version: 1,
	schema: oneOf("read", "show"),
	default: "read",
});

/** `WS <ROOM_PATH>/<session>/<conversation>`: the person's voice room of a conversation (a single-use address). */
export const ROOM_PATH = voicePlugin.route("room");

/** `GET <SAMPLE_PATH>?engine&voice&speed&language`: a short sample of a voice as audio/wav, for a signed-in person. */
export const SAMPLE_PATH = voicePlugin.route("sample");

/** `POST <LOG_PATH>` `{ client, events: [{ t, message }] }`: the page's voice diagnostics, into the server's log. */
export const LOG_PATH = voicePlugin.route("log");

/** `POST <TOKEN_PATH>/<nonce>`: the token drop's address (`SpeechKind.tokenDrop`), the token as the body. */
export const TOKEN_PATH = voicePlugin.route("token");

/** What a voice's sample says, by language (English for one without a sentence here). */
export const SAMPLE_TEXT: Readonly<Record<string, string>> = {
	de: "Hallo! So klinge ich, wenn ich dir meine Antworten vorlese.",
	en: "Hi. This is how I sound when I read my answers to you.",
};

/** The longest text one speech request synthesizes: the page sends a sentence or two at a time. */
export const MAX_SPEAK_TEXT = 2000;
