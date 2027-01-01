// The case's Speech service on another machine: a stand-in of pi-speech (`fake-speech.ts`) in the test's process, its address
// and its token set as an admin of the Pi does.

import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { caseServer, owner, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { SpeechKind } from "../contract.ts";
import { type FakeSpeech, fakeSpeech } from "./fake-speech.ts";

const TOKEN = "fake-token-123";

let fake: FakeSpeech | undefined;

export async function openSpeech(): Promise<void> {
	fake = await fakeSpeech(TOKEN);
	const server = caseServer();
	const { pi } = await thingsStore(server.host, context);
	const { person, name } = await owner(server, context);
	const { url } = fake;
	const drop = await server.host.root(
		async (ctx) => {
			const thing = (await ctx.get(OneThing, { kind: SpeechKind.name })).thing.value;
			const speech = await ctx.get(SpeechKind.contract, { workspace: pi, thing: thing as never });
			await speech.setUrl!({ url }, ctx);
			await speech.setOwn!({ own: false }, ctx);
			return speech.tokenDrop!({}, ctx);
		},
		context,
		{ principal: { kind: "person", person, name } },
	);
	const stored = await fetch(`http://127.0.0.1:${server.port}${drop.path}`, { method: "POST", body: TOKEN });
	assert.equal(stored.status, 200);
}

export async function closeSpeech(): Promise<void> {
	await fake?.close();
	fake = undefined;
}
