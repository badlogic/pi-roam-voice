// Whether a pi-speech answers at an address, asked before anything else of it: voice mode works with this server only,
// on this machine or another one, and says plainly what else is there. `GET /health` answers it without the token.

import type { ServiceFailure } from "./contract.ts";

/** The server's name in `/health`, and the oldest API this plugin works with (`API` in speech/crates/server/src/api.rs). */
const NAME = "pi-speech";
const NEEDED_API = 1;

/** How long the server may take to answer. */
const ANSWER_MS = 10_000;

/** How long an address counts as checked: rooms and samples ask each time. */
const CHECKED_MS = 60_000;

const checked = new Map<string, number>();

/** Why a request failed, in the words that help: Node puts the reason (`ECONNREFUSED`) in the cause. */
export function reasonOf(error: unknown): string {
	const cause = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
	if (typeof cause === "string") return cause;
	return error instanceof Error ? error.message : String(error);
}

/** What is wrong with what answers at `url`, and its version; asked again each time. */
export async function askServer(url: string): Promise<{ failure: ServiceFailure | null; version: string | null }> {
	const fail = (kind: ServiceFailure["kind"], detail = "", version: string | null = null) => ({
		failure: { kind, detail },
		version,
	});
	checked.delete(url);
	let answer: { server?: unknown; version?: unknown; api?: unknown } | null;
	try {
		const reply = await fetch(`${url}/health`, { signal: AbortSignal.timeout(ANSWER_MS) });
		if (reply.status >= 500) return fail("unreachable", `HTTP ${reply.status}`);
		answer = (await reply.json().catch(() => null)) as typeof answer;
	} catch (error) {
		return fail("unreachable", reasonOf(error));
	}
	if (answer?.server !== NAME) return fail("other");
	const version = typeof answer.version === "string" ? answer.version : "?";
	if (typeof answer.api !== "number" || answer.api < NEEDED_API) return fail("old", version, version);
	checked.set(url, Date.now());
	return { failure: null, version };
}

/** Whether `url` may be used: a pi-speech as new as needed answered there lately, or answers now. */
export async function isOurs(url: string): Promise<boolean> {
	const at = checked.get(url);
	return (at !== undefined && Date.now() - at < CHECKED_MS) || (await askServer(url)).failure === null;
}
