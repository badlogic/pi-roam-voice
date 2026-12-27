// Voice mode's store on the server (`VoiceStore`): one row per speech service (its address and its token's handle in
// Secrets, `""` while none is set), and one saying whether it runs on this machine instead, keyed by the thing's id. There is one (the seeded one in Global); the voice room,
// the samples and the voices read the first row. Server code of this plugin only: it checks no caller (the things
// layer admits them).

import {
	bool,
	eq,
	type FacetHost,
	method,
	nul,
	num,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { voicePlugin } from "./plugin.ts";

/** A speech service as stored: `token` is its secret's handle in Secrets, `""` while none is set. */
const StoredSpeech = obj({ speech: str(), url: str(), token: str() });

/** A speech service as stored (see `StoredSpeech`). */
export type SpeechRow = { readonly speech: string; readonly url: string; readonly token: string };

/** Whether a speech service is the plugin's own server on this machine. */
const StoredOwn = obj({ speech: str(), on: bool() });

/**
 * What was chosen and accepted for a speech service: whether it runs on this machine (`here`), and the voices' licence
 * accepted (`LICENCE`; empty: none yet), who did (a person) and when (ms).
 */
const StoredSetup = obj({ speech: str(), here: bool(), licence: str(), by: str(), at: num() });

/** The voices' licence, by the commit of the files it came with: other files' licence would be asked for anew. */
export const LICENCE = "supertonic-3@3cadd1ee6394adea1bd021217a0e650ede09a323";

export const VoiceStore = voicePlugin.local("store", {
	version: 3,
	params: {},
	members: {
		speeches: queries(StoredSpeech, { one: obj({ speech: str() }), all: obj({}) }),
		/** Sets what is given of a service's row (null: kept), making it when it isn't there. */
		setSpeech: method(obj({ speech: str(), url: union([str(), nul()]), token: union([str(), nul()]) })),
		own: queries(StoredOwn, { one: obj({ speech: str() }), all: obj({}) }),
		setups: queries(StoredSetup, { all: obj({}) }),
		/** Chooses where it runs. Here, it starts only once `LICENCE` was accepted (`accept`), now or before. */
		choose: method(obj({ speech: str(), here: bool() })),
		/** Keeps that `by` accepted `LICENCE` for a speech service (the first stays), and has it run here. */
		accept: method(obj({ speech: str(), by: str() })),
		/** Takes an acceptance back: it runs here no more until somebody accepts again; the place chosen stays. */
		forget: method(obj({ speech: str() })),
		clearSpeech: method(obj({ speech: str() })),
	},
});

/** One row per speech service. */
const Speeches = voicePlugin.table("speeches", {
	version: 1,
	columns: { speech: str(), url: str(), token: str() },
	key: ["speech"],
});

/** One row per speech service that was ever asked to run on this machine; none: it doesn't. */
const Owns = voicePlugin.table("own", {
	version: 1,
	columns: { speech: str(), on: bool() },
	key: ["speech"],
});

/** One row per speech service whose place was chosen, or whose voices' licence was accepted, since this was asked. */
const Setups = voicePlugin.table("setups", {
	version: 1,
	columns: { speech: str(), here: bool(), licence: str(), by: str(), at: num() },
	key: ["speech"],
});

/** Serves `VoiceStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(VoiceStore, (_params, self) => {
		const speeches = self.table(Speeches);
		const owns = self.table(Owns);
		const setups = self.table(Setups);
		return {
			speeches: self.queries(
				speeches,
				{ map: ({ speech, url, token }) => ({ speech, url, token }), reads: ["speech", "url", "token"] },
				{
					// The key.
					one: ({ speech }: { speech: string }) => query(Speeches).where((row) => eq(row.speech, speech)),
					all: (_args: Record<string, never>) => query(Speeches),
				},
			),
			own: self.queries(
				owns,
				{ map: ({ speech, on }) => ({ speech, on }), reads: ["speech", "on"] },
				{
					one: ({ speech }: { speech: string }) => query(Owns).where((row) => eq(row.speech, speech)),
					all: (_args: Record<string, never>) => query(Owns),
				},
			),
			setups: self.queries(
				setups,
				{
					map: ({ speech, here, licence, by, at }) => ({ speech, here, licence, by, at }),
					reads: ["speech", "here", "licence", "by", "at"],
				},
				{ all: (_args: Record<string, never>) => query(Setups) },
			),
			choose: ({ speech, here }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(setups, { speech });
					// It ran here before a licence was asked for: that stays so.
					const running = (await tx.get(owns, { speech }))?.on ?? false;
					if (row === undefined) tx.put(setups, { speech, here, licence: "", by: "", at: 0 });
					else tx.update(setups, { speech }, { here });
					tx.put(owns, { speech, on: here && (running || row?.licence === LICENCE) });
					return null;
				}, ctx),
			accept: ({ speech, by }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(setups, { speech });
					if (row?.licence === LICENCE) tx.update(setups, { speech }, { here: true });
					else tx.put(setups, { speech, here: true, licence: LICENCE, by, at: Date.now() });
					tx.put(owns, { speech, on: true });
					return null;
				}, ctx),
			forget: ({ speech }, ctx) =>
				self.tx(async (tx) => {
					const here = (await tx.get(setups, { speech }))?.here ?? (await tx.get(owns, { speech }))?.on ?? true;
					tx.put(setups, { speech, here, licence: "", by: "", at: 0 });
					tx.put(owns, { speech, on: false });
					return null;
				}, ctx),
			setSpeech: ({ speech, url, token }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(speeches, { speech });
					if (row === undefined) tx.put(speeches, { speech, url: url ?? "", token: token ?? "" });
					else tx.update(speeches, { speech }, { url: url ?? row.url, token: token ?? row.token });
					return null;
				}, ctx),
			clearSpeech: ({ speech }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(speeches, { speech });
					tx.delete(owns, { speech });
					tx.delete(setups, { speech });
					return null;
				}, ctx),
		};
	});
}
