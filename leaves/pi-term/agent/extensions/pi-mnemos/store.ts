// pi-mnemos store: storage layout, writeEntry() funnel, dedup, secret scan,
// provenance trailers, grep search, metrics. Pure node: builtins (no pi imports)
// so it is unit-testable standalone under bun.
import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";

export const STORE_ROOT =
  process.env.MNEMOS_STORE_ROOT || join(homedir(), ".pi", "agent", "mnemos");
export const MEMORY_MD = join(STORE_ROOT, "MEMORY.md");
export const DAILY_DIR = join(STORE_ROOT, "daily");
export const RECOVERY_DIR = join(STORE_ROOT, "recovery");
export const METRICS_JSONL = join(STORE_ROOT, "metrics.jsonl");
const LOCK_DIR = join(STORE_ROOT, ".memory.lock");

export type Kind = "preference" | "convention" | "decision" | "lesson" | "episode" | "finding";
export type Target = "daily" | "memory";
export type By = "agent" | "user" | "extractor";
export type Confidence = "high" | "med" | "low";

export const SECTIONS = ["Profile", "Conventions", "Decisions", "Lessons", "Findings", "Open Loops"] as const;

export const SECTION_FOR_KIND: Record<Exclude<Kind, "episode">, string> = {
  preference: "Profile",
  convention: "Conventions",
  decision: "Decisions",
  lesson: "Lessons",
  finding: "Findings",
};

export const VALID_SECTIONS = new Set([
  "Profile",
  "Conventions",
  "Decisions",
  "Lessons",
  "Findings",
  "Open Loops",
]);

const MEMORY_TEMPLATE = `# Mnemos Memory

Curated durable memory (pi-mnemos). Facts the agent learned, not rules (those live in AGENTS.md).
Superseded entries get struck through in place with a pointer to recovery/.

## Profile

## Conventions

## Decisions

## Lessons

## Findings

## Open Loops
`;

export function todayStr(d: Date = new Date()): string {
  return d.toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
}

export function dailyPath(d: Date = new Date()): string {
  return join(DAILY_DIR, `${todayStr(d)}.md`);
}

export async function ensureStore(): Promise<void> {
  await mkdir(DAILY_DIR, { recursive: true });
  await mkdir(RECOVERY_DIR, { recursive: true });
  try {
    await stat(MEMORY_MD);
  } catch {
    await writeFile(MEMORY_MD, MEMORY_TEMPLATE, "utf8");
    return;
  }
  // Migration: stores created before the Findings section need the heading
  // appended — ensureStore only writes the template on first creation. An
  // emptied (zero-byte) MEMORY.md migrates too: insertIntoSection handles the
  // empty-content case. Lock-free fast path; only the migration takes the lock.
  const content = await readFile(MEMORY_MD, "utf8").catch(() => "");
  if (!/^## Findings\s*$/m.test(content)) {
    await withMemoryLock(async () => {
      const cur = await readFile(MEMORY_MD, "utf8").catch(() => "");
      if (/^## Findings\s*$/m.test(cur)) return; // another writer got there first
      const next = insertIntoSection(cur, "Findings", "");
      const tmp = `${MEMORY_MD}.tmp.${randomBytes(4).toString("hex")}`;
      await writeFile(tmp, next, "utf8");
      await rename(tmp, MEMORY_MD);
    });
  }
}

// ---------- normalization / hashing ----------

const FENCE_MARKERS = /<\/?mnemos-(?:snapshot|data)>/gi;

export function normalizeTextFull(text: string): string {
  return text
    .replace(FENCE_MARKERS, "")
    .replace(/\s+/g, " ")
    .replace(/^[-*]\s*/, "")
    .trim();
}

export function normalizeText(text: string): string {
  return normalizeTextFull(text).slice(0, MAX_ENTRY_CHARS);
}

export const MAX_ENTRY_CHARS = 2000;

export function entryHash(text: string): string {
  return createHash("sha256").update(normalizeText(text).toLowerCase()).digest("hex").slice(0, 8);
}

// ---------- secret scan ----------

const SECRET_PATTERNS: [string, RegExp][] = [
  ["openai-style key", /\bsk-[A-Za-z0-9_-]{16,}/],
  ["github PAT", /\bghp_[A-Za-z0-9]{20,}/],
  ["github PAT (fine)", /\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ["aws access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["slack token", /\bxox[bp]-[A-Za-z0-9-]{10,}/],
  ["bearer token", /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["private key", /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----/],
  ["generic api key", /\bapi[_-]?key\s*[=:]\s*["']?[A-Za-z0-9+/_=-]{8,}/i],
  // A sentence like "the password is stored in pass" is fine, a value isn't.
  ["password", /\b(?:password|passwd|passphrase|passcode)\b["']?\s*(?:[:=]|\bis\b:?)\s*["']?(?!(?:in|on|at|stored|kept|saved|managed|not|the|a|an|my|your|set|generated|required|needed|wrong|unknown|always|never|only|too|no|still|handled|used|for|from|under)\b)[^\s"']{4,}/i],
];

export function scanSecrets(text: string): string | null {
  for (const [name, re] of SECRET_PATTERNS) {
    if (re.test(text)) return name;
  }
  return null;
}

// ---------- provenance trailers ----------

export interface Trailer {
  id: string;
  src: string;
  ts: string;
  by: By;
  kind: Kind;
  hash: string;
  /** Source link (URL or research workspace path). pi-research provenance;
   *  distinct from src=, which stays the session id for /mnemos-forget --src. */
  ref?: string;
  conf?: Confidence;
}

// ref=/conf= are optional trailing fields: old trailers (no ref/conf) must
// keep parsing, and new ones carry them before the closing -->.
const TRAILER_RE =
  /<!-- mem id=(\w+) src=(\S+) ts=(\S+) by=(\w+) kind=(\w+) hash=(\w+)(?: ref=(\S+))?(?: conf=(\w+))? -->/;

/** Superseded entries are struck through in place; they are dead and must
 *  not count as live entries (dedup, /mnemos counts, snapshots, restore). */
export const STRUCK_RE = /^- ~~.*~~ \(superseded by/;

export function parseTrailer(line: string): Trailer | null {
  const m = line.match(TRAILER_RE);
  if (!m) return null;
  return {
    id: m[1],
    src: m[2],
    ts: m[3],
    by: m[4] as By,
    kind: m[5] as Kind,
    hash: m[6],
    ...(m[7] ? { ref: m[7] } : {}),
    ...(m[8] ? { conf: m[8] as Confidence } : {}),
  };
}

function formatTrailer(t: Trailer): string {
  const ref = t.ref ? ` ref=${t.ref}` : "";
  const conf = t.conf ? ` conf=${t.conf}` : "";
  return `<!-- mem id=${t.id} src=${t.src} ts=${t.ts} by=${t.by} kind=${t.kind} hash=${t.hash}${ref}${conf} -->`;
}

// ---------- cross-process lock for the curated tier ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Holders heartbeat the lock dir, so the stale threshold only fires on truly
// crashed holders; waiters outlast the stale window, so a crashed lock
// self-heals (steal) instead of erroring every write until it ages out.
const LOCK_STALE_MS = 15_000;
const LOCK_HEARTBEAT_MS = 2_000;
const LOCK_WAIT_MS = 20_000;

async function withMemoryLock<T>(fn: () => Promise<T>): Promise<T> {
  await mkdir(STORE_ROOT, { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await mkdir(LOCK_DIR);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const st = await stat(LOCK_DIR).catch(() => null);
      if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        await rm(LOCK_DIR, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error("mnemos: memory lock timeout");
      await sleep(50);
    }
  }
  const heartbeat = setInterval(() => {
    void utimes(LOCK_DIR, new Date(), new Date()).catch(() => {});
  }, LOCK_HEARTBEAT_MS);
  try {
    return await fn();
  } finally {
    clearInterval(heartbeat);
    await rm(LOCK_DIR, { recursive: true, force: true });
  }
}

// ---------- MEMORY.md section editing ----------

function sectionBounds(content: string, section: string): { start: number; end: number } | null {
  const heading = new RegExp(`^## ${section}\\s*$`, "m");
  const m = content.match(heading);
  if (!m || m.index == null) return null;
  const start = m.index + m[0].length;
  const rest = content.slice(start);
  const next = rest.search(/^\n?## /m);
  const end = next === -1 ? content.length : start + next;
  return { start, end };
}

export function insertIntoSection(content: string, section: string, line: string): string {
  const bounds = sectionBounds(content, section);
  if (!bounds) {
    // Missing heading: slot the section in at its canonical position instead
    // of appending after Open Loops and scrambling section order.
    const order = (SECTIONS as readonly string[]).indexOf(section);
    let anchor: number | null = null;
    if (order !== -1) {
      for (const s of SECTIONS) {
        if ((SECTIONS as readonly string[]).indexOf(s) <= order) continue;
        const m = content.match(new RegExp(`^## ${s}\\s*$`, "m"));
        if (m?.index != null) {
          anchor = m.index;
          break;
        }
      }
    }
    const trimmed = content.replace(/\n*$/, "");
    if (anchor == null) return `${trimmed}\n\n## ${section}\n${line}\n`;
    const before = content.slice(0, anchor).replace(/\n*$/, "");
    const after = content.slice(anchor);
    return `${before}\n\n## ${section}\n${line}\n\n${after}`;
  }
  const before = content.slice(0, bounds.end).replace(/\n*$/, "");
  const after = content.slice(bounds.end);
  return `${before}\n${line}\n${after}`;
}

export function capOpenLoopsWithDropped(content: string, max = 10): { content: string; dropped: string[] } {
  const bounds = sectionBounds(content, "Open Loops");
  if (!bounds) return { content, dropped: [] };
  const body = content.slice(bounds.start, bounds.end);
  const lines = body.split("\n");
  const itemIdx: number[] = [];
  lines.forEach((l, i) => {
    // Struck-through loops are dead: don't let them eat the live-item budget.
    if (/^\s*[-*]\s/.test(l) && !STRUCK_RE.test(l.trim())) itemIdx.push(i);
  });
  if (itemIdx.length <= max) return { content, dropped: [] };
  const drop = new Set(itemIdx.slice(0, itemIdx.length - max));
  const dropped = lines.filter((_, i) => drop.has(i));
  const kept = lines.filter((_, i) => !drop.has(i));
  return {
    content: content.slice(0, bounds.start) + kept.join("\n") + content.slice(bounds.end),
    dropped,
  };
}

export function capOpenLoops(content: string, max = 10): string {
  return capOpenLoopsWithDropped(content, max).content;
}

export function extractSection(content: string, section: string): string {
  const bounds = sectionBounds(content, section);
  if (!bounds) return "";
  return content.slice(bounds.start, bounds.end).trim();
}

/** Caller must hold the memory lock: writeEntry takes it once around
 *  dedup-check + write so the check-then-act cannot race. */
async function writeMemoryLineLocked(line: string, section: string): Promise<string> {
  await ensureStore();
  let content = await readFile(MEMORY_MD, "utf8").catch(() => MEMORY_TEMPLATE);
  content = insertIntoSection(content, section, line);
  if (section === "Open Loops") {
    // Capped-out loops are tombstoned to recovery/ so nothing is silently lost.
    const capped = capOpenLoopsWithDropped(content, 10);
    content = capped.content;
    for (const droppedLine of capped.dropped) {
      const trailer = parseTrailer(droppedLine);
      await recoveryAppend({
        ts: new Date().toISOString(),
        action: "cap-dropped",
        reason: "Open Loops capped at 10",
        file: MEMORY_MD,
        line: droppedLine,
        section: "Open Loops",
        text: normalizeText(droppedLine.replace(TRAILER_RE, "").replace(/^[-*]\s*/, "")),
        trailer,
      });
    }
  }
  const tmp = `${MEMORY_MD}.tmp.${randomBytes(4).toString("hex")}`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, MEMORY_MD);
  return MEMORY_MD;
}

// ---------- entry enumeration (dedup + stems + search) ----------

export interface StoreEntry {
  file: string;
  line: string; // full raw line incl. trailer
  text: string; // entry text without trailer/bullet
  trailer: Trailer | null;
  hash: string;
}

async function listDailyFiles(): Promise<string[]> {
  let names: string[] = [];
  try {
    names = await readdir(DAILY_DIR);
  } catch {
    return [];
  }
  return names
    .filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
    .sort()
    .reverse()
    .map((n) => join(DAILY_DIR, n));
}

export async function allEntries(): Promise<StoreEntry[]> {
  const out: StoreEntry[] = [];
  const files = [MEMORY_MD, ...(await listDailyFiles())];
  for (const file of files) {
    let content: string;
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }
    for (const line of content.split("\n")) {
      if (!line.startsWith("- ")) continue;
      if (STRUCK_RE.test(line)) continue; // superseded zombies are not live entries
      const trailer = parseTrailer(line);
      const text = normalizeText(line.replace(TRAILER_RE, "").replace(/^-\s*/, ""));
      if (!text) continue;
      out.push({
        file,
        line,
        text,
        trailer,
        hash: trailer?.hash ?? entryHash(text),
      });
    }
  }
  return out;
}

export async function findByHash(hash: string): Promise<StoreEntry | null> {
  const entries = await allEntries();
  // Match the trailer hash or the CURRENT text hash: hand-edited lines carry
  // stale trailer hashes, and dedup must still recognize them by text.
  return entries.find((e) => e.hash === hash || entryHash(e.text) === hash) ?? null;
}

// ---------- the write funnel ----------

export interface WriteOptions {
  text: string;
  kind: Kind;
  target: Target;
  by: By;
  sessionId: string;
  /** Optional MEMORY.md section override (e.g. "Open Loops"); target=memory only. */
  section?: string;
  /** Provenance source link (URL or workspace path) -> ref= trailer. */
  ref?: string;
  /** Confidence in the fact -> conf= trailer (pi-research handoffs). */
  conf?: Confidence;
}

export interface WriteResult {
  status: "saved" | "duplicate";
  id: string;
  hash: string;
  path: string;
  section?: string;
  /** Set when a daily-resident duplicate was promoted into the curated tier. */
  promotedFrom?: string;
  /** True when the input exceeded MAX_ENTRY_CHARS and was cut. */
  truncated: boolean;
}

/**
 * The single funnel every writer goes through (tool, extractor, compaction
 * handoff): secret scan (block on hit) -> fence strip -> normalize -> hash
 * dedup -> provenance trailer -> append (daily, O_APPEND complete entry) or
 * section insert (MEMORY.md, lockfile + atomic whole-file publish).
 */
export async function writeEntry(o: WriteOptions): Promise<WriteResult> {
  const full = normalizeTextFull(o.text);
  const text = full.slice(0, MAX_ENTRY_CHARS);
  if (!text) throw new Error("mnemos: empty entry");
  const truncated = full.length > text.length;
  // Scan the FULL text before truncation: a secret straddling the cut would
  // otherwise land in the store partially and unscanned.
  const secret = scanSecrets(full);
  if (secret) throw new Error(`mnemos: blocked secret-like content (${secret})`);
  if (o.conf && !["high", "med", "low"].includes(o.conf)) {
    throw new Error(`mnemos: invalid confidence ${o.conf} (expected high|med|low)`);
  }
  await ensureStore();
  const hash = entryHash(text);
  const trailer: Trailer = {
    id: randomBytes(3).toString("hex"),
    src: o.sessionId.slice(0, 8) || "unknown",
    ts: new Date().toISOString(),
    by: o.by,
    kind: o.kind,
    hash,
    // ref values with whitespace would break the line-based trailer regex; %20
    // keeps them single-token and parseable.
    ...(o.ref ? { ref: o.ref.replace(/\s+/g, "%20") } : {}),
    ...(o.conf ? { conf: o.conf } : {}),
  };
  const line = `- ${text} ${formatTrailer(trailer)}`;
  if (o.target === "memory") {
    const section = o.section ?? (o.kind !== "episode" ? SECTION_FOR_KIND[o.kind] : undefined);
    // No silent demotion to daily: the caller asked for the curated tier.
    if (!section) throw new Error("mnemos: target=memory with kind=episode needs an explicit section (e.g. Open Loops)");
    if (!VALID_SECTIONS.has(section)) throw new Error(`mnemos: unknown section ${section}`);
    let result: WriteResult;
    // Dedup INSIDE the lock: a check-then-act outside it let concurrent
    // writers (tool vs. fire-and-forget extractor) both miss and append copies.
    await withMemoryLock(async () => {
      const existing = await findByHash(hash);
      if (existing && existing.file === MEMORY_MD) {
        result = { status: "duplicate", id: existing.trailer?.id ?? "?", hash, path: existing.file, section, truncated: false };
        return;
      }
      // No live curated-tier copy: write one. A duplicate that only lives in
      // daily/ is promoted here instead of no-oping, so target=memory never
      // starves behind extractor captures.
      const path = await writeMemoryLineLocked(line, section);
      result = {
        status: "saved",
        id: trailer.id,
        hash,
        path,
        section,
        truncated,
        ...(existing ? { promotedFrom: existing.file } : {}),
      };
    });
    return result!;
  }
  const path = dailyPath();
  // Locked like every other daily mutation: removeEntryLine/supersede/restore
  // rewrite the whole file, and an append landing mid-rewrite is lost.
  let result: WriteResult;
  await withMemoryLock(async () => {
    const existing = await findByHash(hash);
    if (existing) {
      result = { status: "duplicate", id: existing.trailer?.id ?? "?", hash, path: existing.file, truncated: false };
      return;
    }
    await appendFile(path, `${line}\n`, "utf8");
    result = { status: "saved", id: trailer.id, hash, path, truncated };
  });
  return result!;
}

// ---------- removal (Phase 2: /mnemos-forget) ----------

/** Remove one entry line from its file. Both tiers take the store lock: the
 *  daily whole-file rewrite races concurrent O_APPEND writers otherwise. */
export async function removeEntryLine(entry: StoreEntry): Promise<void> {
  await withMemoryLock(async () => {
    const content = await readFile(entry.file, "utf8").catch(() => "");
    const next = content.split("\n").filter((l) => l !== entry.line).join("\n");
    if (entry.file === MEMORY_MD) {
      const tmp = `${MEMORY_MD}.tmp.${randomBytes(4).toString("hex")}`;
      await writeFile(tmp, next, "utf8");
      await rename(tmp, MEMORY_MD);
    } else {
      await writeFile(entry.file, next, "utf8");
    }
  });
}

const RECOVERY_JSONL = join(RECOVERY_DIR, "forgotten.jsonl");

/** Which MEMORY.md section a line currently lives in (for restore tombstones). */
export function sectionAtLine(content: string, line: string): string | null {
  let current: string | null = null;
  for (const l of content.split("\n")) {
    const m = l.match(/^## (.+?)\s*$/);
    if (m) current = m[1];
    if (l === line) return current;
  }
  return null;
}

/** Strike an old MEMORY.md/daily line through in place, pointing at its successor. */
export async function supersedeEntry(old: StoreEntry, newId: string): Promise<void> {
  const trailerIdx = old.line.lastIndexOf("<!--");
  const body = trailerIdx === -1 ? old.line.replace(/^-\s*/, "") : old.line.slice(2, trailerIdx).trim();
  const trailer = trailerIdx === -1 ? "" : old.line.slice(trailerIdx);
  const struck = `- ~~${body}~~ (superseded by ${newId}; tombstone in recovery/forgotten.jsonl) ${trailer}`.trimEnd();
  const replaceLine = (content: string): string =>
    content.split("\n").map((l) => (l === old.line ? struck : l)).join("\n");
  if (old.file === MEMORY_MD) {
    await withMemoryLock(async () => {
      const content = await readFile(MEMORY_MD, "utf8").catch(() => "");
      const tmp = `${MEMORY_MD}.tmp.${randomBytes(4).toString("hex")}`;
      await writeFile(tmp, replaceLine(content), "utf8");
      await rename(tmp, MEMORY_MD);
    });
    return;
  }
  await withMemoryLock(async () => {
    const content = await readFile(old.file, "utf8").catch(() => "");
    await writeFile(old.file, replaceLine(content), "utf8");
  });
}

/** Re-append a forgotten entry to its original file (section-aware for MEMORY.md).
 *  If the entry was superseded (struck through in place), un-strike it instead.
 *  Returns "duplicate" when a live copy already exists (e.g. re-saved after
 *  forgetting) and nothing was written. */
export async function restoreEntry(record: {
  file: string;
  line: string;
  section?: string | null;
}): Promise<"restored" | "duplicate"> {
  await ensureStore();
  const trailerIdx = record.line.lastIndexOf("<!--");
  const body = trailerIdx === -1 ? record.line.replace(/^-\s*/, "") : record.line.slice(2, trailerIdx).trim();
  const struckPrefix = `- ~~${body}~~ `;
  const recTrailer = parseTrailer(record.line);
  const recHash = recTrailer?.hash ?? entryHash(body);
  const live = await allEntries();
  if (live.some((e) => e.hash === recHash || (recTrailer && e.trailer?.id === recTrailer.id))) {
    return "duplicate";
  }
  const unStrike = (content: string): string | null => {
    const lines = content.split("\n");
    const idx = lines.findIndex((l) => l.startsWith(struckPrefix));
    if (idx === -1) return null;
    lines[idx] = record.line;
    return lines.join("\n");
  };
  if (record.file === MEMORY_MD) {
    await withMemoryLock(async () => {
      const content = await readFile(MEMORY_MD, "utf8").catch(() => "");
      const unstruck = unStrike(content);
      const next = unstruck ?? insertIntoSection(content, record.section ?? "Open Loops", record.line);
      const tmp = `${MEMORY_MD}.tmp.${randomBytes(4).toString("hex")}`;
      await writeFile(tmp, next, "utf8");
      await rename(tmp, MEMORY_MD);
    });
    return "restored";
  }
  await withMemoryLock(async () => {
    const content = await readFile(record.file, "utf8").catch(() => "");
    const unstruck = unStrike(content);
    if (unstruck !== null) {
      await writeFile(record.file, unstruck, "utf8");
      return;
    }
    await appendFile(record.file, `${record.line}\n`, "utf8");
  });
  return "restored";
}

/** Append a tombstone so forgotten entries are restorable. */
export async function recoveryAppend(record: Record<string, unknown>): Promise<void> {
  await mkdir(RECOVERY_DIR, { recursive: true });
  await appendFile(RECOVERY_JSONL, `${JSON.stringify(record)}\n`, "utf8");
}

export async function recoveryCount(): Promise<number> {
  try {
    const content = await readFile(RECOVERY_JSONL, "utf8");
    return content.trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

// ---------- search (grep-based in Phase 1; FTS5 lands in Phase 2) ----------

export interface SearchHit extends StoreEntry {
  score: number;
}

export async function searchStore(query: string, limit = 10): Promise<SearchHit[]> {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1);
  if (tokens.length === 0) return [];
  const entries = await allEntries();
  const hits: SearchHit[] = [];
  for (const e of entries) {
    const hay = e.text.toLowerCase();
    const matched = tokens.filter((t) => hay.includes(t)).length;
    if (matched === 0) continue;
    // Prefer full-token matches; tie-break toward MEMORY.md and newer dailies.
    const fileBonus = e.file === MEMORY_MD ? 0.5 : 0;
    const score = matched / tokens.length + fileBonus;
    if (score >= 0.5) hits.push({ ...e, score });
  }
  hits.sort((a, b) => b.score - a.score || (a.file < b.file ? 1 : -1));
  return hits.slice(0, limit);
}

// ---------- metrics ----------

export async function metrics(event: string, data: Record<string, unknown> = {}): Promise<void> {
  try {
    await mkdir(STORE_ROOT, { recursive: true });
    await appendFile(
      METRICS_JSONL,
      `${JSON.stringify({ ts: new Date().toISOString(), event, ...data })}\n`,
      "utf8",
    );
  } catch {
    // metrics must never break the loop
  }
}

export async function metricsSummary(maxLines = 500): Promise<Record<string, number>> {
  try {
    const content = await readFile(METRICS_JSONL, "utf8");
    const lines = content.trim().split("\n").slice(-maxLines);
    const counts: Record<string, number> = {};
    for (const l of lines) {
      try {
        const ev = (JSON.parse(l).event as string) ?? "unknown";
        counts[ev] = (counts[ev] ?? 0) + 1;
      } catch {
        // skip malformed
      }
    }
    return counts;
  } catch {
    return {};
  }
}