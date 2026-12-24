// A page without sound: voice mode's engine starts on it, and its room is a stand-in that hears what a test says.

import type { VoiceChat } from "../voice/engine.ts";

const node = { connect() {}, disconnect() {}, gain: { value: 0 } };

class SilentAudio {
	state = "running";
	createGain = () => node;
	createScriptProcessor = () => node;
	createMediaStreamSource = () => node;
	resume = async () => {};
	close = async () => {};
}

/** The speech service's room, as the page's socket. */
export class Room {
	static OPEN = 1;
	/** The one opened last. */
	static last: Room;
	readyState = Room.OPEN;
	onopen: (() => void) | undefined;
	onmessage: ((event: { data: string }) => void) | undefined;
	/** What the page told it. */
	readonly told: { readonly type: string; readonly id?: string; readonly text?: string }[] = [];
	constructor() {
		Room.last = this;
		queueMicrotask(() => this.onopen?.());
	}
	send(command: string): void {
		this.told.push(JSON.parse(command));
	}
	close(): void {}
	says(event: { readonly type: string; readonly [key: string]: unknown }): void {
		this.onmessage?.({ data: JSON.stringify(event) });
	}
	/** Somebody says `text`. */
	hears(text: string): void {
		this.says({ type: "speech_start" });
		this.says({ type: "speech_end" });
		this.says({ type: "final", text, ms: 1 });
	}
}

/** Gives the page the silent audio, a microphone and the room. */
export function silentPage(): void {
	Object.assign(globalThis, { AudioContext: SilentAudio, WebSocket: Room });
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: Object.assign(new EventTarget(), {
			getUserMedia: async () => ({ getTracks: () => [], getAudioTracks: () => [] }),
		}),
	});
}

/** A conversation whose agent works and answers when told to, and what it was sent and how often it was stopped. */
export function conversation() {
	const view = { entries: [] as unknown[], docs: {} as Record<string, unknown> };
	let changed: (call: { kind: "value"; value: unknown }) => unknown = () => {};
	const watched = {
		value: view,
		start: async (on: typeof changed) => {
			changed = on;
		},
	};
	const sent: string[] = [];
	let stops = 0;
	const chat = {
		view: { value: view, watch: async () => watched },
		chatMode: false,
		agentName: "Pi",
		run: async (call: (ctx: unknown) => unknown) => ({ kind: "done", value: await call({}) }),
		send: async (text: string) => sent.push(text),
		stop: async () => {
			stops += 1;
			return { restored: [] };
		},
	} as unknown as VoiceChat;
	return {
		chat,
		sent,
		stops: () => stops,
		works(on: boolean): void {
			view.docs["pi.live"] = on ? { run: {} } : {};
			changed({ kind: "value", value: view });
		},
		answers(text: string): void {
			const id = view.entries.length + 1;
			view.entries.push({ id, model: [{ role: "assistant", timestamp: id, content: [{ type: "text", text }] }] });
			changed({ kind: "value", value: view });
		},
	};
}

/** Lets what waits for no clock run. */
export const turn = () => new Promise((resolve) => setTimeout(resolve));
