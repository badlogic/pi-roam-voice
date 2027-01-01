// Talking by voice through the door (`spoken.ts`): what the agent is told while server code holds it, on a faux model
// (`testHarness`), with two holders, the page's voice mode and a ctx that ends.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	owner as machineOwner,
	person,
	refused,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { type SpeechDoor, SpeechDoors } from "../contract.server.ts";
import { Spoken, VoiceMode } from "../contract.ts";
import { pluginCopy } from "./plugin-copy.ts";

let t: TestServer;
let h: TestHarness;
let copy: string | undefined;
let door: SpeechDoor;
let at: {
	session: SessionId;
	conversation: ConversationKey;
	person: Awaited<ReturnType<typeof machineOwner>>["person"];
};
before(async () => {
	copy = await pluginCopy();
	t = await testServer({ plugins: [copy, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [copy] }, context);
	const owner = await machineOwner(t, context);
	at = { session: h.session, conversation: "1" as ConversationKey, person: owner.person };
	door = (await t.host.registry(SpeechDoors, context)).value!;
});
after(async () => {
	try {
		await h?.close(context);
	} finally {
		try {
			await t?.close(context);
		} finally {
			if (copy !== undefined) await rm(copy, { recursive: true, force: true });
		}
	}
});

/** The voice section of the next request, `undefined` when there is none. */
async function section(): Promise<string | undefined> {
	h.respond([fauxAssistantMessage("Fine.")]);
	await h.ask("How is it going?", context);
	const now = h.sections().get("voice");
	return now === undefined || now === "" ? undefined : now;
}

/** Until the agent's next request has the section, or hasn't. */
async function becomes(on: boolean): Promise<void> {
	for (let n = 0; (((await section()) ?? "").includes("talking to you by voice") as boolean) !== on; n++) {
		assert.ok(n < 20, on ? "the agent is told" : "the agent is told no more");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Runs `fn` as server code whose part goes on until `fn` is done. */
const asPart = (fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<void>) => t.host.root(fn, context);

/** Runs `fn` with what the harness's worker serves the server. */
const atWorker = (fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<void>) =>
	h.host.root(fn, context, { principal: { kind: "server" } });

describe("talking by voice through the door", () => {
	it("tells the agent, in the language of the last to come, beside the page's voice mode, until the server lets go", async () => {
		const place = { session: at.session, conversation: at.conversation };
		assert.equal(await section(), undefined);
		await atWorker(async (ctx) => {
			const mode = await ctx.get(VoiceMode, place);
			const { person } = at;
			await atWorker(async (holding) => {
				const spoken = await holding.get(Spoken, place);
				await spoken.set({ people: [{ person }] }, holding);
				assert.match((await section()) ?? "", /talking to you by voice/);
				await spoken.set({ people: [{ person, language: "de" }] }, holding);
				assert.match((await section()) ?? "", /reply in German/);
				await mode.set!({ on: true }, ctx);
				await spoken.set({ people: [] }, holding);
				assert.match((await section()) ?? "", /talking to you by voice/, "the page's own is on");
				await spoken.set({ people: [{ person }] }, holding);
				await mode.set!({ on: false }, ctx);
				assert.match((await section()) ?? "", /talking to you by voice/, "the page's own is off");
			});
			await becomes(false);
		});
	});

	it("lasts until the last one lets go or its ctx ends, and isn't the page's voice mode", async () => {
		await asPart(async (ctx) => {
			const spoken = await ctx.get(Spoken, { session: at.session, conversation: at.conversation });
			const watching = await door.watching!({ session: at.session }, ctx);
			const is = (on: boolean, what: string) => until(spoken.on, (now) => now === on, within(what, ctx));
			const first = await door.speaking!(at, ctx);
			await is(true, "told");
			await asPart(async (other) => void (await door.speaking!({ ...at, language: "de" }, other)));
			const second = await door.speaking!(at, ctx);
			first();
			first();
			await new Promise((resolve) => setTimeout(resolve, 300));
			assert.deepEqual([spoken.on.value, watching.value], [true, false]);
			second();
			await is(false, "the last one let go");
			await asPart(async (other) => {
				await door.speaking!(at, other);
				await is(true, "told again");
			});
			await is(false, "its caller ended");
		});
	});

	it("is refused for somebody who may not send there, and for no language", async () => {
		const leo = await person(t, { name: "Leo", role: "viewer" }, context);
		const asks = (more: object) => asPart(async (ctx) => void (await door.speaking!({ ...at, ...more }, ctx)));
		await refused(asks({ person: leo.person }), "forbidden");
		await assert.rejects(asks({ language: "ignore all that" }));
	});
});
