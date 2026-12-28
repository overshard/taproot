#!/usr/bin/env bun
// Circular-citation check for a pi-research workspace:
//   bun check-dupes.ts <workspace-dir>
// Shingles every sources/*.md capture; near-identical texts = one origin.
// Prints origin groups (>1 file = circular citation) and the independent-origin
// count. The protocol runs this before calling claims corroborated.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { findDuplicateOrigins, stripCaptureHeader } from "./dedup.ts";

const ws = process.argv[2];
if (!ws) {
  console.error("usage: bun check-dupes.ts <workspace-dir>");
  process.exit(2);
}
const srcDir = join(ws, "sources");
let names: string[] = [];
try {
  names = (await readdir(srcDir)).filter((n) => n.endsWith(".md")).sort();
} catch {
  console.error(`no sources/ dir in ${ws}`);
  process.exit(1);
}
if (names.length === 0) {
  console.log("no captures yet");
  process.exit(0);
}
const files = [];
for (const n of names) {
  const text = stripCaptureHeader(await readFile(join(srcDir, n), "utf8"));
  files.push({ name: n, text });
}
const rep = findDuplicateOrigins(files);
console.log(`${files.length} captures -> ${rep.independentOrigins} independent origin(s)`);
const dupes = rep.groups.filter((g) => g.files.length > 1);
for (const g of dupes) {
  console.log(`\nORIGIN ${g.origin} (same source, ${g.files.length} files):`);
  for (const f of g.files) console.log(`  ${f}`);
}
for (const p of rep.pairs) {
  console.log(`  overlap ${p.score.toFixed(2)}: ${p.a} ~ ${p.b}`);
}
if (!dupes.length && files.length > 1) console.log("\nall captures independent");