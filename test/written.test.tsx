// "What you say", sent or written: where the engine puts a finished utterance, on a page without sound.

import assert from "node:assert/strict";
import { it } from "node:test";
import { VoiceEngine } from "../voice/engine.ts";
import { conversation, Room, silentPage, turn } from "./silent-page.ts";

silentPage();

/** Voice mode with `write` as the person has it now, in a conversation that may be away. */
async function listening(write: () => ((text: string) => void) | undefined, away: () => boolean = () => false) {
	const talk = conversation();
	const engine = new VoiceEngine(
		{ address: async () => "/room" },
		() => (away() ? undefined : talk.chat),
		() => ({ engine: "", voice: "", speed: 1 }),
		() => {},
		() => true,
		undefined,
		write,
	);
	await engine.start();
	await turn();
	return { ...talk, engine, room: Room.last };
}

it("writes an utterance and never sends it, also while the conversation is away", async () => {
	const written: string[] = [];
	let write: ((text: string) => void) | undefined = (text) => written.push(text);
	let away = true;
	const { engine, room, sent } = await listening(
		() => write,
		() => away,
	);
	room.hears("Add milk to my list.");
	assert.deepEqual(written, ["Add milk to my list."]);

	write = undefined;
	room.hears("Send this one.");
	await turn();
	away = false;
	engine.rebind();
	await turn();
	assert.deepEqual([written, sent], [["Add milk to my list."], ["Send this one."]]);
	engine.stop();
});

it("leaves the agent's run alone while it writes, and stops it for a stop, also one that ends just then", async () => {
	const written: string[] = [];
	const { engine, room, works, stops } = await listening(() => (text) => written.push(text));
	works(true);
	room.says({ type: "speech_start" });
	room.says({ type: "interim", text: "Add milk", ms: 1 });
	room.says({ type: "final", text: "Add milk to my list.", ms: 1 });
	assert.deepEqual([written, stops()], [["Add milk to my list."], 0]);

	room.hears("Stop.");
	assert.deepEqual([written.length, stops()], [1, 1]);

	room.says({ type: "speech_start" });
	room.says({ type: "interim", text: "Stop.", ms: 1 });
	works(false);
	room.says({ type: "final", text: "Stop.", ms: 1 });
	assert.deepEqual([written.length, stops()], [1, 2]);
	engine.stop();
});

it("writes what repeats the agent's last words while it works, as it would be sent", async () => {
	const written: string[] = [];
	const { engine, room, works, answers } = await listening(() => (text) => written.push(text));
	works(true);
	answers("I will add the tests for the login page.");
	room.says({ type: "speech_start" });
	room.says({ type: "tts_done", id: room.told.find(({ type }) => type === "speak")?.id });
	room.says({ type: "interim", text: "Add the", ms: 1 });
	room.says({ type: "final", text: "Add the tests for the login page too.", ms: 1 });
	assert.deepEqual(written, ["Add the tests for the login page too."]);
	engine.stop();
});
