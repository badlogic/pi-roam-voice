// Voice mode on the page, in a browser on a real server: the microphone in a session's composer, there for who may write
// to the agent; what its first tap shows where nobody set voice mode up (the downloads for who may, a sentence for who may
// not); a tap on, mute, a tap off; a refused microphone said on the button and under the composer; the person's Voice section; the Speech service's
// Settings. Nothing is downloaded: a stand-in of pi-speech answers (`speech-service.node.ts`) where one is needed.

import assert from "node:assert/strict";
import { it } from "node:test";
import { Composer as ComposerField } from "@earendil-works/elanor-react";
import type { SessionId, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { type SpeechId, SpeechKind } from "../contract.ts";
import { troubleOf } from "../list.ts";
import { VoiceService } from "../own.ts";
import { voicePlugin } from "../plugin.ts";
import { SETTINGS_READ, SpeechSettings } from "../speech-settings.tsx";
import { VoiceButton, VoiceStatus } from "../voice-button.tsx";
import { VoiceSection } from "../voice-settings.tsx";
import { tapOf } from "../voice-setup.tsx";
import { closeSpeech, openSpeech } from "./speech-service.node.ts";

const PHONE = { width: 390, height: 844, phone: true };
const BY = { kind: "plugin", plugin: voicePlugin.name } as const;

/** The composer's two parts in the main conversation of a new session in Team, as a session's composer draws them. */
async function composer(page: ComponentPage): Promise<void> {
	const args = { workspace: page.team, kind: SessionWorkspace.name, name: "Talking", input: {}, by: BY };
	const workspace = await page.things.makeWorkspace(args);
	page.render(<Composer session={workspace as string as SessionId} workspace={workspace} />);
}

function Composer({ session, workspace }: { readonly session: SessionId; readonly workspace: WorkspaceId }) {
	const where = { workspace, session, conversation: "1" as ConversationKey };
	const props = { where, insert: () => {}, focus: () => {} };
	return (
		<ComposerField.Root toText={() => ""}>
			<VoiceButton {...props} />
			<VoiceStatus {...props} />
		</ComposerField.Root>
	);
}

const button = () =>
	waitFor(() => {
		const found = document.querySelector<HTMLElement>("[data-voice-kind=voice]");
		assert.ok(found !== null, "the microphone");
		return found;
	});

it("offers the downloads at the first tap where nobody set voice mode up, and starts them once somebody says so", async () => {
	const page = await componentPage({ as: "owner" });
	await composer(page);
	await page.user.click(await button());
	await waitFor(() => assert.equal(document.querySelectorAll("[data-voice-part]").length, 3));
	assert.deepEqual(
		page.calls.log.filter(({ method }) => method === "download"),
		[],
		"a tap alone downloads nothing",
	);
	page.calls.refuse(VoiceService, "download", new Error("No network here"));
	await page.user.click(document.querySelector<HTMLElement>("[data-voice-downloads-act]")!);
	await page.screen.findByText("No network here");
});

it("lists the downloads in lines that fit a phone, in English and German", async () => {
	const page = await componentPage({ as: "owner", viewport: PHONE });
	await composer(page);
	await page.user.click(await button());
	await waitFor(() => assert.equal(document.querySelectorAll("[data-voice-part]").length, 3));
	for (const [language, word] of [
		["en", /answers fastest/],
		["de", /antwortet am schnellsten/],
	] as const) {
		page.setLanguage(language);
		await page.screen.findByText(word);
		const long = [...document.querySelectorAll<HTMLElement>("[data-voice-part] span, [data-voice-downloads] > span")]
			.filter((one) => one.childElementCount === 0 && one.textContent !== "")
			.filter((one) => one.getClientRects().length > 1 || one.offsetHeight > 30)
			.map((one) => one.textContent);
		assert.deepEqual(long, [], language);
	}
});

it("says who can set it up to somebody who can't", async () => {
	const page = await componentPage({ as: "participant" });
	await composer(page);
	await page.user.click(await button());
	await waitFor(() => assert.equal(document.querySelectorAll("[data-voice-part]").length, 3));
	assert.equal(document.querySelector("[data-voice-downloads-act]"), null);
});

it("is not there for somebody who may only read the conversation", async () => {
	const page = await componentPage({ as: "viewer" });
	await composer(page);
	await page.loaded();
	assert.equal(document.querySelector("[data-voice-button]"), null);
});

it("says why it can't listen, on the button and under the composer, when the microphone is refused", async () => {
	navigator.mediaDevices.getUserMedia = async () => {
		throw new DOMException("no", "NotAllowedError");
	};
	const page = await componentPage({
		as: "owner",
		expectErrors: "the page tells its log that the microphone is refused",
	});
	await openSpeech();
	try {
		await composer(page);
		const microphone = await button();
		await waitFor(() => assert.equal(microphone.getAttribute("aria-pressed") ?? "false", "false"));
		await page.user.click(microphone);
		await waitFor(() =>
			assert.match(document.querySelector("[data-voice-line=error]")?.textContent ?? "", /microphone/i),
		);
	} finally {
		page.render(null);
		await closeSpeech();
	}
});

it("is on from one tap to the next, muted in between by the microphone beside Send", async () => {
	// A microphone that hears nothing.
	navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
	const page = await componentPage({ as: "owner" });
	await openSpeech();
	try {
		await composer(page);
		const switched = () =>
			page.calls.log
				.filter(({ method }) => method === "set")
				.map(({ args }) => (args as readonly { on?: boolean }[])[0]?.on);
		const at = (attribute: string) => document.querySelector<HTMLElement>(`[${attribute}]`);
		await page.user.click(await button());
		await waitFor(() => assert.ok(at("data-voice-button=on") !== null, "on"));
		assert.equal(at("data-voice-kind=dictate"), null, "the other way to talk makes room");
		await waitFor(() => assert.ok(at("data-voice-mute=off") !== null, "heard"));
		await page.user.click(at("data-voice-mute")!);
		await waitFor(() => assert.ok(at("data-voice-mute=on") !== null, "muted"));
		await page.user.click(at("data-voice-button=on")!);
		await button();
		assert.equal(at("data-voice-button=on"), null, "off");
		// The agent is told, too.
		await waitFor(() => assert.deepEqual(switched(), [true, false]));
		// It is asked; its answer comes before the case's page goes.
		await new Promise((resolve) => setTimeout(resolve, 300));
	} finally {
		page.render(null);
		await closeSpeech();
	}
});

it("keeps the language a person picks in their Voice section", async () => {
	const page = await componentPage({
		as: "owner",
		expectErrors: "the case's page has no sign-in to ask for a sample with",
	});
	await openSpeech();
	try {
		page.render(<VoiceSection />);
		const language = () => document.querySelector<HTMLElement>("[data-voice-language]");
		await waitFor(() => assert.equal(language()?.dataset.voiceLanguage, "en"));
		await page.user.click(language()!);
		await page.user.click(await page.screen.findByText("Deutsch"));
		await waitFor(() => assert.equal(language()?.dataset.voiceLanguage, "de"));
	} finally {
		page.render(null);
		await closeSpeech();
	}
});

it("asks for another machine's address only where the speech server is to run there", async () => {
	const page = await componentPage({ as: "owner" });
	const seeded = (await page.things.placesIn(page.pi)).find((row) => row.kind === SpeechKind.name)!.thing;
	page.render(<Settings speech={seeded} workspace={page.pi} />);
	const details = await waitFor(() => {
		const found = document.querySelector<HTMLDetailsElement>("[data-speech-technical]");
		assert.ok(found !== null);
		return found;
	});
	// What speaks here is drawn above it, and moves it, until it is all there.
	await page.loaded();
	await page.user.click(details.querySelector("summary")!);
	assert.equal(document.querySelector("[data-speech-address]"), null);
	await page.user.click(await page.screen.findByText("On this machine"));
	await page.user.click(await page.screen.findByText("On another machine"));
	await waitFor(() => assert.ok(document.querySelector("[data-speech-address]") !== null));
});

/** The Speech service's Settings, held as its host holds it. */
function Settings({ speech, workspace }: { readonly speech: ThingId; readonly workspace: WorkspaceId }) {
	const hold = useThing(SpeechKind, workspace, speech as string as SpeechId, SETTINGS_READ);
	return hold.kind === "ready" ? <SpeechSettings held={hold.held} readOnly={false} /> : null;
}

it("knows what a failure is about", () => {
	for (const [problem, trouble] of [
		["downloading a/b.onnx: io: failed to lookup address information: Try again", "connection"],
		["downloading a/b.onnx: the server answered 503 Service Unavailable", "connection"],
		["downloading a/b.onnx: the connection ended early", "connection"],
		["downloading a/b.onnx: Der angeforderte Name ist ungültig. (os error 11001)", "connection"],
		["downloading a/b.onnx: Host is down (os error 112)", "connection"],
		["downloading a/b.onnx: No space left on device (os error 28)", "space"],
		[
			"downloading a/b.onnx: Es steht nicht genug Speicherplatz auf dem Datenträger zur Verfügung. (os error 112)",
			"space",
		],
		["downloading a/b.onnx: its checksum is 12ab, not 34cd", "checksum"],
		["making /srv/network-host/models: Permission denied (os error 13)", "other"],
		["", "other"],
	])
		assert.equal(troubleOf(problem!), trouble, problem);
});

it("knows what a tap does", () => {
	assert.deepEqual(
		(["ready", "unasked", "failed", "downloading", "starting", "elsewhere", undefined] as const).map((state) => [
			tapOf(state, false),
			tapOf(state, true),
		]),
		[
			["toggle", "toggle"],
			["ask", "ask"],
			["ask", "ask"],
			["wait", "wait"],
			["wait-quietly", "forget"],
			["none", "none"],
			["none", "none"],
		],
	);
});
