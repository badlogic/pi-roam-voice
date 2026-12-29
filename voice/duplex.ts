const owners = new WeakMap<Session, () => void>();
type Session = Partial<EventTarget> & { type: string; readonly state?: string };

function audioSession(): Session | undefined {
	return (navigator as Navigator & { audioSession?: Session }).audioSession;
}

export function currentPolicy() {
	const session = audioSession(),
		owner = session && owners.get(session),
		type = session?.type;
	return () => session === audioSession() && (!session || (owners.get(session) === owner && session.type === type));
}

export function requestDuplex(target?: Session): (() => void) | undefined {
	let claimed: Session | undefined;
	const restore = () => {
		const session = claimed;
		if (!session) return;
		claimed = undefined;
		if (owners.get(session) !== restore) return;
		owners.delete(session);
		try {
			if (session.type === "play-and-record") session.type = "auto";
		} catch {}
	};
	try {
		const session = target ?? audioSession();
		if (session?.type !== "auto" || session.state === "interrupted") return undefined;
		claimed = session;
		owners.set(session, restore);
		session.type = "play-and-record";
		if (session.type === "play-and-record") return restore;
		restore();
	} catch {
		restore();
	}
	return undefined;
}

export function keepDuplex(release: () => void, track: MediaStreamTrack, end: () => void) {
	const lifetime = new AbortController();
	try {
		const session = audioSession();
		if (
			!session?.addEventListener ||
			owners.get(session) !== release ||
			session.type !== "play-and-record" ||
			"state" in session ||
			track.muted
		)
			return;
		const same = currentPolicy();
		const valid = () => {
			try {
				return same() && !("state" in session) && track.readyState === "live" && track.enabled;
			} catch {
				return false;
			}
		};
		if (!valid()) return;
		const { signal } = lifetime;
		session.addEventListener(
			"statechange",
			() => {
				if (!valid()) end();
			},
			{ signal },
		);
		const held = { lifetime, valid, expectMute: true };
		track.addEventListener(
			"unmute",
			() => {
				held.expectMute = false;
				if (!valid()) end();
			},
			{ signal },
		);
		return held;
	} catch {
		lifetime.abort();
	}
}
