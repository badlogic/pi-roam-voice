// The conversations whose voice mode is on in this tab, and how each was left: in the tab's own storage, so that voice mode
// goes on by itself after the plugin was replaced under the page and after the page was loaded again. Only turning it off
// forgets it; so does closing the tab.

import type { Left } from "./voice/engine.ts";

/** What the voice is used for: a conversation read aloud. */
export type VoiceUse = "talk";

/** One conversation's: how it is used, and how its engine was left. */
export type Kept = { readonly use: VoiceUse; readonly left?: Left | undefined };

const STORAGE = "badlogic.voice.on";

export class KeptVoices {
	#all: Map<string, Kept> | undefined;

	#read(): Map<string, Kept> {
		if (this.#all !== undefined) return this.#all;
		let stored: unknown;
		try {
			stored = JSON.parse(sessionStorage.getItem(STORAGE) ?? "[]");
		} catch {
			// No storage, or another shape: nothing was on.
		}
		this.#all = new Map(Array.isArray(stored) ? (stored as [string, Kept][]) : []);
		return this.#all;
	}

	#write(): void {
		try {
			sessionStorage.setItem(STORAGE, JSON.stringify([...this.#read()]));
		} catch {
			// Remembered in this page only.
		}
	}

	has(key: string): boolean {
		return this.#read().has(key);
	}

	get(key: string): Kept | undefined {
		return this.#read().get(key);
	}

	add(key: string, kept: Kept = { use: "talk" }): void {
		this.#read().set(key, kept);
		this.#write();
	}

	/** Notes how the engine of `key` was left, while it is on. */
	leave(key: string, left: Left): void {
		const kept = this.get(key);
		if (kept !== undefined) this.add(key, { ...kept, left });
	}

	delete(key: string): void {
		if (this.#read().delete(key)) this.#write();
	}

	clear(): void {
		this.#read().clear();
		this.#write();
	}
}
