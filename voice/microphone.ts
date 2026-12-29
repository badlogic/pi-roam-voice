import { currentPolicy } from "./duplex.ts";

const action = "togglemicrophone" as MediaSessionAction;
type Observer = (muted: boolean) => void;
let observers = new Set<Observer>();
let registered: MediaSession | undefined;
let generation = 0;

export function observeMicrophone(change: Observer): (() => void) | undefined {
	const listeners = observers;
	try {
		const session = navigator.mediaSession;
		if (!listeners.size) {
			if (typeof session?.setMicrophoneActive !== "function") return;
			session.setActionHandler(action, (event) => {
				if (listeners !== observers) return;
				if (
					!event ||
					typeof event !== "object" ||
					!("isActivating" in event) ||
					typeof event.isActivating !== "boolean"
				) {
					generation++;
					return;
				}
				for (const listener of listeners) listener(!event.isActivating);
			});
		}
		registered = session;
		generation++;
		listeners.add(change);
		return () => {
			if (!listeners.delete(change)) return;
			generation++;
			if (listeners.size) return;
			observers = new Set();
			registered = undefined;
			try {
				session.setActionHandler(action, null);
			} catch {}
		};
	} catch {}
}

function audioSession() {
	return (navigator as Navigator & { audioSession?: EventTarget & { state?: string; type?: string } }).audioSession;
}
export function available(track: MediaStreamTrack | undefined) {
	try {
		return track?.readyState === "live" && track.enabled && !track.muted && audioSession()?.state !== "interrupted";
	} catch {
		return false;
	}
}

export class HeadsetActivation {
	#pending?: AbortController;
	cancel = () => {
		this.#pending?.abort();
		this.#pending = undefined;
	};
	pair(track: MediaStreamTrack, commit: (valid: () => boolean) => void) {
		this.cancel();
		if (observers.size !== 1 || !track.enabled || track.readyState !== "live") return;
		try {
			const session = audioSession(),
				epoch = generation;
			const pending = new AbortController();
			this.#pending = pending;
			const options = { signal: pending.signal };
			track.addEventListener("mute", this.cancel, options);
			track.addEventListener("ended", this.cancel, options);
			const policy = currentPolicy();
			const valid = () =>
				this.#pending === pending &&
				epoch === generation &&
				navigator.mediaSession === registered &&
				policy() &&
				(!session || !("state" in session) || session.state === "active");
			session?.addEventListener?.(
				"statechange",
				() => {
					if (!valid()) this.cancel();
				},
				options,
			);
			const ready = () => {
				if (this.#pending !== pending) return;
				if (!valid() || !available(track)) return this.cancel();
				commit(valid);
			};
			if (!valid()) return this.cancel();
			if (!track.muted) return ready();
			track.addEventListener("unmute", ready, { ...options, once: true });
		} catch {
			this.cancel();
		}
	}
}
