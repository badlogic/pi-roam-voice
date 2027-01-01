// What voice mode reads aloud of a streaming answer: its Markdown as sentences of plain text. `SpeechChunker` is fed the
// whole text so far and returns the sentences completed since the last call; code blocks and tables are skipped.

/** A sentence end: punctuation (with closing quotes or brackets) followed by whitespace. */
const SENTENCE_END = /[.!?…]+["')\]]*(?=\s)/g;
/** Common abbreviations whose period does not end a sentence. */
const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|approx|e\.g\.|i\.e\.|Mr|Mrs|Ms|Dr|No|cf)\.$/i;
/** CommonMark thematic break (`---`, `***`, `___`, optional spaces, same marker repeated >= 3 times). */
const HORIZONTAL_RULE = /^([-*_])(?:\s*\1){2,}$/;

/** Plain text of one Markdown sentence or line; empty when nothing in it is worth saying. */
export function speakable(markdown: string, condense = false): string {
	let text = markdown.trim();
	if (/^\|/.test(text) || /^[-*_=]{3,}$/.test(text)) return "";
	text = text
		.replace(/^#{1,6}\s+/, "")
		.replace(/^>\s?/, "")
		.replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/<https?:\/\/[^>]+>/g, "a link")
		.replace(/https?:\/\/\S+?(?=[.,!?;:)]*(?:\s|$))/g, "a link")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/(\*\*|__)(.+?)\1/g, "$2")
		.replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/g, "$1$2")
		.replace(/~~(.+?)~~/g, "$1");
	if (condense && text) text = condenseForSpeech(text);
	text = text
		.replace(/[*#`|]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

const FILE_EXTS = "ts|tsx|js|jsx|mjs|cjs|rs|py|go|java|swift|c|cpp|h|css|html|json|toml|yaml|yml|md|sh|sql";
const FILE_LINE_RE = new RegExp(`\\b([\\w.-]+\\.(?:${FILE_EXTS}))(?::\\d+(?::\\d+|-\\d+)?|#L\\d+(?:-L\\d+)?)\\b`, "gi");
const WIN_PATH_RE = /[A-Za-z]:\\(?:[\w.@-]+\\)+([\w.-]+)(?::\d+(?::\d+|-\d+)?)?/g;
const POSIX_REL_PATH_RE =
	/(?:~?\/(?:[\w.@-]+\/)+|(?<![\w/])(?:[\w.@-]+\/){2,})([\w.-]+\.[A-Za-z0-9]+)(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L\d+)?)?/g;
const PAREN_SHA_RE = /\s*\((?=[0-9a-f]{7,40}\))(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}\)/gi;
const COMMIT_SHA_RE = /\bcommit\s+(?=[0-9a-f]{7,40}\b)(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}\b/gi;
const SPACE_BEFORE_PUNCT_RE = /\s+([.,!?;:])/g;
const PARTIAL_MARKER_RE = /^(?:`{1,2}|~{1,2}|[-*_][\s-*_]*|<d(?:e(?:t(?:a(?:i(?:l(?:s)?)?)?)?)?)?)$/i;
const PARTIAL_HEADING_RE = /^#{1,6}$/;
const HEADING_LINE_RE = /^#{1,6}\s+/;
const LIST_LINE_RE = /^(?:[-*+]|\d+[.)])\s+/;
const DETAILS_LINE_RE = /^<details\b/i;

/**
 * Condenses screen-heavy technical tokens (Windows/POSIX/relative deep paths, `:line:col` ranges, parenthesized or
 * commit-prefixed raw hex SHAs) so voice+screen replies stay natural when spoken even if a path slips into the lead.
 */
export function condenseForSpeech(text: string): string {
	return text
		.replace(WIN_PATH_RE, "$1")
		.replace(POSIX_REL_PATH_RE, "$1")
		.replace(FILE_LINE_RE, "$1")
		.replace(PAREN_SHA_RE, "")
		.replace(COMMIT_SHA_RE, "the commit")
		.replace(SPACE_BEFORE_PUNCT_RE, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

export type SpeechChunkerOptions = {
	/**
	 * Voice+screen mode: read only the opening plain spoken summary and stop before screen-only detail (horizontal rule,
	 * fenced code block, table, `<details>`, or a subheading / bullet list after speech already began).
	 */
	readonly leadOnly?: boolean;
	/** Soft sentence cap in `leadOnly` mode so even unformatted essays stay brief in audio (default 3). */
	readonly maxLeadSentences?: number;
	/** Soft character cap in `leadOnly` mode: stops after the sentence crossing this threshold (default 320). */
	readonly maxLeadChars?: number;
};

const DEFAULT_MAX_LEAD_SENTENCES = 3;
const DEFAULT_MAX_LEAD_CHARS = 320;

export class SpeechChunker {
	#position = 0;
	#fence = false;
	#stopped = false;
	#emitted = 0;
	#spokenChars = 0;
	#leadOnly: boolean;
	readonly #maxLeadSentences: number;
	readonly #maxLeadChars: number;

	constructor(options?: SpeechChunkerOptions) {
		this.#leadOnly = options?.leadOnly === true;
		this.#maxLeadSentences = Math.max(1, options?.maxLeadSentences ?? DEFAULT_MAX_LEAD_SENTENCES);
		this.#maxLeadChars = Math.max(80, options?.maxLeadChars ?? DEFAULT_MAX_LEAD_CHARS);
	}

	/** Updates `leadOnly` on an active chunker (e.g. when `ReplyStylePreference` hydrates after reconnect). */
	setLeadOnly(leadOnly: boolean): void {
		this.#leadOnly = leadOnly;
	}

	/**
	 * The sentences of `text` (everything so far; it only grows) completed since the last call. With `final`, the rest
	 * too: the answer is complete.
	 */
	push(text: string, final = false): string[] {
		if (this.#stopped) {
			this.#position = text.length;
			return [];
		}
		const out: string[] = [];
		const emit = (raw: string): boolean => {
			const sentence = speakable(raw, this.#leadOnly);
			if (!sentence) return false;
			out.push(sentence);
			this.#emitted += 1;
			this.#spokenChars += sentence.length;
			if (this.#leadOnly && (this.#emitted >= this.#maxLeadSentences || this.#spokenChars >= this.#maxLeadChars)) {
				this.#stopped = true;
				this.#position = text.length;
				return true;
			}
			return false;
		};
		while (this.#position < text.length) {
			const position = this.#position;
			const newline = text.indexOf("\n", position);
			const complete = newline !== -1;
			const lineEnd = complete ? newline : text.length;
			if (position === 0 || text[position - 1] === "\n") {
				const line = text.slice(position, lineEnd).trim();
				if (this.#leadOnly) {
					// Irrevocable screen-only markers stop immediately even while streaming before `\n` arrives.
					const isFence = line.startsWith("```") || line.startsWith("~~~");
					const isTable = line.startsWith("|");
					const isDetails = DETAILS_LINE_RE.test(line);
					const isLaterBlock = this.#emitted > 0 && (HEADING_LINE_RE.test(line) || LIST_LINE_RE.test(line));
					const isRule = (complete || final) && HORIZONTAL_RULE.test(line);
					if (isFence || isTable || isDetails || isLaterBlock || isRule) {
						this.#stopped = true;
						this.#position = text.length;
						break;
					}
					// Wait for `\n` on partial fence/rule/details/heading prefixes so they never flush as punctuation.
					if (
						!complete &&
						!final &&
						(PARTIAL_MARKER_RE.test(line) || (this.#emitted > 0 && PARTIAL_HEADING_RE.test(line)))
					) {
						break;
					}
				}
				if (line.startsWith("```") || line.startsWith("~~~")) {
					if (!complete && !final) break;
					this.#fence = !this.#fence;
					this.#position = complete ? newline + 1 : text.length;
					continue;
				}
				// Skip Markdown table rows completely (streaming or complete) so cells with punctuation never leak.
				if (line.startsWith("|")) {
					if (!complete && !final) break;
					this.#position = complete ? newline + 1 : text.length;
					continue;
				}
			}
			if (this.#fence) {
				if (!complete && !final) break;
				this.#position = complete ? newline + 1 : text.length;
				continue;
			}
			const end = this.#sentenceEnd(text, position, lineEnd);
			if (end !== undefined) {
				if (emit(text.slice(position, end))) break;
				this.#position = end;
				while (this.#position < lineEnd && /\s/.test(text[this.#position]!)) this.#position++;
				continue;
			}
			if (complete) {
				if (emit(text.slice(position, newline))) break;
				this.#position = newline + 1;
				continue;
			}
			if (final) {
				emit(text.slice(position));
				this.#position = text.length;
			}
			break;
		}
		return out;
	}

	/** Where the first sentence from `start` ends within its line, outside inline code; undefined if none yet. */
	#sentenceEnd(text: string, start: number, lineEnd: number): number | undefined {
		const line = text.slice(start, lineEnd);
		SENTENCE_END.lastIndex = 0;
		for (let match = SENTENCE_END.exec(line); match; match = SENTENCE_END.exec(line)) {
			const end = match.index + match[0].length;
			const before = line.slice(0, end);
			// Inside inline code (an odd number of backticks before it), or an abbreviation: not an end.
			if ((before.match(/`/g)?.length ?? 0) % 2 === 1 || ABBREVIATION.test(before)) continue;
			// A list number ("1. ") at the start of the line is not a sentence.
			if (start === 0 || text[start - 1] === "\n") {
				if (/^\s*\d+[.)]$/.test(before)) continue;
			}
			return start + end;
		}
		return undefined;
	}
}

/** Utterances that stop the agent and its speech instead of being sent. */
const STOP = new Set([
	"stop",
	"stop it",
	"stop stop",
	"be quiet",
	"quiet",
	"shut up",
	"cancel",
	"never mind",
	"nevermind",
]);

export function isStopCommand(text: string): boolean {
	const normalized = text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
	return (
		STOP.has(normalized) || /^(?:ok(?:ay)?|please|hey) stop$/.test(normalized) || /^stop please$/.test(normalized)
	);
}
