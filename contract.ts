// What the voice plugin offers every facet of other plugins: its two kinds.
//
// - the Speech service (`badlogic.voice.speech`): where pi-speech runs, this machine or another one's address and token, one in
//   Global, seeded so every session reaches it, and what speaks at a place. Admins of Global manage where it runs.
// - the speech service tools (`badlogic.voice.tools`): the set a place's agents get the tools over the speech service from.
//   Voice mode itself never depends on it.
//
// What others' server code calls is in `contract.server.ts`; what only this plugin's own facets share, in `own.ts`.

import {
	admin,
	bool,
	EpochMs,
	editor,
	type IdOf,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { voicePlugin } from "./plugin.ts";

/** A speech service's address (`https://voice.example.com`). */
export const SpeechUrl = str({ min: 1, max: 500, pattern: "^https?://[^\\s/]+(/[^\\s]*)?$" });

/** A speech service's bearer token. */
export const SpeechToken = str({ min: 1, max: 4096 });

/** A voice's id (`supertonic-F1`). */
export const VoiceId = str({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });

/** The speech engines by their names in what is stored: Supertonic and Qwen. */
export const Model = oneOf("supertonic", "qwen");
export type Model = Static<typeof Model>;

/** What speaks, for everyone on this Pi: the model, and the voice chosen last for each; "": none was. */
export const Speaker = obj({ model: Model, supertonic: str(), qwen: str() });
export type Speaker = Static<typeof Speaker>;

/**
 * What ends an utterance: `pause`, a fixed pause (each person's `PausePreference`); `smart`, that who speaks sounds
 * finished, a small model says, and in any case `LongestPreference`. Without that model it is the fixed pause.
 */
export const Ends = oneOf("pause", "smart");
export type Ends = Static<typeof Ends>;

/**
 * What the speech server that ships with the plugin is doing: `supported` where the plugin has one for this machine;
 * `done` of `total` bytes while its models download; `problem` why it failed (it tries again by itself).
 */
export const OwnProgress = obj({
	supported: bool(),
	phase: oneOf("off", "starting", "downloading", "ready", "failed"),
	done: num(),
	total: num(),
	problem: union([str(), nul()]),
});
export type OwnProgress = Static<typeof OwnProgress>;

/**
 * What stands between a person and voice mode: nothing (`ready`); nobody set this machine up yet (`unasked`: the voices'
 * licence to accept, then the download); it starts, downloads (`percent` of `total` bytes) or failed (`problem`; it tries
 * again by itself); or an address elsewhere is needed, missing or not usable (`elsewhere`).
 */
export const Setup = obj({
	state: oneOf("ready", "unasked", "starting", "downloading", "failed", "elsewhere"),
	percent: num(),
	total: num(),
	problem: union([str(), nul()]),
});
export type Setup = Static<typeof Setup>;

/**
 * The Speech service: always pi-speech. Global's says where it runs: on this machine (`own`, the plugin's own server, where
 * it has one for the machine), or on another one at an address, with whether its token is set (the token stays in Secrets);
 * `asked`: somebody chose this machine, only then it starts and downloads, once a person accepted the voices' licence;
 * `ends`: what ends an utterance, for the whole Pi. One in another place (`global`: false; a game lab's) only chooses what
 * speaks there and below it: `speaker`, null while nothing was chosen and it speaks as Global's does.
 */
export const SpeechKind = voicePlugin.thing("speech", {
	version: 5,
	// One per place, the nearest counts: made with "Override here", as the sets of agents' tools. Agents make and disable
	// one only as Admin, people as Editor.
	placeAtLeast: { people: editor, agents: admin },
	make: { atLeast: { people: editor, agents: admin } },
	override: true,
	state: {
		url: str(),
		tokenSet: bool(),
		own: bool(),
		ownProgress: OwnProgress,
		asked: bool(),
		global: bool(),
		speaker: union([Speaker, nul()]),
		ends: Ends,
	},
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
		setOwn: method(obj({ own: bool() })),
		choose: method(obj({ model: union([Model, nul()]), voice: opt(VoiceId) })),
		setEnds: method(obj({ ends: Ends })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["url", "tokenSet", "own", "ownProgress", "asked", "global", "speaker", "ends"],
			atLeast: viewer,
		},
		manage: {
			label: messages.message("tickManage"),
			gives: ["read", "setUrl", "setToken", "tokenDrop", "setOwn", "choose", "setEnds"],
			atLeast: admin,
		},
	},
	seed: { name: "Speech service", input: {} },
});

/** The speech service's id. */
export type SpeechId = IdOf<typeof SpeechKind>;

/** The speech service's id as a schema. */
export const SpeechId = str<SpeechId>({ min: 1, max: 100 });

/**
 * The switches of the agents' tools over the speech service, in the order Settings shows them: each the last part of its
 * tool's name (`badlogic__voice__speech__read`).
 */
export const SPEECH_SWITCHES = ["read", "configure", "drop"] as const;

/**
 * The speech service tools: which of the tools over the speech service a place's agents have, a switch per tool, one set
 * in Pi with every tool on. What they may do with the service stays the service's: its Read and Manage.
 */
export const SpeechToolsKind = voicePlugin.thing("tools", toolSwitches(SPEECH_SWITCHES, "Speech service tools"));
