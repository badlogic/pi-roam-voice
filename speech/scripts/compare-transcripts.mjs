// Quantized builds can give different takes. Compare what the same recognizer heard, not the samples.
import { readFileSync } from "node:fs";

function characters(text) {
	return Array.from(
		text
			.normalize("NFKC")
			.toLowerCase()
			.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
			.trim(),
	);
}

// Levenshtein distance, one row at a time. Count Unicode code points, not UTF-16 units.
function errors(expected, heard) {
	const row = Array.from({ length: expected.length + 1 }, (_, i) => i);
	for (const character of heard) {
		let diagonal = row[0]++;
		for (let i = 1; i < row.length; i++) {
			const above = row[i];
			row[i] = Math.min(above + 1, row[i - 1] + 1, diagonal + Number(character !== expected[i - 1]));
			diagonal = above;
		}
	}
	return row[expected.length];
}

function read(file) {
	const rows = new Map();
	for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
		if (!line.trim()) continue;
		const { id, reference, hypothesis } = JSON.parse(line);
		if (typeof id !== "string" || !id.trim() || typeof reference !== "string" || typeof hypothesis !== "string") {
			throw new Error(`${file}:${index + 1}: expected id, reference and hypothesis strings`);
		}
		if (rows.has(id)) throw new Error(`${file}: duplicate id ${id}`);
		const expected = characters(reference);
		if (!expected.length) throw new Error(`${file}: empty reference for ${id}`);
		rows.set(id, { reference, rate: errors(expected, characters(hypothesis)) / expected.length });
	}
	if (!rows.size) throw new Error(`${file}: no transcripts`);
	return rows;
}

const [before, after, extra] = process.argv.slice(2);
if (!after || extra !== undefined) throw new Error("usage: compare-transcripts.mjs before.jsonl after.jsonl");
const baseline = read(before);
const candidate = read(after);
if (baseline.size !== candidate.size) throw new Error("different numbers of transcripts");
const better = [];
const worse = [];
let from = 0;
let to = 0;
for (const [id, previous] of baseline) {
	const next = candidate.get(id);
	if (!next || next.reference !== previous.reference) throw new Error(`missing id or changed reference: ${id}`);
	from += previous.rate;
	to += next.rate;
	if (next.rate < previous.rate) better.push(id);
	if (next.rate > previous.rate) worse.push(id);
}
const count = baseline.size;
console.log(JSON.stringify({ count, meanCerBefore: from / count, meanCerAfter: to / count, better, worse }));
