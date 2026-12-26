// pi-mnemos curation (Phase 2): dumb dedup analysis for /mnemos-dedup.
// Exact dupes by hash; near dupes by token overlap. No LLM, no auto-merge —
// the report suggests which entry to keep (curated tier or newer) and which
// to forget via /mnemos-forget <id>.
import { tokenSet, overlap } from "./extract.ts";
import type { StoreEntry } from "./store.ts";

export interface DupeGroup {
  hash: string;
  entries: StoreEntry[];
}

export function findExactDupes(entries: StoreEntry[]): DupeGroup[] {
  const byHash = new Map<string, StoreEntry[]>();
  for (const e of entries) {
    const list = byHash.get(e.hash) ?? [];
    list.push(e);
    byHash.set(e.hash, list);
  }
  return [...byHash.values()]
    .filter((list) => list.length > 1)
    .map((entries) => ({ hash: entries[0].hash, entries }));
}

export interface NearDupe {
  a: StoreEntry;
  b: StoreEntry;
  score: number;
}

export function findNearDupes(
  entries: StoreEntry[],
  threshold = 0.75,
  maxPairs = 30,
  maxEntries = 1500,
): NearDupe[] {
  const capped = entries.slice(0, maxEntries);
  const prepared = capped.map((e) => ({ entry: e, tokens: tokenSet(e.text) }));
  const pairs: NearDupe[] = [];
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      const a = prepared[i];
      const b = prepared[j];
      if (a.entry.hash === b.entry.hash) continue; // exact dupes reported separately
      const score = overlap(a.tokens, b.tokens);
      if (score >= threshold) pairs.push({ a: a.entry, b: b.entry, score });
    }
  }
  pairs.sort((x, y) => y.score - x.score);
  return pairs.slice(0, maxPairs);
}

/** Suggestion for a near-dupe pair: keep the MEMORY.md entry or the newer one. */
export function suggestKeep(pair: NearDupe, memoryFile: string): StoreEntry {
  const aCurated = pair.a.file === memoryFile;
  const bCurated = pair.b.file === memoryFile;
  if (aCurated !== bCurated) return aCurated ? pair.a : pair.b;
  const aTs = pair.a.trailer?.ts ?? "";
  const bTs = pair.b.trailer?.ts ?? "";
  return bTs > aTs ? pair.b : pair.a;
}