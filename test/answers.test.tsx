// "Answers", read aloud or only shown: which answers the engine has said, on a page without sound.

import assert from "node:assert/strict";
import { it } from "node:test";
import { VoiceEngine } from "../voice/engine.ts";
import { conversation, Room, silentPage, turn } from "./silent-page.ts";

silentPage();

async function listening(read: () => boolean) {
	const talk = conversation();
	const engine = new VoiceEngine(
		{ address: async () => "/room" },
		() => talk.chat,
		() => ({ engine: "", voice: "", speed: 1 }),
		() => {},
		read,
	);
	await engine.start();
	await turn();
	return { ...talk, engine, room: Room.last };
}

it("says no answer while they are only shown, ends one being said, and later says only new ones", async () => {
	let read = true;
	const { engine, room, answers } = await listening(() => read);
	const said = () => room.told.filter(({ type }) => type === "speak").map(({ text }) => text);
	answers("The first one.");
	assert.deepEqual(said(), ["The first one."]);

	read = false;
	engine.readingChanged();
	assert.equal(engine.reading, false);
	assert.equal(room.told.at(-1)?.type, "cancel");
	answers("The second one.");

	read = true;
	engine.readingChanged();
	assert.equal(
		room.told.at(-1)?.type,
		"config",
		"the room gets the voice, which it isn't given while answers are shown",
	);
	answers("The third one.");
	assert.deepEqual(said(), ["The first one.", "The third one."]);
	engine.stop();
});

it("takes no words for the agent's own, heard back, while answers are only shown", async () => {
	const { engine, room, answers, sent } = await listening(() => false);
	answers("You could add tests for the login page.");
	room.hears("Yes please.");
	await turn();
	room.hears("Add tests for the login page.");
	await turn();
	assert.deepEqual(sent, ["Yes please.", "Add tests for the login page."]);
	engine.stop();
});
