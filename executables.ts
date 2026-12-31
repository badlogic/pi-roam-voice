// Written by scripts/pin-executables.mjs after a release: the speech server's files, as CI built and tried them, for a
// plugin installed from the source, which comes without `bin/`. Each is fetched once, after the voices' licence was
// accepted, and runs only when it is the very file named here.

import type { Download } from "./own-process.ts";

/** The `release` branch's commit they are in (v0.4.0, from 740e19090acafa1f8e25ea5f3463b07aad147cad). */
const COMMIT = "ea6b7d885279856f9c9d64038652a6e81fb9318c";

/** Their length and sha256, by their name (`executableName`). */
const FILES: Readonly<Record<string, Omit<Download, "url">>> = {
	"pi-speech-darwin-arm64": {
		size: 9_276_176,
		sha256: "5eee8ae32f708ac88fa39ccd476794b3b539e45f574f0671645423877349204e",
	},
	"pi-speech-darwin-x64": {
		size: 10_575_008,
		sha256: "76139023a4a47e6f6c2bf00eeb1956bd58ee39277194532f6c8eae95b9098e19",
	},
	"pi-speech-linux-arm64": {
		size: 9_377_400,
		sha256: "04a70ef88e705c830bbf2e478993925cdeda925664280010a53bf418beef3d64",
	},
	"pi-speech-linux-x64": {
		size: 11_585_704,
		sha256: "8a0d4839b6861bcb88c5003ca685688cb5f3b1d71d47a37882cf757d4b4d2670",
	},
	"pi-speech-windows-arm64.exe": {
		size: 10_158_592,
		sha256: "aaa18f947dae42e4e6ee238d50309151740a70beab52e7ad32e73143414006a3",
	},
	"pi-speech-windows-x64.exe": {
		size: 12_357_120,
		sha256: "2ef4f4f89ff026fe4bead7b1c99c2fdcdd2d965abcdab5b068d141e99ead1079",
	},
};

/** Where file `name` is fetched and what it must be; none for a system there is no file for. */
export function downloadOf(name: string): Download | undefined {
	const file = Object.hasOwn(FILES, name) ? FILES[name] : undefined;
	return file && { url: `https://raw.githubusercontent.com/badlogic/pi-roam-voice/${COMMIT}/bin/${name}`, ...file };
}
