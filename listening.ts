// Where voice mode or dictation is on now, on the server: the page's bridged rooms (`bridge.ts`), for other plugins' server
// code (`SpeechDoor.watching`). A room is there from the tap that turns either on to the one that turns it off, muted too.
// Rooms other plugins open through the door never come here.
//
// A room that ended by itself counts for a moment more: the page is being loaded again, the plugin was replaced, or the speech
// server started again, and it is back within seconds. What is noted lies in the process, not in this file: another version
// of the plugin finds it.

import { bool, type FacetHost, type PiRoamPrincipal, SessionId, str, untilAborted } from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

/** How long a room that ended by itself still counts. */
const BACK_MS = 5000;

/** The rooms of one conversation: how many are open, and until when (ms) one that ended still counts. */
type Rooms = { open: number; until: number };

/** By session, then conversation; `heard` is called after each change. */
type Noted = { readonly sessions: Map<string, Map<string, Rooms>>; readonly heard: Set<() => void> };

const PLACE = Symbol.for("badlogic.voice.listening");
const kept = globalThis as { [PLACE]?: Noted };
kept[PLACE] ??= { sessions: new Map(), heard: new Set() };
const noted: Noted = kept[PLACE];

const changed = () => {
	for (const hear of [...noted.heard]) hear();
};

/** Notes a room of the page in `conversation` of `session`; what it answers ends it, `done`: turned off, not only gone. */
export function listens(session: string, conversation: string): (done: boolean) => void {
	const conversations = noted.sessions.get(session) ?? new Map<string, Rooms>();
	noted.sessions.set(session, conversations);
	const rooms = conversations.get(conversation) ?? { open: 0, until: 0 };
	conversations.set(conversation, rooms);
	rooms.open++;
	changed();
	let ended = false;
	return (done) => {
		if (ended) return;
		ended = true;
		rooms.open--;
		// Turned off here, it may still be on in another tab, or for somebody else, whose room may be on its way back.
		if (!done) rooms.until = Date.now() + BACK_MS;
		changed();
	};
}

/** Whether a room counts now, in `conversation` or (`""`) anywhere in the session, and when (ms) to look again. */
function look(session: string, conversation: string): { on: boolean; again: number | undefined } {
	const now = Date.now();
	const conversations = noted.sessions.get(session);
	let [on, again] = [false, undefined as number | undefined];
	for (const [key, rooms] of conversations ?? []) {
		if (rooms.open === 0 && rooms.until <= now) {
			conversations?.delete(key);
			continue;
		}
		if (conversation !== "" && key !== conversation) continue;
		on = true;
		if (rooms.open === 0) again = Math.max(again ?? 0, rooms.until);
	}
	if (conversations?.size === 0) noted.sessions.delete(session);
	return { on, again };
}

/** Whether voice mode or dictation is on in a session, or in one conversation of it, for anybody. */
export const Listening = voicePlugin.local("listening", {
	version: 1,
	/** `conversation`: `""` for any of the session. */
	params: { session: SessionId, conversation: str() },
	members: { on: bool() },
});

/** Serves `Listening` on `host`. */
export function serveListening(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Listening, ({ session, conversation }, self) => {
		const on = self.writable(look(session, conversation).on);
		self.onLive(async (ctx) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const hear = () => {
				clearTimeout(timer);
				const now = look(session, conversation);
				if (now.on !== on.value) on.set(now.on);
				if (now.again !== undefined) timer = setTimeout(hear, Math.max(0, now.again - Date.now()) + 5);
			};
			noted.heard.add(hear);
			hear();
			try {
				await untilAborted(ctx);
			} finally {
				noted.heard.delete(hear);
				clearTimeout(timer);
			}
		});
		return { on: self.derive([on], ([value]) => value) };
	});
}
