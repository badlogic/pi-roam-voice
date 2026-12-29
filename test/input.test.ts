import assert from "node:assert/strict";
import { it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { VoiceEngine } from "../voice/engine.ts";

it("streams the replacement microphone after switching to headphones", async (t) => {
	function install(target: object, key: string, value: unknown) {
		const original = Object.getOwnPropertyDescriptor(target, key);
		Object.defineProperty(target, key, { configurable: true, value });
		t.after(() => {
			if (original) Object.defineProperty(target, key, original);
			else Reflect.deleteProperty(target, key);
		});
	}
	const tracks: Array<{ readyState: string; muted: boolean }> = [];
	const devices = Object.assign(new EventTarget(), {
		enumerateDevices: async () => [{ kind: "audiooutput", deviceId: "default", label: "Headphones" }],
		getUserMedia: async () => {
			const track = Object.assign(new EventTarget(), {
				readyState: "live",
				enabled: true,
				muted: false,
				applyConstraints: async () => {},
				getSettings: () => ({}),
				stop() {
					this.readyState = "ended";
				},
			});
			tracks.push(track);
			return { getAudioTracks: () => [track], getTracks: () => [track] };
		},
	});
	install(navigator, "mediaDevices", devices);
	const page = new EventTarget();
	install(globalThis, "document", page);
	install(globalThis, "addEventListener", page.addEventListener.bind(page));
	install(globalThis, "removeEventListener", page.removeEventListener.bind(page));
	install(globalThis, "location", { origin: "https://example.invalid" });
	const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } });
	const input = { ...node(), onaudioprocess: (_event: unknown) => {} };
	let first = true;
	install(
		globalThis,
		"AudioContext",
		class {
			state = "running";
			sampleRate = 48000;
			createMediaStreamSource = node;
			createGain = node;
			createScriptProcessor() {
				if (!first) return node();
				first = false;
				return input;
			}
			async resume() {}
			async close() {}
		},
	);
	let frames = 0;
	install(
		globalThis,
		"WebSocket",
		class {
			static OPEN = 1;
			readyState = 1;
			send(data: unknown) {
				if (data instanceof Int16Array) frames++;
			}
			close() {}
		},
	);
	const engine = new VoiceEngine(
		{ address: async () => "/room" },
		() => undefined,
		() => ({ voice: "", speed: 1 }),
		() => {},
		() => false,
	);
	try {
		await engine.start();
		await setImmediate();
		assert.deepEqual(
			tracks.map((t) => t.readyState),
			["ended", "live"],
		);
		const process = () =>
			input.onaudioprocess({ inputBuffer: { sampleRate: 48000, getChannelData: () => new Float32Array(1024) } });
		process();
		assert.equal(frames, 1);
		tracks[1]!.muted = true;
		process();
		assert.equal(frames, 1);
	} finally {
		engine.stop();
	}
});
