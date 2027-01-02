// Where the time of a talk goes between somebody's last word and the first sound of the answer, one line in the server's log
// for each exchange: when what was said was understood and arrived in the session, when the agent began, what it did before
// its first sentence, when that was asked of the speech server and heard. Times and names only, never what was said.

import type { AssistantMessage, ConversationView } from "@earendil-works/pi-roam/v1/web";

type Step = "understood" | "arrived" | "run" | "thinks" | "writes" | "sentence" | "sound" | `tool ${string}`;

/** One exchange, from the last word on. */
export class Times {
	readonly #since: number;
	readonly #before: number;
	readonly #log: (line: string) => void;
	readonly #steps = new Map<string, number>();
	#isTold = false;

	/** `silence`: how many seconds ago the last word was; `before`: the last entry there is before it. */
	constructor(silence: number, before: number, log: (line: string) => void) {
		this.#since = Date.now() - silence * 1000;
		this.#before = before;
		this.#log = log;
		this.mark("understood");
	}

	mark(step: Step): void {
		if (!this.#isTold && !this.#steps.has(step)) this.#steps.set(step, Date.now() - this.#since);
	}

	/** What the agent does now. */
	look(view: ConversationView): void {
		if (this.#isTold) return;
		const live = view.docs["pi.live"] as
			| { readonly run?: unknown; readonly generation?: { readonly message?: AssistantMessage } }
			| undefined;
		if (live?.run) this.mark("run");
		for (const message of [...this.#messages(view), live?.generation?.message])
			for (const [at, part] of (message?.content ?? []).entries()) {
				if (part.type === "thinking") this.mark("thinks");
				else if (part.type === "text") this.mark("writes");
				else if (part.type === "toolCall") this.mark(`tool ${part.name} ${message!.timestamp}.${at}`);
			}
	}

	/** Writes it down, once: the answer is heard, or why it isn't. */
	tell(how: string, view: ConversationView | null): void {
		if (this.#isTold) return;
		this.#isTold = true;
		const steps = [...this.#steps].map(
			([step, ms]) => `${step.replace(/^(tool \S+) .*/, "$1")} ${(ms / 1000).toFixed(1)}`,
		);
		const first = view === null ? undefined : this.#messages(view)[0];
		const usage = first?.usage;
		const about =
			first === undefined || usage === undefined
				? ""
				: ` | ${first.model}, read ${usage.input + usage.cacheRead + usage.cacheWrite} tokens, ${usage.cacheRead} of them cached`;
		this.#log(`last word, ${steps.join(", ")} s: ${how}${about}`);
	}

	#messages(view: ConversationView): AssistantMessage[] {
		return view.entries.flatMap(({ id, model }) => {
			const message = model?.[0];
			return id > this.#before && message?.role === "assistant" ? [message] : [];
		});
	}
}
