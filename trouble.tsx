// Why the speech server here couldn't be set up, in a sentence for people, and what the system said folded under
// Details (the microphone's sheet, the Speech service's Settings).

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { troubleOf } from "./list.ts";
import { messages } from "./messages.ts";
import styles from "./voice.module.css";

/** The sentence, and the system's words under Details. */
export function TroubleText({ problem }: { readonly problem: string }) {
	const { t } = useMessages(messages);
	const trouble = troubleOf(problem);
	const words = {
		space: t("troubleSpace"),
		connection: t("troubleConnection"),
		checksum: t("troubleChecksum"),
		other: t("troubleOther"),
	};
	return (
		<div className={styles.trouble} data-voice-trouble={trouble} role="alert">
			{words[trouble]}
			<details>
				<summary>{t("troubleDetails")}</summary>
				<code>{problem}</code>
			</details>
		</div>
	);
}
