// The door to speech for other plugins' server code (`contract.server.ts`): the Speech service that counts at a place, one
// of the place's own, and a voice room that speaks as the service says, also after somebody chose again.

import {
	type Ctx,
	contribute,
	type FacetHost,
	idOf,
	type PiRoamPrincipal,
	ThingsList,
	until,
	type WorkspaceId,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { DEFAULT_SPEED, modelOf, resolved } from "./choice.ts";
import { type RoomPerson, type SpeechDoor, SpeechDoors } from "./contract.server.ts";
import { type Speaker, type SpeechId, SpeechKind, type Voices } from "./contract.ts";
import { voicePlugin } from "./plugin.ts";
import { ServiceState, type SpeechAddress, speakerOf, usableSpeech, withToken } from "./speech.ts";
import { MOST, VoiceStore } from "./store.ts";

/** How long a new Speech service waits for the server to start before it speaks as Global's. */
const START_MS = 30_000;

/** A room the door opened, while its socket lives: whose service speaks in it, and in which language. */
type Open = { readonly socket: WebSocket; readonly speech: SpeechId; readonly language: string };
const open = new Set<Open>();

/** Has `room` speak as its service says now. */
function configure({ socket, language }: Open, voices: Voices | null, speaker: Speaker | null): void {
	const { voice, speed, language: spoken } = resolved(voices, speaker, { speed: DEFAULT_SPEED, language });
	if (voice === "" || socket.readyState !== WebSocket.OPEN) return;
	socket.send(JSON.stringify({ type: "config", voice, speed, ...(spoken === undefined ? {} : { language: spoken }) }));
}

/** Serves the door on `host`, and keeps the rooms it opened speaking as chosen. */
export function serveDoor(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(SpeechDoors, { compose: (table) => table[0]?.value });
	contribute(host, voicePlugin.id("door-rooms"), (self) => {
		const state = self.get(ServiceState, {});
		const store = self.get(VoiceStore, {});
		const speakers = self.liveQuery(store.speakers.all, {}, { first: MOST });
		const addresses = self.liveQuery(store.speeches.all, {}, { first: 1 });
		const now = self.derive(
			[state.voices, speakers, addresses],
			([
				voices,
				{ rows },
				{
					rows: [pi],
				},
			]) => ({
				voices,
				rows,
				pi: pi?.speech ?? "",
			}),
		);
		// Rooms hear a new choice while they are open.
		self.onLive(async (ctx) => {
			for (;;) {
				const told = now.value;
				for (const room of open) configure(room, told.voices, speakerOf(told.rows, room.speech, told.pi));
				await until(now, (next) => next !== told, ctx);
			}
		});
	});
}

/** What speaks for `speech` now. */
async function speakingAt(speech: SpeechId, ctx: Ctx) {
	const store = await ctx.get(VoiceStore, {});
	const state = await ctx.get(ServiceState, {});
	// The first look asks the server.
	if (state.voices.value === null) await state.refresh(ctx);
	const [rows, pi] = [await store.speakers.all.page({}, MOST, ctx), await store.speeches.all.page({}, 1, ctx)];
	return { state, voices: state.voices.value, speaker: speakerOf(rows.items, speech, pi.items[0]?.speech ?? "") };
}

/** The door: the server facet contributes it. */
export const DOOR: SpeechDoor = {
	at: (workspace, ctx) => speechAt(workspace, ctx),
	look: async (speech, ctx) => {
		const { state, voices, speaker } = await speakingAt(speech, ctx);
		const ready = state.setup.value.state === "ready" && voices !== null;
		return { state: state.setup.value.state, model: ready ? modelOf(voices, speaker) : null };
	},
	give: async ({ workspace, language, by }, ctx) => {
		const store = await ctx.get(VoiceStore, {});
		// One a person made there is the place's own already.
		const own = await speechAt(workspace, ctx, "here");
		if (own !== undefined) return own;
		const things = await ctx.get(Things, {});
		const made = await makeThing(
			things,
			SpeechKind,
			{ workspace, name: "Speech service", input: {}, by, key: `place:${workspace}` },
			ctx,
		);
		const { state } = await speakingAt(made.thing, ctx);
		// Asked as the Pi starts, its server may still be starting: what it has shows once it runs.
		if (state.setup.value.state === "starting")
			await until(
				state.setup,
				(now) => now.state !== "starting",
				withAbortSignal(AbortSignal.timeout(START_MS), ctx),
			).catch(() => undefined);
		const { voices } = await speakingAt(made.thing, ctx);
		const chosen = (await store.speakers.one.page({ speech: made.thing }, 1, ctx)).items.length > 0;
		const voice = voices?.qwen?.voices.find((each) => each.language === language);
		if (!chosen && voice !== undefined)
			await store.speak({ speech: made.thing, model: "qwen", voice: voice.id }, ctx);
		return made.thing;
	},
	room: async (speech, room, person, ctx) => {
		const address = await usableSpeech(ctx);
		if (address === undefined) return undefined;
		const socket = await openRoom(address, room, person, ctx);
		const { voices, speaker } = await speakingAt(speech, ctx);
		const one: Open = { socket, speech, language: person.language };
		open.add(one);
		socket.addEventListener("close", () => open.delete(one));
		const first = () => configure(one, voices, speaker);
		if (socket.readyState === WebSocket.OPEN) first();
		else socket.addEventListener("open", first, { once: true });
		return socket;
	},
};

/** The nearest Speech service shown at `workspace` (`here`: living there, shown or not), read as the server. */
async function speechAt(workspace: WorkspaceId, ctx: Ctx, from: "" | "here" = ""): Promise<SpeechId | undefined> {
	const things = await ctx.get(ThingsList, { workspace, kind: SpeechKind.name, from });
	// The list is sent only while followed: one look, then let go.
	const listed = await things.list.watch(ctx);
	const nearest = listed.value.rows.findLast((row) => from === "here" || !row.hidden);
	await listed.stop();
	return nearest && idOf(SpeechKind, nearest);
}

/** The server's `/room`, as `person`, the room's owner. */
export function openRoom(
	speech: SpeechAddress,
	room: string,
	person: Pick<RoomPerson, "id" | "name">,
	ctx: Ctx,
): Promise<WebSocket> {
	return withToken(
		speech,
		ctx,
		async (token) =>
			// Node's WebSocket (undici) takes headers beside the protocols.
			new WebSocket(`${speech.url.replace(/^http/, "ws")}/room`, {
				headers: {
					Authorization: `Bearer ${token}`,
					"X-Room": room,
					"X-Participant-Id": person.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "person",
					"X-Participant-Name": encodeURIComponent(person.name.slice(0, 64)),
					"X-Participant-Role": "owner",
				},
			} as unknown as string[]),
	);
}
