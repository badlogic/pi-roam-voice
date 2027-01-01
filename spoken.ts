// Whom other plugins' server code talks with by voice (`SpeechDoor.speaking`): what is held, per conversation, and the one on
// the server who tells each session's worker (`Spoken`), again when that worker began anew. What is held lies in the
// process, not in this file: another version of the plugin finds it, and tells it on.

import {
	type Ctx,
	contribute,
	type FacetHost,
	forbidden,
	type PersonId,
	type PiRoamPrincipal,
	reportWarning,
	SessionId,
	sleep,
	until,
	untilAborted,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { checkValue } from "@earendil-works/pi-roam/v1/server";
import { Language, Spoken } from "./contract.ts";
import { voicePlugin } from "./plugin.ts";
import { maySend } from "./speech.ts";

/** How long a holder waits for the agent to be told, and how long until a worker that didn't answer is asked again. */
const TOLD_MS = 3000;
const AGAIN_MS = 2000;

type Hold = {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly person: PersonId;
	readonly language: string | undefined;
	/** The worker has it. */
	readonly told: () => void;
};

/** What is held, oldest first; `heard` is called after each change. */
type Held = { readonly holds: Set<Hold>; readonly heard: Set<() => void> };
const PLACE = Symbol.for("badlogic.voice.spoken");
const kept = globalThis as { [PLACE]?: Held };
kept[PLACE] ??= { holds: new Set(), heard: new Set() };
const held: Held = kept[PLACE];

const changed = () => {
	for (const hear of [...held.heard]) hear();
};

/** Has the agent of `conversation` answer `person` by voice until the answered call, or until `ctx` ends. */
export async function speaking(
	at: {
		readonly session: SessionId;
		readonly conversation: ConversationKey;
		readonly person: PersonId;
		readonly language?: string | undefined;
	},
	ctx: Ctx,
): Promise<() => void> {
	const { session, conversation, person, language } = at;
	const ends = ctx.abortSignal;
	if (ends === undefined) throw new Error("badlogic.voice: speaking needs a ctx that ends with its caller");
	const wrong =
		checkValue(SessionId, session) ??
		checkValue(ConversationKey, conversation) ??
		(language === undefined ? undefined : checkValue(Language, language));
	if (wrong !== undefined) throw new Error("badlogic.voice: speaking was given no session, conversation or language");
	if (!(await maySend(session, { kind: "person", person, name: "" }, ctx)))
		throw forbidden("badlogic.voice: this person may not send to the session's agent");
	ends.throwIfAborted();
	const isTold = Promise.withResolvers<void>();
	const hold: Hold = { session, conversation, person, language, told: isTold.resolve };
	const release = () => {
		ends.removeEventListener("abort", release);
		isTold.resolve();
		if (held.holds.delete(hold)) changed();
	};
	ends.addEventListener("abort", release, { once: true });
	held.holds.add(hold);
	changed();
	// What the caller sends next should find the agent told; one whose worker is slow is told later.
	await Promise.race([isTold.promise, sleep(TOLD_MS, ctx).catch(() => {})]);
	return release;
}

const placeOf = ({ session, conversation }: Hold) => `${session}/${conversation}`;
const holdsAt = (place: string) => [...held.holds].filter((hold) => placeOf(hold) === place);

/** Tells the workers what is held, on `host`. */
export function serveSpoken(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, voicePlugin.id("spoken"), (self) => {
		self.onLive(async (ctx) => {
			const telling = new Map<string, () => void>();
			const hear = () => {
				for (const hold of held.holds) {
					const place = placeOf(hold);
					if (telling.has(place)) continue;
					telling.set(place, () => {});
					void tell(hold, place, (next) => telling.set(place, next), ctx).finally(() => {
						telling.delete(place);
						// Held again just as the last one went.
						if (ctx.abortSignal?.aborted !== true && holdsAt(place).length > 0) hear();
					});
				}
				for (const next of [...telling.values()]) next();
			};
			held.heard.add(hear);
			hear();
			try {
				await untilAborted(ctx);
			} finally {
				held.heard.delete(hear);
			}
		});
	});
}

/** Keeps the worker of `at` told while anything is held there. `listen` takes what to call when that changed. */
async function tell(
	{ session, conversation }: Hold,
	place: string,
	listen: (next: () => void) => void,
	ctx: Ctx,
): Promise<void> {
	let isReported = false;
	const isOver = () => ctx.abortSignal?.aborted === true;
	while (holdsAt(place).length > 0 && !isOver()) {
		try {
			const spoken = await ctx.get(Spoken, { session, conversation });
			try {
				for (let holds = holdsAt(place); ; holds = holdsAt(place)) {
					const change = new AbortController();
					listen(() => change.abort());
					// The language of who came last counts.
					const people = new Map<PersonId, string | undefined>();
					for (const { person, language } of holds) {
						people.delete(person);
						people.set(person, language);
					}
					const told = [...people].map(([person, language]) => ({
						person,
						...(language === undefined ? {} : { language }),
					}));
					await spoken.set({ people: told }, ctx);
					for (const hold of holds) hold.told();
					if (holds.length === 0) return;
					// Until something changed, or the worker began anew and knows nothing.
					await until(spoken.on, (on) => !on, withAbortSignal(change.signal, ctx)).catch((error: unknown) => {
						if (!change.signal.aborted) throw error;
					});
				}
			} finally {
				spoken.release();
			}
		} catch (error) {
			if (isOver()) return;
			if (!isReported)
				reportWarning(`badlogic.voice: an agent doesn't know it is talked with: ${String(error)}`, ctx);
			isReported = true;
			await sleep(AGAIN_MS, ctx).catch(() => {});
		}
	}
}
