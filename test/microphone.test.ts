import assert from "node:assert/strict";
import { it } from "node:test";
import { observeMicrophone } from "../voice/microphone.ts";

type Handler = (event: { isActivating?: unknown }) => void;

it("observes explicit capture states without requesting microphone access", (t) => {
	const changes: boolean[] = [];
	let registered: Handler | null = null;
	const actions: string[] = [];
	const session = {
		setMicrophoneActive: t.mock.fn(),
		setActionHandler(action: string, handler: Handler | null) {
			actions.push(action);
			registered = handler;
		},
	};
	Object.defineProperty(navigator, "mediaSession", { value: session, configurable: true });
	t.after(() => {
		Reflect.deleteProperty(navigator, "mediaSession");
	});
	const stop = observeMicrophone((muted) => changes.push(muted));
	assert.ok(stop);
	const current = (): Handler | null => registered;
	const send = current();
	assert.ok(send);
	const other: boolean[] = [];
	const leave = observeMicrophone((muted) => other.push(muted));
	assert.ok(leave);
	send({});
	send({ isActivating: "false" });
	send({ isActivating: false });
	leave();
	send({ isActivating: true });
	assert.deepEqual(other, [true]);
	stop();
	stop();
	const restart = observeMicrophone((muted) => changes.push(muted));
	assert.ok(restart);
	send({ isActivating: false });
	restart();
	assert.equal(current(), null);
	assert.deepEqual(actions, Array(4).fill("togglemicrophone"));
	assert.deepEqual(changes, [true, false]);
	assert.equal(session.setMicrophoneActive.mock.callCount(), 0);
});

it("leaves Voice usable when the browser rejects microphone controls", (t) => {
	const session = {
		setMicrophoneActive() {},
		setActionHandler() {
			throw new TypeError();
		},
	};
	Object.defineProperty(navigator, "mediaSession", { value: session, configurable: true });
	t.after(() => {
		Reflect.deleteProperty(navigator, "mediaSession");
	});
	assert.equal(
		observeMicrophone(() => assert.fail()),
		undefined,
	);
});
