// The microphone, drawn here (Pi Roam's icon set has none): plain and struck through, in the text's colour, sized as
// the kit's icons (1.25em).

/** A microphone. */
export function MicIcon() {
	return <Mic muted={false} />;
}

/** A microphone struck through: muted. */
export function MicOffIcon() {
	return <Mic muted />;
}

function Mic({ muted }: { readonly muted: boolean }) {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			height="1.25em"
			stroke="currentColor"
			strokeWidth="2"
			viewBox="0 0 24 24"
			width="1.25em"
		>
			<rect height="11" rx="3" width="6" x="9" y="3" />
			<path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
			{muted ? <path d="M4 3l16 18" strokeLinecap="round" /> : null}
		</svg>
	);
}
