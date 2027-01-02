// What the voice plugin offers other plugins' server code: speech at a place, through the Speech service that counts there
// (`SpeechDoor`). Server facets only: no page or worker loads this file. A plugin that needs it names this one in its
// `requires` and `requiresFrom`, `atLeast` the version whose contract it imports; while this one is off there is no door.
//
// The door hands out neither the address nor the token of the speech server (both change at each start of the one run
// here): it opens the room itself, and has it speak as the service says. It checks no caller: whoever holds it admits
// their own (as the game lab does: Play on the lab's robot) and tells the room who is talking.

import type { Ctx, PersonId, SessionId, Source, Watchable, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Model, Setup, SpeechId } from "./contract.ts";
import { voicePlugin } from "./plugin.ts";

/** Who owns a voice room, and the language answers are spoken in there (`de`, `en`). */
export type RoomPerson = { readonly id: string; readonly name: string; readonly language: string };

/** What goes on in a talk: nobody speaks; the person does; the agent works and says nothing yet; its words are heard. */
export type TalkPhase = "listening" | "hearing" | "thinking" | "speaking";

/**
 * Why a talk ended by itself, or didn't begin: `page`, somebody talks or dictates in Pi's page for this session; `missing`,
 * speech can't be used there now (`look` says more); `taken`, another talk has this conversation; `mayNot`, the person may
 * not send to the session's agent (any more); `gone`, the speech service went away; `replaced`, this plugin is being replaced
 * or turned off: look the door up again and start anew; `failed`, something else, in the server's log.
 */
export type TalkEnd = "page" | "missing" | "taken" | "mayNot" | "gone" | "replaced" | "failed";

/** What to show of a talk. */
export type TalkWords = {
	/** The person's words, also while they are being said; "" before the first and after `typed("")`. */
	readonly mine: string;
	/** The answer to them as it is written (Markdown), muted or not; "" from the moment something new is said. */
	readonly answer: string;
	/** It is on its way, and nothing of it is there. */
	readonly thinks: boolean;
	/** The answer is whole: the agent's run is over. */
	readonly done: boolean;
};

export type TalkStart = {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	/** Who talks. */
	readonly person: PersonId;
	/** What is spoken, both ways (`de`); left out, English or German, whichever each answer is. */
	readonly language?: string | undefined;
	/**
	 * Places what the person said as a message, as yours (its author and words around it are your choice). A rejection tries
	 * it again with the same `requestId` when it may pass (a lost link); a refusal drops it.
	 */
	send(text: string, requestId: string): Promise<unknown>;
	/**
	 * The next piece of speech, mono PCM of 16 bits, little-endian, at `rate` (24000 or 44100). Play it after the one before,
	 * at once: what is heard when is reckoned from the lengths.
	 */
	play(rate: number, samples: Uint8Array): void;
	/** Quiet at once: drop what wasn't played. */
	hush(): void;
	phase(now: TalkPhase): void;
	/** What to show, each time it changed (`TalkWords`). */
	words(now: TalkWords): void;
	/** It ended by itself, once; nothing is called after it, after `close` or after `ctx` ended, nor before `talk` answered. */
	ended(why: TalkEnd): void;
};

export type Talk = {
	/**
	 * What the microphone hears: mono PCM of 16 bits at 16 kHz, in pieces of any length, without your own playback in it
	 * (echo cancellation is the caller's; what is left of it is told by its words).
	 */
	hear(samples: Uint8Array): void;
	/** The microphone was closed: what was begun counts as said. `hear` opens it again. */
	deaf(): void;
	/** Muted, answers are only written (`words`); in the middle of a sentence it ends there. */
	mute(on: boolean): void;
	/** The person wrote `text` instead (you sent it): its answer is read, too. `""`: something else the agent answers. */
	typed(text: string): void;
	/** Says `markdown` besides the answers, after what is being said; `most`: no more than so many characters, whole sentences. */
	say(markdown: string, most?: number): void;
	/** Ends what is being said, and reads none of the answers there are any further; the talk goes on. */
	cut(why: string): void;
	close(): void;
};

/** One of the things voice mode downloads, as our own list shows it. */
export type SetUpPart = {
	/** The recognizer (`parakeet`, always needed: it comes along by itself), or an engine that speaks. */
	readonly part: "parakeet" | "supertonic" | "qwen";
	/** As our list names it: "Speech recognition", "Supertonic", "Qwen". */
	readonly name: string;
	/** Our line under it: what it is, or what is wrong and what to do ("Slow here: answers may pause", "Not enough disk space"). */
	readonly line: string;
	readonly bytes: number;
	/** Where its licence is read. */
	readonly licence: string;
	/** Our list has it ticked at first. */
	readonly ticked: boolean;
	readonly state: "missing" | "downloading" | "checking" | "ready" | "slow" | "unsupported" | "failed";
	/** How much of it is here, 0 to 1. */
	readonly share: number;
};

export type SetUpNow = {
	/** The person may download: Manage on Global's Speech service, as on our page. */
	readonly may: boolean;
	/** `ready`: he can speak. `elsewhere`: speech runs on another machine that doesn't answer; only an admin's Settings help. */
	readonly state: "ready" | "unasked" | "starting" | "downloading" | "failed" | "elsewhere";
	readonly parts: readonly SetUpPart[];
};

/** Speech for server code. Each call finds the server as it is now: nothing it answers is kept over a restart of it. */
export type SpeechDoor = {
	/**
	 * The Speech service that counts at `workspace`: its own, or the nearest from above, in the end the Pi's in Global;
	 * `undefined`: the place takes none.
	 */
	at(workspace: WorkspaceId, ctx: Ctx): Promise<SpeechId | undefined>;
	/** Whether it can be used now (`ready`), else what stands in the way; and the model that speaks there now. */
	look(speech: SpeechId, ctx: Ctx): Promise<{ readonly state: Setup["state"]; readonly model: Model | null }>;
	/**
	 * The place's own Speech service, made by `by` where it has none; asked again, the one there. Its model and voice are
	 * picked for `language` when Qwen is there: a voice of its own in that language; else it speaks as the Pi does,
	 * until somebody chooses on its page.
	 */
	give(
		at: { readonly workspace: WorkspaceId; readonly language: string; readonly by: Source },
		ctx: Ctx,
	): Promise<SpeechId>;
	/**
	 * A socket into room `room` (`p2-` and 3 to 160 of `A-Z a-z 0-9 _ -`) as `person`, its owner; the protocol is
	 * `voice/protocol.ts`'s, without `config` and `vad`: the door sends those, at first and whenever
	 * the service's model or voice, or what ends an utterance on this Pi, is changed. `undefined` while the server can't be used. The caller closes it.
	 */
	room(speech: SpeechId, room: string, person: RoomPerson, ctx: Ctx): Promise<WebSocket | undefined>;
	/**
	 * Since 0.4.1: whether voice mode or dictation is on in a session, or in one
	 * `conversation` of it, for anybody, live: from the tap that turns either on, muted too, to the one that turns it off.
	 * It is false within some 5 seconds after the page was closed or left the conversation, and within half a minute after
	 * its connection was lost; a page loaded again and this plugin replaced don't show. Rooms opened by `room` don't count.
	 *
	 * It reveals that somebody has the microphone on there, to whoever holds the door; not who, nor how many: a caller that
	 * only has to be quiet meanwhile needs neither.
	 */
	watching(
		at: { readonly session: SessionId; readonly conversation?: ConversationKey | undefined },
		ctx: Ctx,
	): Promise<Watchable<boolean>>;
	/**
	 * Since 0.4.2: has the agent of `conversation` know that `person` talks with it by
	 * voice and hears its answers, as it does in voice mode, in `language` (a tag as `de`) when that isn't English. Call it
	 * before the first message: it answers once the agent is told, or after 3 seconds, and it is told then as soon as its
	 * worker is there.
	 *
	 * It is held, not set: until the answered call, or until `ctx` ends, whichever is first. `ctx` is that of the caller's
	 * part that lasts as long as the talk (an `onLive`), never a request's; one that can't end is refused. Each holder and
	 * the page's voice mode stand for themselves: it ends with the last. This plugin replaced and a worker that began anew
	 * don't end it. `watching` doesn't count it.
	 *
	 * It acts for a person: the caller must have made sure that it is this person who talks, that they want it, and that it
	 * releases when they stop or may no longer send there. Refused here: a person who may not send to the session's agent
	 * as it begins.
	 */
	speaking(
		at: {
			readonly session: SessionId;
			readonly conversation: ConversationKey;
			readonly person: PersonId;
			readonly language?: string | undefined;
		},
		ctx: Ctx,
	): Promise<() => void>;
	/**
	 * Since 0.4.3: a talk of `person` with the agent of `conversation`, run here as voice mode runs it on the page: a room
	 * with the model and voice that count at the session, the end of speech as this Pi has it, broken-off sentences joined,
	 * real words interrupt (noise and the echo of the answer don't), "stop" stops the run, each message goes once and in order,
	 * answers are read aloud as they are written. The agent knows that it is talked with (`speaking`) for as long. You hear,
	 * play and show. An answer being written when it begins isn't read.
	 *
	 * Answers the talk once it listens, or why it can't begin (a string). It lasts until `close`, the end of `ctx` (an `onLive`'s;
	 * one that can't end is refused) or `ended`. The caller must have made sure that it is this person who talks; that they may
	 * send is checked here, for as long as it lasts.
	 */
	talk(start: TalkStart, ctx: Ctx): Promise<Talk | TalkEnd>;
	/**
	 * Since 0.4.3: says `markdown` once, without a talk, in the voice that counts at the session; quiet (`undefined`) while
	 * somebody talks or dictates in Pi's page there, or speech can't be used. Answers what stops it; it also stops with `ctx`.
	 */
	say(
		what: Pick<TalkStart, "session" | "person" | "language" | "play" | "hush"> & {
			readonly markdown: string;
			readonly most?: number;
		},
		ctx: Ctx,
	): Promise<(() => void) | undefined>;
	/**
	 * Since 0.5.0: what voice mode needs to be downloaded on this Pi, live, with our words in `language` (English or German), and the
	 * download itself as `person`: with their right, and kept with their name as accepting the licences. Call `download` only for
	 * what this person asked for. `parts`: the engines, one at least; also later, to add one. Refused without the right.
	 */
	setUp(
		at: { readonly person: PersonId; readonly language?: string | undefined },
		ctx: Ctx,
	): Promise<{
		readonly now: Watchable<SetUpNow>;
		download(parts: readonly ("supertonic" | "qwen")[], ctx: Ctx): Promise<void>;
	}>;
};

/** The door, the voice plugin's one contribution; `undefined` while it isn't there. */
export const SpeechDoors = voicePlugin.registry<SpeechDoor, SpeechDoor | undefined>("door", { version: 1 });
