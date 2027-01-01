// What this plugin's own facets share, and nobody else may use (that is `contract.ts` and `contract.server.ts`):
//
// - `VoiceService` (on the server): the service's voices for every person, and a single-use address of a conversation's voice
//   room for a person who may send to its agent.
// - `VoiceMode` (on a session's worker): a person's voice mode in one conversation, which turns the prompt section on (short
//   spoken answers), for whoever may send there; `Spoken`, the same for other plugins' server code.
// - the person's voice (voice, speed, language) and their pause before an utterance is sent: preferences, so each person
//   keeps one choice on every browser and in every conversation.
// - the routes: the voice room's socket, a voice's sample, the page's voice log, and the token drop.

import {
	arr,
	bool,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	PersonId,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	WorkspaceId,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Ends, Setup, Speaker, VoiceId } from "./contract.ts";
import { voicePlugin } from "./plugin.ts";

/** A language: the service's ISO 639-1 code ("en", "de"), a BCP 47 tag accepted too ("pt-BR"). */
export const Language = str({ min: 2, max: 20, pattern: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$" });

/**
 * Qwen's voices, once it can be used, and their languages: those that come with the speech server, then those made of a
 * recording by somebody who manages this Pi (`made`: these can be deleted).
 */
export const QwenVoices = obj({
	/** `language`: its recording's; "": not known. */
	voices: arr(obj({ id: str(), name: str(), made: bool(), language: str() })),
	languages: arr(obj({ id: str(), name: str() })),
	defaultLanguage: str(),
});
export type QwenVoices = Static<typeof QwenVoices>;

/** The speech server's voices and languages, with its defaults; `qwen`: null while nobody can use them. */
export const Voices = obj({
	voices: arr(obj({ id: str(), name: str() })),
	languages: arr(obj({ id: str(), name: str() })),
	defaultVoice: str(),
	defaultLanguage: str(),
	qwen: union([QwenVoices, nul()]),
});
export type Voices = Static<typeof Voices>;

/** What voice mode downloads: the speech recognizer (Parakeet, always needed) and the speech engines (one at least). */
export const PARTS = ["parakeet", "supertonic", "qwen"] as const;
export type Part = (typeof PARTS)[number];
export const SPEAKERS = ["supertonic", "qwen"] as const;

/** Their sizes in bytes, to say before anything is downloaded. */
export const PART_BYTES: Readonly<Record<Part, number>> = {
	parakeet: 760_555_950,
	supertonic: 401_276_744,
	qwen: 2_017_148_624,
};

/**
 * How far a part is on the speech server's machine: `none` (no server answers, or an older one), `missing` (not
 * downloaded), `downloading` (`done` of `total` bytes), `checking` (Qwen: tried out), `ready`, `slow` (Qwen: there, but
 * the machine takes `factor` seconds for a second of speech), `unsupported` (Qwen: its processor can't), `failed`
 * (`problem`).
 */
export const PartState = obj({
	state: oneOf("none", "missing", "downloading", "checking", "ready", "slow", "unsupported", "failed"),
	done: num(),
	total: num(),
	factor: num(),
	problem: union([str(), nul()]),
});
export type PartState = Static<typeof PartState>;
export const PartStates = obj({ parakeet: PartState, supertonic: PartState, qwen: PartState });
export type PartStates = Static<typeof PartStates>;

/**
 * Why the speech server can't be used: it doesn't answer (`detail`: why), it refuses the token, it is no pi-speech, it
 * is too old (`detail`: its version), or its models aren't there yet (`detail`: the percent downloaded, "" while none
 * is).
 */
export const ServiceFailure = obj({ kind: oneOf("unreachable", "token", "other", "old", "models"), detail: str() });
export type ServiceFailure = Static<typeof ServiceFailure>;

/**
 * A person's voice: one of the speech server's, the speed, and the language it speaks. `engine`: `ENGINE` or `QWEN`
 * (older versions stored others: the default voice then).
 */
export const VoiceChoice = obj({
	engine: VoiceId,
	voice: VoiceId,
	speed: num({ min: 0.5, max: 2 }),
	language: opt(Language),
});
export type VoiceChoice = Static<typeof VoiceChoice>;

/** The `engine` of the Supertonic voices, Supertonic's, there on every Pi that has voice mode. */
export const ENGINE = "supertonic";

/** The `engine` of the Qwen voices, Qwen3-TTS's, made of recordings, where an admin added them. */
export const QWEN = "qwen";

/** The address a speech service starts with: none until its admin sets one. */
export const NO_URL = "";

/**
 * The speech service as people use it (on the server): its voices (null while it isn't set up or can't be used:
 * `failure` says why) and its version, how far it is set up (`setup`) and its `parts`, `download` and `remove`, `refresh` asking it again, and `roomUrl`, a single-use address of
 * a conversation's voice room for the calling person, who may send to the conversation's agent.
 */
export const VoiceService = voicePlugin.remote("service", {
	version: 13,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		/** Voice mode is offered: the service is set up, and nothing but a passing silence keeps it from being used. */
		configured: bool(),
		voices: union([Voices, nul()]),
		failure: union([ServiceFailure, nul()]),
		version: union([str(), nul()]),
		setup: Setup,
		/** Whether the caller may set it up: Manage on the speech service, an Admin of Global. */
		manage: bool(),
		/** How many bytes this machine's models take on the disk (0: none; 0 too for who may not manage it). */
		stored: num(),
		parts: PartStates,
		/** What speaks in Global; null: nobody chose yet. */
		speaker: union([Speaker, nul()]),
		/** What ends an utterance on this Pi. */
		ends: Ends,
	},
	methods: {
		refresh: method(),
		/**
		 * Has `parts` downloaded, with those there already, in one go (the recognizer comes along). On this machine the first
		 * one sets voice mode up, and Supertonic's accepts its licence for this Pi (kept with who did and when). Again: tries
		 * what failed again. For whoever may manage the speech service.
		 */
		download: method(obj({ parts: arr(oneOf(...PARTS)) })),
		/**
		 * Deletes speech engines. The last one takes the recognizer along, and voice mode here is as before its setup:
		 * refused while it starts or downloads. Voices people made stay. For whoever may manage the speech service.
		 */
		remove: method(obj({ parts: arr(oneOf(...SPEAKERS)) })),
		/** Tries again how fast Qwen is on that machine; uses it although it was too slow. */
		measureQwen: method(),
		acceptQwen: method(),
		/** Deletes a voice made of a recording. For whoever may manage the speech service. */
		removeVoice: method(obj({ voice: VoiceId })),
		roomUrl: method(obj({ session: SessionId, conversation: ConversationKey }), obj({ url: str() })),
		/** The same before there is a session: a room of the caller's own, for the start page. */
		startUrl: method(obj({}), obj({ url: str() })),
	},
});

/** What speaks at a place: as its nearest Speech service says, else as Global's (null: nobody chose yet). */
export const SpeakerAt = voicePlugin.remote("speaker", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	// Which service is nearest is told only while somebody looks.
	state: { speaker: whileFollowed(union([Speaker, nul()])) },
});

/**
 * A person's voice mode in one conversation (on the session's worker): `on` is the caller's; while anyone's is on, the
 * conversation's prompt asks for short spoken answers, in `language` when it isn't English. Send (whoever may send to
 * the agent) switches it; it lasts while the person's page holds it.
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

/**
 * Whom other plugins' server code talks with by voice in a conversation (`SpeechDoor.speaking`), on the session's worker
 * beside `VoiceMode`: the same prompt section, for the server alone. `set` takes everybody at once, the last one's
 * language counts; `on`: somebody is. It is forgotten when the server lets go of it.
 */
export const Spoken = voicePlugin.remote("spoken", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { on: bool() },
	methods: { set: method(obj({ people: arr(obj({ person: PersonId, language: opt(Language) })) })) },
});

/** How the person hears it, whatever speaks: the language it speaks, and how fast (Supertonic). */
export const Speaking = obj({ speed: num({ min: 0.5, max: 2 }), language: opt(Language) });
export type Speaking = Static<typeof Speaking>;
export const SpeakingPreference = voicePlugin.preference<Speaking | null>("speaking", {
	version: 1,
	schema: union([Speaking, nul()]),
	default: null,
});

/** The person's voice of before one was chosen for the whole Pi: its speed and language still count (`speakingOf`). */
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

/** With `Ends`' `smart`: the longest a person can pause before what they said is sent, whatever it sounds like. */
export const LongestPreference = voicePlugin.preference<number>("longest", {
	version: 1,
	schema: num({ min: MIN_PAUSE, max: MAX_PAUSE }),
	default: MAX_PAUSE,
});

/** `WS <ROOM_PATH>/<session>/<conversation>`: the person's voice room of a conversation (a single-use address). */
export const ROOM_PATH = voicePlugin.route("room");

/** `WS <START_PATH>`: a voice room of the person's own before there is a session (a single-use address). */
export const START_PATH = voicePlugin.route("start");

/** `GET <SAMPLE_PATH>?voice&speed&language`: a short sample of a voice as audio/wav, for a signed-in person. */
export const SAMPLE_PATH = voicePlugin.route("sample");

/** `POST <VOICE_PATH>` `{ name, text, audio }` (a WAV file in base64): a voice for this Pi of a recording, by who manages it. */
export const VOICE_PATH = voicePlugin.route("voice");

/** `POST <TRANSCRIPT_PATH>` with a WAV file: `{ text }`, what the recording says. */
export const TRANSCRIPT_PATH = voicePlugin.route("transcript");

/** The largest recording (30 s of mono at 24 kHz and 16 bits, as the page sends it) in bytes, in base64 or not. */
export const MAX_RECORDING_BYTES = 4_000_000;

/** `POST <LOG_PATH>` `{ client, events: [{ t, message }] }`: the page's voice diagnostics, into the server's log. */
export const LOG_PATH = voicePlugin.route("log");

/** `POST <TOKEN_PATH>/<nonce>`: the token drop's address (`SpeechKind.tokenDrop`), the token as the body. */
export const TOKEN_PATH = voicePlugin.route("token");

/** What a voice's sample says, by language (English for one without a sentence here). */
export const SAMPLE_TEXT: Readonly<Record<string, string>> = {
	de: "Hallo! So klinge ich, wenn ich dir meine Antworten vorlese.",
	en: "Hi. This is how I sound when I read my answers to you.",
	es: "¡Hola! Así sueno cuando te leo mis respuestas.",
	fr: "Bonjour ! Voilà ma voix quand je te lis mes réponses.",
	it: "Ciao! Ecco la mia voce quando ti leggo le mie risposte.",
	pt: "Olá! É assim que eu soo quando leio as minhas respostas para você.",
	ru: "Привет! Вот так я звучу, когда читаю тебе свои ответы.",
	ja: "こんにちは。答えを読み上げるときは、こんな声です。",
	ko: "안녕하세요. 답변을 읽어 드릴 때 제 목소리는 이렇습니다.",
};

/** The longest text one speech request synthesizes: the page sends a sentence or two at a time. */
export const MAX_SPEAK_TEXT = 2000;
