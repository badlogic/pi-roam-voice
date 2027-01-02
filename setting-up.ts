// Setting voice mode up from another plugin's surface (`SpeechDoor.setUp`): what the page's own list shows (`list.ts`), live, in
// words; and its very download, as the person who asked for it: `VoiceService` checks their right and keeps who accepted the
// licences.

import {
	arr,
	bool,
	type Ctx,
	contribute,
	createLanguage,
	type FacetHost,
	num,
	obj,
	oneOf,
	PersonId,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	str,
	Translations,
} from "@earendil-works/pi-roam/v1";
import { givesTo, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import type { SetUpPart, SpeechDoor } from "./contract.server.ts";
import { LICENCES, lineOf, NAMES, ticksOf } from "./list.ts";
import { messages } from "./messages.ts";
import { PART_BYTES, PARTS, type PartStates, VoiceService } from "./own.ts";
import { voicePlugin } from "./plugin.ts";
import { manages, ServiceState } from "./speech.ts";

/** What `person` reads of it, in `language`. */
const SettingUp = voicePlugin.local("setting-up", {
	version: 1,
	params: { person: PersonId, language: str() },
	members: {
		now: obj({
			may: bool(),
			state: oneOf("ready", "unasked", "starting", "downloading", "failed", "elsewhere"),
			parts: arr(
				obj({
					part: oneOf(...PARTS),
					name: str(),
					line: str(),
					bytes: num(),
					licence: str(),
					ticked: bool(),
					state: oneOf("missing", "downloading", "checking", "ready", "slow", "unsupported", "failed"),
					share: num(),
				}),
			),
		}),
	},
});

/** The server, while this version of the plugin runs. */
let runtime: ServerRuntime | undefined;

/** The list's rows, in the language `t` speaks. */
function rowsOf(parts: PartStates, t: ReturnType<typeof messages.in>): SetUpPart[] {
	const ticks = ticksOf(parts);
	return PARTS.map((part) => {
		const { state, done, total } = parts[part];
		const isThere = ["checking", "ready", "slow"].includes(state);
		return {
			part,
			name: part === "parakeet" ? t("dlRecognition") : NAMES[part],
			line: t(lineOf(part, parts[part])),
			bytes: PART_BYTES[part],
			licence: LICENCES[part],
			ticked: ticks.includes(part),
			state: state === "none" ? "missing" : state,
			share: isThere ? 1 : total === 0 ? 0 : done / total,
		};
	});
}

export function serveSettingUp(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, voicePlugin.id("set-ups"), (self) => {
		const now = self.registry(ServerRuntime);
		self.onLive(async () => {
			runtime = now.value;
		});
	});
	host.serve(SettingUp, ({ person, language }, self) => {
		const state = self.get(ServiceState, {});
		const gives = givesTo(self, PI_WORKSPACE, { kind: "person", person });
		const translations = self.registry(Translations);
		return {
			now: self.derive([state.setup, state.parts, gives, translations], ([setup, parts, answers, texts]) => ({
				may: manages(answers),
				state: setup.state,
				parts: rowsOf(parts, messages.in(createLanguage(language, texts, () => {}))),
			})),
		};
	});
}

/** `SpeechDoor.setUp`. */
export const setUp: SpeechDoor["setUp"] = async ({ person, language }, ctx) => {
	const { now } = await ctx.get(SettingUp, { person, language: language ?? "en" });
	return {
		now,
		download: async (parts, during: Ctx) => {
			if (runtime === undefined) throw new Error("badlogic.voice: it isn't running");
			await runtime.host.root(
				async (own) => {
					await (await own.get(VoiceService, {})).download({ parts: [...parts] }, own);
				},
				during,
				{ principal: { kind: "person", person, name: "" } },
			);
		},
	};
};
