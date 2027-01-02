// The one list of what voice mode downloads, as people read it: each part's name, its licence, the line under it, and what is
// ticked at first. For the page (`downloads.tsx`, `models.tsx`) and for other plugins' (`setting-up.ts`).

import { QWEN_LICENCE, RECOGNIZER, VOICES_LICENCE } from "./licences.ts";
import { PARTS, type Part, type PartState, type PartStates, SPEAKERS } from "./own.ts";
import { presentIn } from "./parts.ts";

/** The names of the engines, as they are. */
export const NAMES: Readonly<Record<Part, string>> = { parakeet: "Parakeet", supertonic: "Supertonic", qwen: "Qwen" };

/** Where each part's licence is read. */
export const LICENCES: Readonly<Record<Part, string>> = {
	parakeet: RECOGNIZER,
	supertonic: VOICES_LICENCE,
	qwen: QWEN_LICENCE,
};

/** What is ticked where nothing is there yet, beside the recognizer: the small one; Qwen is one tap more. */
const AT_FIRST: readonly Part[] = ["supertonic"];

/** What is ticked before anybody touches a tick: what is there, what failed, and at first `AT_FIRST`. */
export function ticksOf(parts: PartStates): Part[] {
	const present = presentIn(parts);
	return PARTS.filter(
		(part) =>
			parts[part].state !== "unsupported" &&
			(part === "parakeet" ||
				present.includes(part) ||
				parts[part].state === "failed" ||
				(present.length === 0 && AT_FIRST.includes(part))),
	);
}

/** The engines among `parts`. */
export const enginesOf = (parts: readonly Part[]) =>
	parts.filter((part) => (SPEAKERS as readonly Part[]).includes(part));

/** What went wrong: the disk is full, the network is gone, a file arrived damaged, or something else. */
export type Trouble = "space" | "connection" | "checksum" | "other";

/** What the server's words `problem` are about (its own, pi-speech's `models.rs`, or the system's in English). */
export function troubleOf(words: string): Trouble {
	// Without what it was doing: a path may hold any word.
	const problem = words.replace(/^(making|downloading) .*?: /, "");
	if (/its checksum is|longer than expected/i.test(problem)) return "checksum";
	if (/no space left|not enough space|disk full|quota exceeded/i.test(problem)) return "space";
	// By number too: Windows says it in its own language (10050 to 10065, 11001 to 11004).
	if (
		/look ?up|resolve|dns|nodename|host|network|connect|fetch failed|ENOTFOUND|EAI_AGAIN|time[d ]*out|tls|certificate|proxy|the server answered|early|os error 1(00[56]\d|100[1-4])\)/i.test(
			problem,
		)
	)
		return "connection";
	return /os error (28|39|112)\)/.test(problem) ? "space" : "other";
}

/** Why a download failed, in a few words. */
const TROUBLES = {
	space: "dlNoSpace",
	connection: "dlNoConnection",
	checksum: "dlDamaged",
	other: "dlWrong",
} as const;

/** What stands under a part's name, as its message: what it is for, or what is wrong. */
export function lineOf(part: Part, { state, problem }: PartState) {
	if (state === "failed") return TROUBLES[troubleOf(problem ?? "")];
	if (state === "unsupported") return "dlUnsupported" as const;
	if (state === "slow") return "dlSlow" as const;
	if (state === "checking") return "dlChecking" as const;
	return ({ parakeet: "dlParakeet", supertonic: "dlSupertonic", qwen: "dlQwen" } as const)[part];
}
