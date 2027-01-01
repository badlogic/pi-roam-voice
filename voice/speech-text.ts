// What voice mode reads aloud of a streaming answer: its Markdown as sentences of plain text. `SpeechChunker` is fed the
// whole text so far and returns the sentences completed since the last call; code blocks and tables are skipped.

/** A sentence end: punctuation (with closing quotes or brackets) followed by whitespace. */
const SENTENCE_END = /[.!?…]+["')\]]*(?=\s)/g;
/** Common abbreviations whose period does not end a sentence. */
const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|approx|e\.g\.|i\.e\.|Mr|Mrs|Ms|Dr|No|cf)\.$/i;

/** Plain text of one Markdown sentence or line; empty when nothing in it is worth saying. */
export function speakable(markdown: string): string {
	let text = markdown.trim();
	if (/^\|/.test(text) || /^[-*_=]{3,}$/.test(text)) return "";
	text = text
		.replace(/^#{1,6}\s+/, "")
		.replace(/^>\s?/, "")
		.replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/<https?:\/\/[^>]+>/g, "a link")
		.replace(/https?:\/\/\S+/g, "a link")
		.replace(/`([^`]*)`/g, "$1")
		.replace(/(\*\*|__)(.+?)\1/g, "$2")
		.replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/g, "$1$2")
		.replace(/~~(.+?)~~/g, "$1")
		.replace(/[*#`|]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

export class SpeechChunker {
	#position = 0;
	#fence = false;

	/**
	 * The sentences of `text` (everything so far; it only grows) completed since the last call. With `final`, the rest
	 * too: the answer is complete.
	 */
	push(text: string, final = false): string[] {
		const out: string[] = [];
		const emit = (raw: string) => {
			const sentence = speakable(raw);
			if (sentence) out.push(sentence);
		};
		while (this.#position < text.length) {
			const position = this.#position;
			const newline = text.indexOf("\n", position);
			const complete = newline !== -1;
			const lineEnd = complete ? newline : text.length;
			if (position === 0 || text[position - 1] === "\n") {
				const line = text.slice(position, lineEnd).trim();
				if (line.startsWith("```") || line.startsWith("~~~")) {
					if (!complete && !final) break;
					this.#fence = !this.#fence;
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
				emit(text.slice(position, end));
				this.#position = end;
				while (this.#position < lineEnd && /\s/.test(text[this.#position]!)) this.#position++;
				continue;
			}
			if (complete) {
				emit(text.slice(position, newline));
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

/**
 * Bare stop phrases across all 9 languages supported by `pi-roam-voice` (`en`, `de`, `es`, `fr`, `it`, `pt`, `ru`, `ja`, `ko`).
 * Split into `unambiguous` (safe to hard-abort even on streaming interims in steer mode) and `single` (bare single-word
 * stops that wait for the final transcript in steer mode so coding sentences like "Stop the server" never false-abort).
 */
export const STOP_PHRASES_BY_LANG = {
	en: {
		unambiguous: ["stop it", "stop stop", "stop now", "abort now", "be quiet", "shut up", "never mind", "nevermind"],
		single: ["stop", "quiet", "cancel", "abort"],
	},
	de: {
		unambiguous: [
			"stopp mal",
			"stopp jetzt",
			"stopp sofort",
			"stopp stopp",
			"stopp abbrechen",
			"halt an",
			"halt stopp",
			"halt sofort",
			"sofort abbrechen",
			"hör auf",
			"hoer auf",
			"aufhören",
			"aufhoeren",
			"lass das",
			"sei leise",
			"sei ruhig",
			"ruhe",
			"schon gut",
			"vergiss es",
		],
		single: ["stopp", "stoppen", "halt", "abbrechen", "abbruch", "leise"],
	},
	es: {
		unambiguous: [
			"para ya",
			"para por favor",
			"por favor para",
			"no para",
			"no importa",
			"cállate",
			"callate",
			"déjalo",
			"dejalo",
			"olvídalo",
			"olvidalo",
		],
		single: ["para", "basta", "alto", "detente", "cancelar", "cancela", "silencio"],
	},
	fr: {
		unambiguous: [
			"arrête s il te plaît",
			"arrete s il te plait",
			"arrête stp",
			"arrete stp",
			"stop s il te plaît",
			"non arrête",
			"non arrete",
			"tais toi",
			"laisse tomber",
		],
		single: ["arrête", "arrete", "arrêtez", "arretez", "annule", "annuler", "silence", "oublie"],
	},
	it: {
		unambiguous: ["fermati per favore", "no ferma", "stai zitto", "lascia stare", "non importa"],
		single: ["ferma", "fermati", "basta", "annulla", "silenzio", "dimentica"],
	},
	pt: {
		unambiguous: [
			"pare por favor",
			"por favor pare",
			"cala a boca",
			"deixa pra lá",
			"deixa pra la",
			"não importa",
			"nao importa",
		],
		single: ["para", "pare", "chega", "cancelar", "cancela", "silêncio", "silencio", "esquece"],
	},
	ru: {
		unambiguous: ["нет стоп", "пожалуйста стоп", "стоп пожалуйста", "не надо", "не важно"],
		single: ["стоп", "стой", "хватит", "останови", "остановись", "отмена", "отменить", "тихо", "замолчи", "забудь"],
	},
	ja: {
		unambiguous: [
			"ストップして",
			"やめてください",
			"止めてください",
			"とめてください",
			"静かにして",
			"しずかにして",
			"もういい",
			"やっぱりいい",
		],
		single: ["ストップ", "止めて", "とめて", "やめて", "キャンセル", "中止"],
	},
	ko: {
		unambiguous: ["조용히 해", "신경 쓰지 마", "아니 멈춰", "그만해", "그만해요", "멈춰요", "취소해"],
		single: ["스톱", "멈춰", "그만", "취소", "조용히", "됐어", "됐어요"],
	},
} as const;

const UNAMBIGUOUS_STOP = new Set<string>(Object.values(STOP_PHRASES_BY_LANG).flatMap((l) => l.unambiguous));
const SINGLE_WORD_STOP = new Set<string>(Object.values(STOP_PHRASES_BY_LANG).flatMap((l) => l.single));

const STOP_LEAD =
	"(?:ok(?:ay)?|please|hey|bitte|no|nein|wait|warte|sofort|jetzt|non|por favor|per favore|нет|пожалуйста)";
const STOP_CORE =
	"(?:stop|stop it|stopp|stopp mal|stoppen|halt|halt an|halt stopp|cancel|abort|abbrechen|abbruch|hör auf|hoer auf|aufhören|aufhoeren|lass das|sei leise|sei ruhig|para|pare|basta|detente|cancelar|cancela|arrête|arrete|arrêtez|arretez|annule|annuler|ferma|fermati|annulla|chega|стоп|стой|хватит|останови|остановись|отмена)";
const STOP_TAIL = "(?:please|bitte|jetzt|sofort|now|mal|ya|por favor|per favore|stp|пожалуйста)";

const FULL_STOP_RE = new RegExp(`^(?:${STOP_LEAD} )?${STOP_CORE}(?: ${STOP_TAIL})?$`);
const UNAMBIGUOUS_COMBINED_STOP_RE = new RegExp(
	`^(?:(?:${STOP_LEAD} )${STOP_CORE}(?: ${STOP_TAIL})?|${STOP_CORE} ${STOP_TAIL})$`,
);
const INTERIM_URGENT_STOP_RE =
	/(?:sofort|jetzt|now|ya|hör auf|hoer auf|lass das|sei leise|sei ruhig|halt stopp|stopp abbrechen|abort|abbruch|отмена)/;
const ABORT_DIRECTIVE_RE =
	/^(?:(?:ok(?:ay)?|hey|bitte|please|no|nein|non|wait|warte|нет)[,!.\s。、]+)?(?:stop\s+it|stopp\s+mal|halt\s+an|hör\s+auf|hoer\s+auf|stop|stopp|halt|cancel|abort|abbruch|abbrechen|para|pare|basta|detente|arrête|arrete|ferma|fermati|стоп|стой|хватит|ストップ|止めて|やめて|멈춰|그만)(?:(?:\s*[,!.:;—–。、！？]\s*|\s+-\s+)\S|\s+(?:(?:that|das)[,!.:;]\s*\S|(?:nicht|don't|dont|do\s+not|wrong|falsch|sofort|now|jetzt|abbrechen|abort|no|ne|не)\b))/i;

function normalizeCommand(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
}

/** Whether `text` is a bare stop command (across all 9 supported languages) that stops the agent without sending a turn. */
export function isStopCommand(text: string): boolean {
	const normalized = normalizeCommand(text);
	return UNAMBIGUOUS_STOP.has(normalized) || SINGLE_WORD_STOP.has(normalized) || FULL_STOP_RE.test(normalized);
}

/**
 * Whether `text` is an unambiguous stop command even on an incomplete streaming interim (multi-word stop phrases that
 * cannot be the beginning of an ordinary coding task like `"Stop the server"` or `"Cancel the timer"`).
 */
export function isUnambiguousInterimStop(text: string): boolean {
	const normalized = normalizeCommand(text);
	if (UNAMBIGUOUS_STOP.has(normalized)) return true;
	return UNAMBIGUOUS_COMBINED_STOP_RE.test(normalized) && INTERIM_URGENT_STOP_RE.test(normalized);
}

/**
 * Whether an utterance begins with an explicit urgent abort prefix followed by a new instruction (e.g.
 * `"Stop, wrong branch!"`, `"Stop. Don't push!"`, `"Stopp, nicht pushen!"`, `"Para, no hagas push!"`,
 * `"ストップ、プッシュしないで！"`): in steer-first mode this hard-aborts immediately AND sends the corrected instruction,
 * without false-matching hyphenated compounds (`"Stop-gap"`, `"Cancel-button"`) or normal tasks (`"Stop the server"`).
 */
export function isAbortDirective(text: string): boolean {
	const trimmed = text.trim();
	if (!trimmed || isStopCommand(trimmed)) return false;
	return ABORT_DIRECTIVE_RE.test(trimmed);
}
