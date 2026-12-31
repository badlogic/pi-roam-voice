import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function compare(t, before, after) {
	const dir = mkdtempSync(join(tmpdir(), "transcripts-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const files = [before, after].map((rows, i) => {
		const file = join(dir, `${i}.jsonl`);
		writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n"));
		return file;
	});
	const script = fileURLToPath(new URL("../scripts/compare-transcripts.mjs", import.meta.url));
	return spawnSync(process.execPath, [script, ...files], { encoding: "utf8" });
}

const a = { id: "a", reference: "Été!", hypothesis: "e\u0301té" };
const b = { id: "b", reference: "東京", hypothesis: "" };

test("pairs by id and reports a loss even when the average improves", (t) => {
	const result = compare(
		t,
		[a, b],
		[
			{ ...b, hypothesis: "東京" },
			{ ...a, hypothesis: "étéx" },
		],
	);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(result.stdout), {
		count: 2,
		meanCerBefore: 0.5,
		meanCerAfter: 1 / 6,
		better: ["b"],
		worse: ["a"],
	});
});

test("does not silently drop, duplicate or relabel a take", (t) => {
	for (const rows of [[a], [a, a], [a, { ...b, id: "c" }], [a, { ...b, reference: "京" }]]) {
		const result = compare(t, [a, b], rows);
		assert.equal(result.status, 1);
		assert.equal(result.stdout, "");
	}
});
