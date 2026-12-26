// pi-mnemos FTS5 index (Phase 2). Lazy rebuild keyed on a store fingerprint
// (file mtime+size), so external edits via built-in read/edit tools are picked
// up without a dirty-flag protocol. Degrades to grep when sqlite/FTS5 is
// unavailable; health is surfaced at session_start and /mnemos.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DAILY_DIR, MEMORY_MD, STORE_ROOT, allEntries, type StoreEntry } from "./store.ts";

const DB_PATH = join(STORE_ROOT, "index.sqlite");

export interface IndexHit {
  text: string;
  file: string;
  id: string;
  kind: string;
  hash: string;
  rank: number;
}

const STOP_TOKENS = new Set([
  "the", "and", "for", "with", "are", "was", "were", "has", "have", "had", "its", "his",
  "her", "our", "your", "that", "this", "those", "these", "from", "into", "over", "about",
]);

/** Raw query tokens minus stopwords, unquoted (for coverage checks). */
export function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP_TOKENS.has(t))
    .map((t) => t.replace(/[^a-z0-9]/g, ""))
    .filter(Boolean);
}

function queryTokens(query: string): string[] {
  return queryWords(query).map((t) => `"${t.replace(/"/g, '""')}"`);
}

export class MemoryIndex {
  private db: DatabaseSync | null = null;
  private dirty = true;
  available = false;
  entryCount = 0;
  lastError: string | null = null;

  open(): boolean {
    try {
      this.db = new DatabaseSync(DB_PATH);
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS entries USING fts5(
          text, file UNINDEXED, id UNINDEXED, kind UNINDEXED, hash UNINDEXED,
          tokenize='porter unicode61'
        );
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
      `);
      this.available = true;
      this.lastError = null;
      return true;
    } catch (e) {
      this.available = false;
      this.lastError = (e as Error).message;
      this.db = null;
      return false;
    }
  }

  markDirty(): void {
    this.dirty = true;
  }

  private async fingerprint(): Promise<string> {
    let names: string[] = [];
    try {
      const { readdir } = await import("node:fs/promises");
      names = (await readdir(DAILY_DIR)).filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort();
    } catch {
      // no daily dir yet
    }
    // Content hash, not mtime+size: same-size swaps within the same
    // millisecond (constant under concurrent writes) made the old fingerprint
    // collide and the index go stale in both directions.
    const h = createHash("sha256");
    for (const f of [MEMORY_MD, ...names.map((n) => join(DAILY_DIR, n))]) {
      try {
        h.update(f).update(await readFile(f));
      } catch {
        h.update(f).update(":missing");
      }
    }
    return h.digest("hex").slice(0, 16);
  }

  /** Rebuild when dirty or when the store's fingerprint changed since last build. */
  async ensureFresh(): Promise<void> {
    if (!this.available || !this.db) return;
    try {
      const fp = await this.fingerprint();
      const row = this.db.prepare("SELECT value FROM meta WHERE key = 'fingerprint'").get() as
        | { value: string }
        | undefined;
      if (!this.dirty && row?.value === fp) return;
      await this.rebuild();
    } catch (e) {
      this.lastError = (e as Error).message;
    }
  }

  async rebuild(): Promise<number> {
    if (!this.db) return 0;
    const entries = await allEntries();
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM entries");
      const ins = this.db.prepare(
        "INSERT INTO entries (text, file, id, kind, hash) VALUES (?, ?, ?, ?, ?)",
      );
      for (const e of entries) {
        ins.run(e.text, e.file, e.trailer?.id ?? "", e.trailer?.kind ?? "episode", e.hash);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    this.db
      .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fingerprint', ?)")
      .run(await this.fingerprint());
    this.entryCount = entries.length;
    this.dirty = false;
    return entries.length;
  }

  /** FTS5 search: AND expression first (precision), OR fallback (recall).
   *  Returns null when the index is unavailable or the query has no tokens,
   *  so callers can fall back to grep; `mode` tells them whether results are
   *  partial-token (OR) matches. */
  search(
    query: string,
    limit = 10,
  ): { hits: IndexHit[]; mode: "and" | "or" } | null {
    if (!this.available || !this.db) return null;
    const tokens = queryTokens(query);
    if (tokens.length === 0) return null;
    const run = (expr: string): IndexHit[] =>
      this.db!
        .prepare(
          `SELECT text, file, id, kind, hash, bm25(entries) AS rank
           FROM entries WHERE entries MATCH ? ORDER BY rank LIMIT ?`,
        )
        .all(expr, limit) as IndexHit[];
    try {
      const and = run(tokens.join(" AND "));
      if (and.length > 0) return { hits: and, mode: "and" };
      return { hits: run(tokens.join(" OR ")), mode: "or" };
    } catch (e) {
      this.lastError = (e as Error).message;
      return null;
    }
  }

  /** OR-only search: recall-oriented, for supersede-candidate generation. */
  searchOR(query: string, limit = 10): IndexHit[] | null {
    if (!this.available || !this.db) return null;
    const tokens = queryTokens(query);
    if (tokens.length === 0) return null;
    try {
      return this.db
        .prepare(
          `SELECT text, file, id, kind, hash, bm25(entries) AS rank
           FROM entries WHERE entries MATCH ? ORDER BY rank LIMIT ?`,
        )
        .all(tokens.join(" OR "), limit) as IndexHit[];
    } catch (e) {
      this.lastError = (e as Error).message;
      return null;
    }
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      // already closed
    }
    this.db = null;
    this.available = false;
  }
}

export type { StoreEntry };