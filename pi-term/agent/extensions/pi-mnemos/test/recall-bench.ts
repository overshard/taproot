// pi-mnemos recall bench: does FTS5 (porter-tokenized) actually retrieve
// paraphrases, or only lexical matches? This is the Phase 3 gate evidence:
// sqlite-vec embeddings are justified iff paraphrase recall measurably hurts.
// Run: bun test/recall-bench.ts  (uses an isolated temp store)
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const STORE = await mkdtemp(join(tmpdir(), "mnemos-bench-"));
process.env.MNEMOS_STORE_ROOT = STORE;

const { writeEntry, allEntries, searchStore } = await import("../store.ts");
const { MemoryIndex } = await import("../fts.ts");

// [stored fact, paraphrased query] — zero lexical overlap where noted.
const PAIRS: [string, string][] = [
  ["User prefers concise answers without preamble", "keep replies short and to the point"],
  ["Never use bare pip, always uv for Python deps", "use uv for python dependencies"],
  ["Scratch projects live in /tmp", "experimental work goes in the tmp directory"],
  ["User runs pi inside tmux session ai", "the tmux session named ai hosts the agent"],
  ["Prefer bun for TypeScript extensions", "extensions are written in bun instead of node"],
  ["The deploy script requires sudo", "root privileges are needed to run the installer"],
  ["Client Acme handoffs happen every Tuesday", "weekly sync with Acme is on Tuesdays"],
  ["User is left-handed", "dominant hand is the left one"],
  ["Office is in Berlin", "workplace located in the German capital"],
  ["Database password rotates monthly", "credentials for the db change every month"],
  ["Staging env runs Ubuntu 24.04", "the pre-prod box is ubuntu noble"],
  ["User dislikes verbose log output", "quiet logs preferred over chatty ones"],
  ["CI pipeline uses GitHub Actions", "the build farm runs on actions"],
  ["User's native language is German", "German is the user's first language"],
  ["Avoid force-pushing to shared branches", "never rewrite public history on the team remote"],
];

async function main() {
  for (const [fact] of PAIRS) {
    await writeEntry({ text: fact, kind: "episode", target: "daily", by: "agent", sessionId: "bench" });
  }
  const idx = new MemoryIndex();
  idx.open();
  idx.markDirty();
  await idx.ensureFresh();

  let ftsHits = 0;
  let grepHits = 0;
  const misses: string[] = [];
  for (const [fact, query] of PAIRS) {
    const fts = idx.search(query, 3);
    const ftsOk = !!fts && fts.hits.some((h) => h.text === fact);
    const grep = await searchStore(query, 3);
    const grepOk = grep.some((h) => h.text === fact);
    if (ftsOk) ftsHits++;
    if (grepOk) grepHits++;
    if (!ftsOk) misses.push(`FTS miss: "${query}" vs "${fact}"`);
  }
  console.log(`pairs: ${PAIRS.length}`);
  console.log(`FTS5 top-3 recall: ${ftsHits}/${PAIRS.length} (${Math.round((ftsHits / PAIRS.length) * 100)}%)`);
  console.log(`grep  top-3 recall: ${grepHits}/${PAIRS.length} (${Math.round((grepHits / PAIRS.length) * 100)}%)`);
  for (const m of misses) console.log(m);
  idx.close();
  await rm(STORE, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});