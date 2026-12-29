import assert from "node:assert/strict";
import { it } from "node:test";
import { requestDuplex } from "../voice/duplex.ts";

it("releases duplex without undoing a later choice", () => {
	const session = { type: "auto" };
	const restore = requestDuplex(session);
	assert.ok(restore);
	assert.equal(session.type, "play-and-record");
	assert.equal(requestDuplex(session), undefined);
	restore();
	assert.equal(session.type, "auto");
	const release = requestDuplex(session);
	assert.ok(release);
	session.type = "playback";
	release();
	assert.equal(session.type, "playback");
});

it("leaves an interrupted session, an explicit mode and a read-only session alone", () => {
	for (const session of [
		{ type: "auto", state: "interrupted" },
		{ type: "playback" },
		Object.freeze({ type: "auto" }),
	]) {
		const before = session.type;
		assert.equal(requestDuplex(session), undefined);
		assert.equal(session.type, before);
	}
});

it("skips duplex when the browser lacks audioSession or refuses access", (t) => {
	assert.equal(requestDuplex(), undefined);
	Object.defineProperty(navigator, "audioSession", {
		configurable: true,
		get() {
			throw new Error("Access denied");
		},
	});
	t.after(() => {
		Reflect.deleteProperty(navigator, "audioSession");
	});
	assert.equal(requestDuplex(), undefined);
});
