// Why the speech server can't be used, in the reader's words (the Speech service's Settings and the Voice section).

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ServiceFailure } from "./contract.ts";
import { messages } from "./messages.ts";

/** The words for a failure of the speech server; none for none. */
export function useFailureText(): (failure: ServiceFailure | null | undefined) => string | undefined {
	const { t } = useMessages(messages);
	return (failure) => {
		if (failure === null || failure === undefined) return undefined;
		switch (failure.kind) {
			case "unreachable":
				return t("failUnreachable", failure.detail);
			case "token":
				return t("failToken");
			case "other":
				return t("failOther");
			case "old":
				return t("failOld", failure.detail);
			case "models":
				return failure.detail === "" ? t("failNoModels") : t("failModels", failure.detail);
		}
	};
}
