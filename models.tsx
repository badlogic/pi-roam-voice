// What speaks on this Pi, for everyone: the model, and the voice of that model. The main part of the Speech service's page
// in Global's Settings. A model that isn't there has its size and Download in its row, and its progress; one that is there
// is chosen by a tap. Below, the chosen model's voices, each to hear and to choose; Qwen's are made of recordings.

import { Button, IconButton, Link, Radio } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ConfirmSheet,
	DeleteIcon,
	ErrorLine,
	type Held,
	useAction,
	useMessages,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { AddVoice } from "./add-voice.tsx";
import { adopted, languagesOf, modelOf, offerOf, resolved, voiceOf } from "./choice.ts";
import { type Model, PARTS, type Part, SPEAKERS, type VoiceService } from "./contract.ts";
import { DownloadList, LICENCES, lineOf, NAMES, useEnd } from "./downloads.tsx";
import { PlayIcon } from "./icons.tsx";
import { messages } from "./messages.ts";
import { playSample, stopSample, useSample } from "./page-fetch.ts";
import { isBusy, presentIn } from "./parts.ts";
import { useSpeaking } from "./speaking.ts";
import styles from "./voice.module.css";

/** What the page reads of the speech service. */
export const MODELS_READ = ["setup", "manage", "parts", "voices", "speaker"] as const;

type Service = Held<typeof VoiceService, typeof MODELS_READ>;

/** The sheet that adds a voice. */
const ADD = "badlogic.voice.add";

export function Models({ service }: { readonly service: Service }) {
	const { t, locale } = useMessages(messages);
	const mine = (locale ?? navigator.language).slice(0, 2);
	const { voices, speaker, manage, parts, setup } = service.data;
	const action = useAction(service);
	const { speaking, old } = useSpeaking();
	const speaks = modelOf(voices, speaker);
	/** The model whose voices are shown: the one chosen, though it may have no voice yet. */
	const model: Model = speaker?.model ?? speaks;
	const present = presentIn(parts);
	const going = isBusy(parts) || setup.state === "starting" || setup.state === "downloading";
	const usable = setup.state === "ready" && voices !== null;
	// What the Pi's manager heard before one voice counted for all: theirs is the first.
	const first = manage ? adopted(voices, speaker, old) : undefined;
	const adopt = first === undefined ? "" : `${first.model} ${first.voice}`;
	const { overlap } = action;
	const { choose } = service.plain;
	useEffect(() => {
		const [of, voice] = adopt.split(" ");
		if (voice !== undefined) void overlap((ctx) => choose({ model: of as Model, voice }, ctx));
	}, [adopt, overlap, choose]);
	// Nothing speaks yet: what to download, all at once, as at the first tap on the microphone.
	if (!usable) return parts.parakeet.state === "none" ? null : <DownloadList service={service} />;
	return (
		<div className={styles.list} data-voice-models="">
			<h3 className={styles.group}>{t("model")}</h3>
			{SPEAKERS.map((part) => (
				<ModelRow
					chosen={model === part}
					going={going}
					key={part}
					onChoose={() => {
						// Its first voice: one in the language of whoever chooses.
						const own =
							part === "qwen" && !speaker?.qwen
								? voices?.qwen?.voices.find((each) => each.language === mine)
								: undefined;
						const choice = own === undefined ? { model: part } : { model: part, voice: own.id };
						void action.overlap((ctx) => service.plain.choose(choice, ctx));
					}}
					part={part}
					service={service}
				/>
			))}
			<ModelRow chosen={false} going={going} part="parakeet" service={service} />
			<ErrorLine text={action.error} />
			{present.includes(model) ? (
				<VoiceRows key={model} model={model} service={service} speaking={speaking} />
			) : null}
		</div>
	);
}

/** A model: chosen by a tap once it is there, downloaded and removed at its end. */
function ModelRow({
	part,
	service,
	chosen,
	going,
	onChoose,
}: {
	readonly part: Part;
	readonly service: Service;
	readonly chosen: boolean;
	readonly going: boolean;
	readonly onChoose?: () => void;
}) {
	const { t } = useMessages(messages);
	const end = useEnd();
	const { parts, manage } = service.data;
	const action = useAction(service);
	const [removing, setRemoving] = useState(false);
	const { state, done, total } = parts[part];
	const there = state === "ready" || state === "slow";
	const present = presentIn(parts);
	const others = SPEAKERS.some((each) => each !== part && present.includes(each));
	const name = part === "parakeet" ? t("dlRecognition") : NAMES[part];
	const download = () => void action.overlap((ctx) => service.plain.download({ parts: [part] }, ctx));
	const words = (
		<span className={styles.itemWords}>
			<span className={styles.itemName}>{name}</span>
			<span className={styles.itemLine}>{t(lineOf(part, parts[part]))}</span>
		</span>
	);
	return (
		<div className={styles.item} data-state={state} data-voice-model={part}>
			{onChoose === undefined ? (
				<span className={styles.itemMain} data-plain="">
					{words}
				</span>
			) : (
				// biome-ignore lint/a11y/noLabelWithoutControl: the radio inside is the kit's.
				<label className={styles.itemMain}>
					<Choice
						chosen={chosen}
						disabled={!manage || state !== "ready"}
						label={name}
						name="model"
						onChoose={onChoose}
					/>
					{words}
				</label>
			)}
			{state === "missing" || state === "failed" ? (
				<span className={styles.itemEnd} data-row="">
					<span className={styles.itemState}>{end(part, parts[part])}</span>
					{part !== "parakeet" && manage ? (
						<Button
							data-voice-download={part}
							density="compact"
							disabled={going || action.pending}
							hierarchy="secondary"
							onClick={download}
						>
							{state === "failed" ? t("dlAgain") : t("dlGet")}
						</Button>
					) : null}
				</span>
			) : (
				<span className={styles.itemEnd}>
					<span className={styles.itemState} data-voice-part-state={state}>
						{end(part, parts[part])}
					</span>
					{there && part !== "parakeet" && manage && !going ? (
						<button
							className={styles.itemAct}
							data-voice-part-remove={part}
							onClick={() => setRemoving(true)}
							type="button"
						>
							{t("dlRemove")}
						</button>
					) : null}
				</span>
			)}
			{state === "slow" && manage ? (
				<span className={styles.itemActs}>
					<Button
						data-voice-qwen-accept=""
						density="compact"
						hierarchy="secondary"
						onClick={() => void action.overlap((ctx) => service.plain.acceptQwen(ctx))}
					>
						{t("dlAccept")}
					</Button>
					<Button
						density="compact"
						hierarchy="secondary"
						onClick={() => void action.overlap((ctx) => service.plain.measureQwen(ctx))}
					>
						{t("dlMeasure")}
					</Button>
				</span>
			) : null}
			{state === "downloading" || state === "checking" ? (
				<span
					aria-hidden
					className={styles.bar}
					style={{ inlineSize: `${total === 0 ? 0 : (done / total) * 100}%` }}
				/>
			) : null}
			{action.error === undefined ? null : <ErrorLine text={action.error} />}
			{removing && part !== "parakeet" ? (
				<ConfirmSheet
					act={t("dlRemove")}
					data={{ "data-voice-remove-sheet": part }}
					onClose={() => setRemoving(false)}
					onConfirm={(ctx) => service.plain.remove({ parts: [part] }, ctx)}
					text={others ? t(part === "qwen" ? "dlGoesQwen" : "dlGoesSupertonic") : t("dlGoesAll")}
					title={t("dlRemoveTitle", name)}
				/>
			) : null}
		</div>
	);
}

/** One of several, as the kit's radio. */
function Choice({
	chosen,
	disabled,
	label,
	name,
	onChoose,
}: {
	readonly chosen: boolean;
	readonly disabled: boolean;
	readonly label: string;
	readonly name: string;
	readonly onChoose: () => void;
}) {
	return (
		<Radio.Group
			disabled={disabled}
			name={name}
			onValueChange={() => {
				if (!chosen) onChoose();
			}}
			value={chosen ? label : ""}
		>
			<Radio.Root aria-label={label} value={label}>
				<Radio.Indicator />
			</Radio.Root>
		</Radio.Group>
	);
}

/** The voices of `model`: a tap chooses one for everyone and lets it speak, the button only lets it speak. */
function VoiceRows({
	model,
	service,
	speaking,
}: {
	readonly model: Model;
	readonly service: Service;
	readonly speaking: ReturnType<typeof useSpeaking>["speaking"];
}) {
	const { t } = useMessages(messages);
	const { voices, speaker, manage } = service.data;
	const sheet = useSheet();
	const action = useAction(service);
	const [deleting, setDeleting] = useState<{ readonly id: string; readonly name: string }>();
	const playing = useSample();
	const offer = offerOf(voices, model);
	const chosen = voiceOf(voices, speaker, model);
	const all = offer?.voices ?? [];
	// A sample ends with the page.
	useEffect(() => stopSample, []);
	const play = (voice: string) => {
		const as = resolved(voices, { model, supertonic: "", qwen: "", [model]: voice }, speaking);
		playSample({ ...as, voice });
	};
	const choose = (voice: string) => void action.overlap((ctx) => service.plain.choose({ model, voice }, ctx));
	return (
		<>
			<h3 className={styles.group}>{t("voice")}</h3>
			{all.map((each) => (
				<div className={styles.item} data-voice-row={each.id} key={each.id}>
					{/* biome-ignore lint/a11y/noLabelWithoutControl: the radio inside is the kit's. */}
					<label className={styles.itemMain}>
						<Choice
							chosen={chosen === each.id}
							disabled={!manage}
							label={each.name}
							name="voice"
							onChoose={() => {
								choose(each.id);
								play(each.id);
							}}
						/>
						<span className={styles.itemName}>{each.name}</span>
					</label>
					{"made" in each && each.made && manage ? (
						<IconButton
							aria-label={t("deleteVoice", each.name)}
							data-voice-delete={each.id}
							hierarchy="tertiary"
							onClick={() => setDeleting(each)}
						>
							<DeleteIcon />
						</IconButton>
					) : null}
					<IconButton
						aria-label={playing === each.id ? t("stopSpeaking") : t("play", each.name)}
						data-voice-play={each.id}
						hierarchy="tertiary"
						onClick={() => (playing === each.id ? stopSample() : play(each.id))}
					>
						<PlayIcon playing={playing === each.id} />
					</IconButton>
				</div>
			))}
			{model === "qwen" && manage ? (
				<button className={styles.add} data-voice-add="" onClick={() => sheet.open(ADD)} type="button">
					<AddIcon />
					{t("addVoice")}
				</button>
			) : null}
			<ErrorLine text={action.error} />
			{sheet.isOpen(ADD) ? (
				<AddVoice
					language={speaking.language ?? offer?.defaultLanguage ?? "en"}
					languages={languagesOf(offer)}
					onAdded={play}
					onClose={sheet.close}
				/>
			) : null}
			{deleting === undefined ? null : (
				<ConfirmSheet
					act={t("deleteAct")}
					data={{ "data-voice-delete-sheet": "" }}
					onClose={() => setDeleting(undefined)}
					onConfirm={(ctx) => service.plain.removeVoice({ voice: deleting.id }, ctx)}
					text={t("deleteVoiceText")}
					title={`${t("deleteVoice", deleting.name)}?`}
				/>
			)}
		</>
	);
}

/** The licences of all of it, small. */
export function Licences() {
	return (
		<span className={styles.itemLine}>
			{PARTS.map((part, n) => (
				<span key={part}>
					{n === 0 ? "" : " · "}
					<Link href={LICENCES[part]} rel="noopener noreferrer" style={{ fontSize: "inherit" }} target="_blank">
						{NAMES[part]}
					</Link>
				</span>
			))}
		</span>
	);
}
