// Voice mode on the page (page stand-ins): the composer's microphone shows only in a session's conversation, while the
// speech service is set up and the reader may send to the agent; a tap without a microphone (jsdom has none) says why
// on the button and in the line under the composer. The Voice section of the person's settings lists the service's
// voices, and a voice picked is saved as the person's preference, as is what becomes of what they say (sent, or written
// into the message box) and of the answers: the agent is asked for spoken ones only while they are read aloud.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	type JsonValue,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { AnswersPreference, UtterancePreference, VoiceMode, VoiceService, type Voices } from "../contract.ts";
import { voicesOf } from "../speech.ts";
import { VoiceButton, VoiceStatus } from "../voice-button.tsx";
import { VoiceSection } from "../voice-settings.tsx";
import { FAKE_VOICES } from "./fake-speech.ts";
import { Room, silentPage } from "./silent-page.ts";

const pi = ids.workspace("pi");
const session = ids.session("talk") as SessionId;
const conversation = "1" as ConversationKey;
const TREE = { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" };
const VOICES = voicesOf(FAKE_VOICES) as Voices;

let page: PageStandIns | undefined;
afterEach(async () => {
	await page?.close(context);
	page = undefined;
});

/** The speech service as the server would serve it: set up or not, its voices. */
function service(configured: boolean): StandIn {
	const on = standInValue(configured);
	const voices = standInValue<JsonValue>(configured ? (VOICES as unknown as JsonValue) : null);
	const failure = standInValue<JsonValue>(null);
	return {
		serve: (host, calls) =>
			host.serve(
				VoiceService,
				(params, _principal, _admitted, self) => ({
					configured: on.watch(self),
					voices: voices.watch(self) as never,
					failure: failure.watch(self) as never,
					refresh: (ctx) =>
						calls.answer({ contract: VoiceService.name, params, method: "refresh", args: null }, ctx),
					roomUrl: (args, ctx) =>
						calls.answer({ contract: VoiceService.name, params, method: "roomUrl", args }, ctx),
				}),
				{ admit: () => constant(allow({})) },
			),
	};
}

/** The session's conversation and voice mode switch on its worker, for a reader with `ticks`. */
function worker(ticks: readonly ("read" | "send" | "stop")[], view = standInValue<JsonValue>(null)): StandIn {
	return {
		session,
		serve: (host, calls) => {
			const returned = standInValue<JsonValue>([]);
			host.serve(
				AgentConversation,
				(params, _principal, _admitted, self) => {
					const answer = (method: string) => (args: unknown, ctx: typeof context) =>
						calls.answer({ contract: AgentConversation.name, params, method, args }, ctx);
					return {
						view: () => view.watch(self),
						returned: () => returned.watch(self) as never,
						entries: answer("entries"),
						image: answer("image"),
						submit: answer("submit"),
						withdraw: answer("withdraw"),
						take: answer("take"),
						abort: answer("abort"),
						compact: answer("compact"),
						cancelCompaction: answer("cancelCompaction"),
					} as never;
				},
				{ admit: () => constant(allow({ granted: [...ticks] })) },
			);
			const on = standInValue(false);
			host.serve(
				VoiceMode,
				(params, _principal, _admitted, self) => ({
					on: () => on.watch(self),
					set: (args, ctx) => calls.answer({ contract: VoiceMode.name, params, method: "set", args }, ctx),
				}),
				{
					admit: () =>
						constant(
							allow({ granted: ticks.includes("send") ? (["read", "send"] as const) : (["read"] as const) }),
						),
				},
			);
		},
	};
}

/** The composer's two parts, where a session's composer draws them. */
type ComposerProps = { readonly of?: ConversationKey; readonly insert?: (value: unknown) => void };
function Composer({ of = conversation, insert = () => {} }: ComposerProps) {
	const where = { workspace: session, session, conversation: of };
	const props = { where, insert, focus: () => {} };
	return (
		<div>
			<VoiceButton {...props} />
			<VoiceStatus {...props} />
		</div>
	);
}

async function open(serve: readonly StandIn[]): Promise<PageStandIns> {
	page = await pageStandIns(
		{
			tree: TREE,
			serve,
			builtIns: ["things", "preferences"],
			answers: ({ method }) => (method === "roomUrl" ? { url: "/room" } : null),
		},
		context,
	);
	return page;
}

it("shows the microphone for a reader who may send, while the speech service is set up; a tap says why it can't listen", async () => {
	const p = await open([service(true), worker(["read", "send", "stop"])]);
	p.render(<Composer />);
	const button = await p.screen.findByRole("button", { name: "Turn voice mode on" });
	await p.user.click(button);
	// jsdom has no microphone: the reason is on the button and under the composer.
	await waitFor(() =>
		assert.match(document.querySelector("[data-voice-line]")?.textContent ?? "", /needs the page over https/),
	);
	await p.screen.findByRole("button", { name: /Voice error: The microphone needs the page over https/ });
	assert.deepEqual(
		p.errors.filter((error) => !/\[voice\]/.test(String(error))),
		[],
	);
});

it("shows nothing for a reader who may only read the conversation", async () => {
	const p = await open([service(true), worker(["read"])]);
	p.render(<Composer />);
	// The service answered (the section reads it), and the button stays away.
	p.render(<VoiceSection />);
	await p.screen.findByText("Voice");
	assert.equal(document.querySelector("[data-voice-button]"), null);
});

it("shows nothing while the speech service has no address or token", async () => {
	const p = await open([service(false), worker(["read", "send", "stop"])]);
	p.render(<VoiceSection />);
	await p.screen.findByText(/needs the speech service's address and token/);
	p.render(<Composer />);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(document.querySelector("[data-voice-button]"), null);
});

it("lists the service's voices in the Voice section and saves the one picked as the person's", async () => {
	const p = await open([service(true)]);
	p.render(<VoiceSection />);
	// No choice yet: the service's default.
	await waitFor(() =>
		assert.equal(document.querySelector("[data-voice-voice]")?.getAttribute("data-voice-voice"), "supertonic-F1"),
	);
	await p.user.click(await p.screen.findByText("Supertonic · F1"));
	await p.user.click(await p.screen.findByText("M1"));
	await waitFor(() => {
		const saved = p.log.calls.find((call) => call.method === "set" && String(call.contract).includes("preferences"));
		assert.deepEqual((saved?.args as { value?: unknown } | undefined)?.value, {
			engine: "supertonic",
			voice: "supertonic-M1",
			speed: 1.05,
			language: "en",
		});
	});
});

it("sends what the person says until they choose to have it written, and saves that as the person's", async () => {
	const p = await open([service(true)]);
	p.render(<VoiceSection />);
	await p.user.click(await p.screen.findByText("Sent"));
	await p.user.click(await p.screen.findByText("Written"));
	await waitFor(() => {
		const saved = p.log.calls.find((call) => call.method === "set" && String(call.contract).includes("preferences"));
		assert.equal((saved?.args as { value?: unknown } | undefined)?.value, "write");
	});
});

it("sends what the person says, or writes it into the message box, as they chose", async () => {
	const p = await open([service(true), worker(["read", "send", "stop"])]);
	silentPage();
	const written: unknown[] = [];
	const sent = () =>
		p.log.calls.filter(({ method }) => method === "submit").map(({ args }) => (args as { parts: unknown }).parts);
	// A conversation of its own: the page remembers the one whose voice mode was on before.
	p.render(
		<>
			<Composer insert={(value) => written.push(value)} of={"2" as ConversationKey} />
			<VoiceSection />
		</>,
	);
	await p.user.click(await p.screen.findByRole("button", { name: "Turn voice mode on" }));
	await p.screen.findByRole("button", { name: /^Listening/ });
	Room.last.hears("The first one.");
	await waitFor(() => assert.deepEqual([sent(), written], [[["The first one."]], []]));

	p.behavior.setPreference(UtterancePreference, "write");
	await waitFor(() => assert.notEqual(document.querySelector("[data-voice-utterance=write]"), null));
	Room.last.hears("The second one.");
	assert.deepEqual([sent(), written], [[["The first one."]], ["The second one."]]);
});

it("reads answers aloud until the person chooses to have them only shown, and saves that as the person's", async () => {
	const p = await open([service(true)]);
	p.render(<VoiceSection />);
	await p.user.click(await p.screen.findByText("Aloud"));
	await p.user.click(await p.screen.findByText("Silent"));
	await waitFor(() => {
		const saved = p.log.calls.find((call) => call.method === "set" && String(call.contract).includes("preferences"));
		assert.equal((saved?.args as { value?: unknown } | undefined)?.value, "show");
	});
});

it("reads answers aloud and asks the agent for spoken ones, and neither while they are only shown", async () => {
	const answers = (...texts: string[]) => ({
		entries: texts.map((text, id) => ({
			id,
			model: [{ role: "assistant", timestamp: id, content: [{ type: "text", text }] }],
		})),
		docs: {},
	});
	const view = standInValue<JsonValue>(answers());
	const p = await open([service(true), worker(["read", "send", "stop"], view)]);
	silentPage();
	const asked = () =>
		p.log.calls
			.filter((call) => call.contract === VoiceMode.name)
			.map((call) => (call.args as { readonly on: boolean }).on);
	const told = () => Room.last.told.filter(({ type }) => type === "speak" || type === "cancel");
	// A conversation of its own: the page remembers the one whose voice mode was on before.
	p.render(<Composer of={"3" as ConversationKey} />);
	await p.user.click(await p.screen.findByRole("button", { name: "Turn voice mode on" }));
	await waitFor(() => assert.deepEqual(asked(), [true]));
	await p.screen.findByRole("button", { name: /^Listening/ });
	view.set(answers("One."));
	await waitFor(() =>
		assert.deepEqual(
			told().map(({ text }) => text),
			["One."],
		),
	);

	p.behavior.setPreference(AnswersPreference, "show");
	await waitFor(() => assert.deepEqual(asked(), [true, false]));
	await waitFor(() => assert.equal(told().at(-1)?.type, "cancel"));
	view.set(answers("One.", "Two."));

	p.behavior.setPreference(AnswersPreference, "read");
	await waitFor(() => assert.deepEqual(asked(), [true, false, true]));
	view.set(answers("One.", "Two.", "Three."));
	await waitFor(() =>
		assert.deepEqual(
			told().map(({ text }) => text),
			["One.", undefined, "Three."],
		),
	);
});
