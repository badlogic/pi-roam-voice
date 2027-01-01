// What the voice plugin offers other plugins' server code: speech at a place, through the Speech service that counts there
// (`SpeechDoor`). Server facets only: no page or worker loads this file. A plugin that must not depend on this one finds
// the door by its name and version when it runs, and has none while this plugin isn't there.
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
	 * Since 0.4.1 (left out before, `undefined` there): whether voice mode or dictation is on in a session, or in one
	 * `conversation` of it, for anybody, live: from the tap that turns either on, muted too, to the one that turns it off.
	 * It is false within some 5 seconds after the page was closed or left the conversation, and within half a minute after
	 * its connection was lost; a page loaded again and this plugin replaced don't show. Rooms opened by `room` don't count.
	 *
	 * It reveals that somebody has the microphone on there, to whoever holds the door; not who, nor how many: a caller that
	 * only has to be quiet meanwhile needs neither.
	 */
	watching?(
		at: { readonly session: SessionId; readonly conversation?: ConversationKey | undefined },
		ctx: Ctx,
	): Promise<Watchable<boolean>>;
	/**
	 * Since 0.4.2 (left out before, `undefined` there): has the agent of `conversation` know that `person` talks with it by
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
	speaking?(
		at: {
			readonly session: SessionId;
			readonly conversation: ConversationKey;
			readonly person: PersonId;
			readonly language?: string | undefined;
		},
		ctx: Ctx,
	): Promise<() => void>;
};

/** The door, the voice plugin's one contribution; `undefined` while it isn't there. */
export const SpeechDoors = voicePlugin.registry<SpeechDoor, SpeechDoor | undefined>("door", { version: 1 });
