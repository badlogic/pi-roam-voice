// The first press of the microphone, while voice mode isn't set up here: a sheet that says what is downloaded, where it
// stays and what the voices' licence asks, with the button that accepts it and starts the download (for whoever may
// manage the speech service; everyone else reads who can). Then how far the download is: it goes on with the sheet
// closed, and voice mode starts by itself once it is done. A failure is said with a button to try again.

import { Button, Link, Meter, Stack, Text } from "@earendil-works/elanor-react";
import { ErrorLine, type Held, SheetFrame, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type Setup, VoiceService } from "./contract.ts";
import { VOICES_LICENCE } from "./licences.ts";
import { messages } from "./messages.ts";
import { TroubleText } from "./trouble.tsx";
import styles from "./voice.module.css";

/** What the sheet reads of the speech service: how far it is set up, and whether the reader may set it up. */
const SHEET_READ = ["setup", "manage"] as const;

/** The service's one object. */
const NO_PARAMS = {};

/** What a tap on the microphone does, by how far voice mode is set up and whether the tap before asked for it. */
export type Tap =
	/** Turns voice mode on (or off): it is ready. */
	| "toggle"
	/** Shows what setting it up means. */
	| "ask"
	/** Has voice mode start once it is ready, and shows how far it is. */
	| "wait"
	/** As `wait`, without a sheet: ready in a moment. */
	| "wait-quietly"
	/** Takes a quiet wait back. */
	| "forget"
	/** No microphone: it needs an address. */
	| "none";

/** See `Tap`. */
export function tapOf(state: Setup["state"] | undefined, waiting: boolean): Tap {
	switch (state) {
		case "ready":
			return "toggle";
		case "unasked":
		case "failed":
			return "ask";
		case "downloading":
			return "wait";
		case "starting":
			return waiting ? "forget" : "wait-quietly";
		default:
			return "none";
	}
}

/** The words for how far it is, for the microphone and the line under the composer; none while nothing goes on. */
export function useSetupText(): (setup: Setup | undefined) => string | undefined {
	const { t } = useMessages(messages);
	return (setup) => {
		if (setup?.state === "downloading") return t("setupPercent", setup.percent);
		if (setup?.state === "starting") return t("setupStarting");
		if (setup?.state === "failed") return t("setupFailed");
		return undefined;
	};
}

type Props = {
	/** Voice mode starts here by itself once it is ready. */
	readonly waiting: boolean;
	/** Why the microphone can't be used, asked for ahead. */
	readonly refused: string | undefined;
	/** Has voice mode start by itself (within the tap: the browser asks for the microphone now). */
	readonly onWait: () => void;
	readonly onForget: () => void;
	readonly onClose: () => void;
};

/** The sheet, once the service is held (the microphone holds it already). */
export function SetupSheet(props: Props) {
	const service = useHeld(VoiceService, NO_PARAMS, SHEET_READ);
	return service.kind === "ready" ? <Sheet {...props} service={service.held} /> : null;
}

function Sheet({
	service,
	waiting,
	refused,
	onWait,
	onForget,
	onClose,
}: Props & { readonly service: Held<typeof VoiceService, typeof SHEET_READ> }) {
	const { t } = useMessages(messages);
	const { setup, manage } = service.data;
	const action = useAction(service);
	const setUp = () => {
		onWait();
		void action.overlap((ctx) => service.plain.setUp(ctx));
	};
	const { state } = setup;
	const going = state === "starting" || state === "downloading" || state === "ready";
	const title = going ? t("setupGoing") : state === "failed" ? t("setupFailed") : t("setupTitle");
	return (
		<SheetFrame onClose={onClose} title={title}>
			<div className={styles.setup} data-voice-setup={manage ? state : `${state}-reader`}>
				{going ? (
					<Going refused={refused} setup={setup} waiting={waiting} />
				) : !manage ? (
					<Text>{state === "failed" ? t("setupFailedReader") : t("setupReader")}</Text>
				) : state === "failed" ? (
					<>
						<TroubleText problem={setup.problem ?? ""} />
						<Text>{t("setupFailedHint")}</Text>
					</>
				) : (
					<Terms />
				)}
				<ErrorLine text={action.error} />
				<div className={styles.setupActs}>
					{going ? (
						<>
							{waiting ? (
								<Button
									className={styles.touch}
									data-voice-setup-forget=""
									hierarchy="secondary"
									onClick={() => {
										onForget();
										onClose();
									}}
								>
									{t("setupForget")}
								</Button>
							) : null}
							<Button className={styles.touch} hierarchy="primary" onClick={onClose}>
								{t("setupClose")}
							</Button>
						</>
					) : manage ? (
						<>
							<Button className={styles.touch} hierarchy="secondary" onClick={onClose}>
								{t("setupNotNow")}
							</Button>
							<Button
								className={styles.touch}
								data-voice-setup-accept=""
								disabled={action.pending}
								hierarchy="primary"
								onClick={setUp}
							>
								{state === "failed" ? t("setupRetry") : t("setupAccept")}
							</Button>
						</>
					) : (
						<Button className={styles.touch} hierarchy="primary" onClick={onClose}>
							{t("setupClose")}
						</Button>
					)}
				</div>
			</div>
		</SheetFrame>
	);
}

/** What is downloaded, where it stays, and what the licence asks. */
function Terms() {
	const { t } = useMessages(messages);
	return (
		<>
			<Text>{t("setupWhat")}</Text>
			<Text>{t("setupPrivate")}</Text>
			<Stack align="stretch" gap="xSmall">
				<Text>{t("setupLicence")}</Text>
				<ul className={styles.setupList}>
					{t("setupRestrictions")
						.split("\n")
						.map((line) => (
							<li key={line}>{line}</li>
						))}
				</ul>
				<Text>
					{t("setupForAll")}{" "}
					<Link href={VOICES_LICENCE} rel="noopener noreferrer" target="_blank">
						{t("setupFullLicence")}
					</Link>
				</Text>
			</Stack>
		</>
	);
}

/** How far it is, and what happens once it is done. */
function Going({
	setup,
	waiting,
	refused,
}: {
	readonly setup: Setup;
	readonly waiting: boolean;
	readonly refused: string | undefined;
}) {
	const { t } = useMessages(messages);
	const downloading = setup.state === "downloading";
	return (
		<>
			{downloading ? (
				<Meter.Root aria-label={t("setupGoing")} value={setup.percent}>
					<Meter.Track>
						<Meter.Indicator />
					</Meter.Track>
				</Meter.Root>
			) : null}
			<Text aria-live="polite">
				{downloading ? t("setupProgress", setup.percent, (setup.total / 1e9).toFixed(1)) : t("setupStarting")}
			</Text>
			<Text>{waiting ? t("setupThen") : t("setupBackground")}</Text>
			<ErrorLine text={refused} />
		</>
	);
}
