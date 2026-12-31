// Written by scripts/pin-executables.mjs after a release: the speech server's files, as CI built and tried them, for a
// plugin installed from the source, which comes without `bin/`. Each is fetched once, after the voices' licence was
// accepted, and runs only when it is the very file named here.

import type { Download } from "./own-process.ts";

/** The `release` branch's commit they are in (v0.3.0, from 3cde5c61515c7531ff62564ed9aa4a8c28c6a76e). */
const COMMIT = "4870f0da240867389c75d41199d724e07afa17cf";

/** Their length and sha256, by their name (`executableName`). */
const FILES: Readonly<Record<string, Omit<Download, "url">>> = {
	"pi-speech-darwin-arm64": {
		size: 7_795_968,
		sha256: "2e5ad17fb23c00e6ae9d9ff9fba003376b2788fb70b44d50ab5d5710e48b628b",
	},
	"pi-speech-darwin-x64": {
		size: 9_053_136,
		sha256: "58e374891e5501bb297b5169cf018222585c25750b4224e332a46b16b7a50e78",
	},
	"pi-speech-linux-arm64": {
		size: 7_869_968,
		sha256: "642a936774fd908316d8a21fe2aa04d42859122f26d92b07a5d76455a075cd16",
	},
	"pi-speech-linux-x64": {
		size: 10_025_032,
		sha256: "a41229f196fdde76c04d75d58d0c3d2d38ddeafd22b88551bc6fd4bf0061e103",
	},
	"pi-speech-windows-arm64.exe": {
		size: 8_557_056,
		sha256: "98b1ef4f3a673d47a263c7dcdcda57114b15872f47cb3385bf15f41cba15d2b8",
	},
	"pi-speech-windows-x64.exe": {
		size: 10_637_312,
		sha256: "51f41a0030f43110d5033bdf7a30e6507330cfec9a0a275ce2b4182ee103d623",
	},
};

/** Where file `name` is fetched and what it must be; none for a system there is no file for. */
export function downloadOf(name: string): Download | undefined {
	const file = Object.hasOwn(FILES, name) ? FILES[name] : undefined;
	return file && { url: `https://raw.githubusercontent.com/badlogic/pi-roam-voice/${COMMIT}/bin/${name}`, ...file };
}
