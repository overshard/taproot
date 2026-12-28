// pi-research workspace: pure node (no pi imports) so it is unit-testable
// standalone under bun. One folder per question under ~/research/:
//   question.md  sources/  notes/  index.json
// Also owns the ~/research/.active-run.json marker pi-mnemos reads for
// extractor gating during a run.
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

export const RESEARCH_ROOT = process.env.PI_RESEARCH_ROOT || join(homedir(), "research");
export const ACTIVE_RUN_FILE = process.env.PI_RESEARCH_ACTIVE_RUN || join(RESEARCH_ROOT, ".active-run.json");
/** A marker older than this is treated as stale (crashed session) and may be
 *  overwritten by a new /research instead of blocking it forever. */
export const ACTIVE_RUN_TTL_MS = 24 * 60 * 60 * 1000;

export type Tier = "quick" | "standard" | "deep";
export const TIERS: readonly Tier[] = ["quick", "standard", "deep"] as const;
export const TIER_TARGETS: Record<Tier, number> = { quick: 4, standard: 10, deep: 15 };

export interface ActiveRun {
  sid: string;
  workspace: string;
  started: string; // ISO timestamp
  pid?: number; // the pi process that owns the run
}

export interface SourceRef {
  id: number;
  file: string; // e.g. sources/001-example-com.md
  url: string;
  title: string;
  tier?: string; // T1..T4, filled by the agent during note-taking
  fetched?: string;
}

export type ClaimStatus = "single" | "corroborated" | "contested";
export type Confidence = "high" | "med" | "low";

/** An exact quote from a source that supports a claim, checked by verify.ts. */
export interface Evidence {
  source: number;
  quote: string;
}

export interface Claim {
  id: string;
  text: string;
  sources: number[]; // source ids this claim rests on
  status: ClaimStatus;
  confidence?: Confidence;
  evidence?: Evidence[];
}

export interface Contradiction {
  claim: string;
  sideA: string;
  sideB: string;
  sources: number[];
}

export interface RunIndex {
  question: string;
  tier: Tier;
  tierReason: string;
  created: string;
  depthRounds: number;
  sources: SourceRef[];
  claims: Claim[];
  contradictions: Contradiction[];
}

export function slugify(text: string, maxLen = 48): string {
  // Unicode-aware: CJK/accented research questions keep real slugs instead of
  // collapsing to "research".
  const slug = text
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return slug || "research";
}

export function dateStr(d: Date = new Date()): string {
  return d.toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
}

/** Auto-trigger: "research why is X" or "can you research X" starts a run without
 *  /research. Only the word research does it, since "look into" and
 *  "investigate" are mostly about code. Returns the question and deep flag, or
 *  null when the prompt isn't asking for research or has nothing to look up. */
export interface ResearchTrigger {
  question: string;
  deep: boolean;
}

const TRIGGER_RE = new RegExp(
  "^(?:(?:hey|hi|ok|okay|so|now|pi|please)[,\\s]+)*" +
    "(?:(?:can|could|would|will)\\s+you\\s+|(?:i\\s+(?:want|need)|i'd\\s+like|i\\s+would\\s+like)\\s+(?:you\\s+)?to\\s+|let'?s\\s+)?" +
    "(?:please\\s+)?(?:(?:do|run)\\s+(?:some\\s+)?)?(?:web\\s+)?" +
    "research(?![-\\w./])[:,\\s]*(?:(?:on|into|about)\\s+)?([\\s\\S]*)$",
  "i",
);
// "research folder cleanup" is about this extension, and "research this" has
// nothing to search for.
const NOT_A_QUESTION_RE =
  /^(?:(?:folder|directory|extension|plugin|command|trigger|workspace|runs?)\b|(?:this|that|it|them|more|again)(?:\s+\S+){0,2}$)/i;

export function parseResearchTrigger(prompt: string): ResearchTrigger | null {
  const m = TRIGGER_RE.exec(prompt.trim().replace(/\u2019/g, "'"));
  if (!m) return null;
  const rest = m[1]!.trim();
  const deep = /(^|\s)--deep(\s|$)/.test(rest);
  const question = rest
    .replace(/(^|\s)--deep(\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (question.split(" ").length < 2 || NOT_A_QUESTION_RE.test(question)) return null;
  return { question, deep };
}

/** Expand a leading ~ in user-supplied workspace args (~ and ~/x). */
export function expandTilde(p: string): string {
  return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}

export async function workspaceDirFor(question: string, d: Date = new Date()): Promise<string> {
  const base = join(RESEARCH_ROOT, `${dateStr(d)}-${slugify(question)}`);
  // Same-day repeat of the same question: -2, -3 ... instead of clobbering.
  for (let i = 0; i < 100; i++) {
    const cand = i === 0 ? base : `${base}-${i + 1}`;
    try {
      await stat(cand);
    } catch {
      return cand; // free
    }
  }
  return `${base}-${Date.now()}`; // practically unreachable
}

export async function createWorkspace(
  question: string,
  tier: Tier,
  tierReason: string,
  d: Date = new Date(),
): Promise<string> {
  const dir = await workspaceDirFor(question, d);
  await mkdir(join(dir, "sources"), { recursive: true });
  await mkdir(join(dir, "notes"), { recursive: true });
  const qmd = [
    "# Question",
    "",
    question,
    "",
    "## Run",
    `- date: ${dateStr(d)}`,
    `- tier: ${tier} (target ~${TIER_TARGETS[tier]} sources)`,
    `- tier reason: ${tierReason}`,
    "",
    "## Sub-questions",
    "",
    "(agent: fill in during the Plan step — 3-6 perspectives)",
    "",
  ].join("\n");
  await writeFile(join(dir, "question.md"), qmd, "utf8");
  const index: RunIndex = {
    question,
    tier,
    tierReason,
    created: new Date().toISOString(),
    depthRounds: 0,
    sources: [],
    claims: [],
    contradictions: [],
  };
  await writeIndex(dir, index);
  return dir;
}

export async function writeIndex(ws: string, index: RunIndex): Promise<void> {
  const file = join(ws, "index.json");
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(index, null, 2) + "\n", "utf8");
  await rename(tmp, file);
}

export type IndexRead = { ok: true; index: RunIndex } | { ok: false; error: string };

/** Hand-edited/agent-drifted index.json files use status vocabularies like
 *  "single-source" or "corroborated-direction-only". Normalize to the schema's
 *  three values. Only a plain "corroborated" counts as that, since a hedge or a
 *  "not" in front means it isn't. Anything unrecognized lands on "single". */
export function normalizeClaimStatus(s: unknown): ClaimStatus {
  if (s === "single" || s === "corroborated" || s === "contested") return s;
  const v = String(s ?? "").trim().toLowerCase();
  if (v === "corroborated") return "corroborated";
  if (/\b(contested|disputed|conflict)/.test(v)) return "contested";
  return "single";
}

/** Source ids drift to strings ("001") when the agent writes index.json by hand.
 *  Coerce; unparseable ids are dropped by the caller's filter. */
function coerceSourceId(id: unknown): number {
  if (typeof id === "number") return id;
  const n = parseInt(String(id ?? ""), 10);
  return Number.isFinite(n) ? n : NaN;
}

/** Lenient read: hand-edited index.json must not brick the run. Missing
 *  collections are filled; junk entries are dropped; common drift is absorbed
 *  (claim-vs-text key, string source ids, loose status vocabularies). */
export async function readIndex(ws: string): Promise<IndexRead> {
  let raw: string;
  try {
    raw = await readFile(join(ws, "index.json"), "utf8");
  } catch {
    return { ok: false, error: `no index.json in ${ws}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: `index.json is not valid JSON: ${(e as Error).message}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "index.json is not an object" };
  }
  const idx = parsed as Partial<RunIndex>;
  return {
    ok: true,
    index: {
      question: typeof idx.question === "string" ? idx.question : "",
      tier: TIERS.includes(idx.tier as Tier) ? (idx.tier as Tier) : "standard",
      tierReason: typeof idx.tierReason === "string" ? idx.tierReason : "",
      created: typeof idx.created === "string" ? idx.created : "",
      depthRounds: typeof idx.depthRounds === "number" && Number.isFinite(idx.depthRounds) ? idx.depthRounds : 0,
      sources: Array.isArray(idx.sources)
        ? idx.sources
            .filter((s): s is SourceRef => !!s && typeof s === "object")
            .map((s) => ({ ...s, id: coerceSourceId(s.id) }))
            .filter((s) => Number.isFinite(s.id))
        : [],
      claims: Array.isArray(idx.claims)
        ? idx.claims
            .filter((c): c is Claim => !!c && typeof c === "object")
            .map((c) => {
              const text =
                typeof (c as { text?: unknown }).text === "string"
                  ? (c as { text: string }).text
                  : typeof (c as { claim?: unknown }).claim === "string"
                    ? (c as { claim: string }).claim
                    : "";
              const rawSources = (c as { sources?: unknown }).sources;
              const sources = Array.isArray(rawSources)
                ? rawSources.map(coerceSourceId).filter((n) => Number.isFinite(n))
                : [];
              const rawEvidence = (c as { evidence?: unknown }).evidence;
              const evidence = (Array.isArray(rawEvidence) ? rawEvidence : [])
                .filter((e): e is Evidence => !!e && typeof e === "object" && typeof (e as Evidence).quote === "string")
                .map((e) => ({ source: coerceSourceId(e.source), quote: e.quote }));
              return { ...(c as Claim), text, status: normalizeClaimStatus((c as { status?: unknown }).status), sources, evidence };
            })
            .filter((c) => c.text.trim().length > 0)
        : [],
      contradictions: Array.isArray(idx.contradictions)
        ? idx.contradictions.filter((c): c is Contradiction => !!c && typeof c === "object" && typeof (c as { claim?: unknown }).claim === "string")
        : [],
    },
  };
}

// ---------- active-run marker ----------

export async function readActiveRun(): Promise<ActiveRun | null> {
  try {
    const raw = await readFile(ACTIVE_RUN_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<ActiveRun>;
    if (!parsed || typeof parsed.sid !== "string" || typeof parsed.workspace !== "string") return null;
    return {
      sid: parsed.sid,
      workspace: parsed.workspace,
      started: typeof parsed.started === "string" ? parsed.started : "",
      ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
    };
  } catch {
    return null;
  }
}

export async function writeActiveRun(run: ActiveRun): Promise<void> {
  await mkdir(RESEARCH_ROOT, { recursive: true });
  const tmp = `${ACTIVE_RUN_FILE}.tmp`;
  await writeFile(tmp, JSON.stringify({ pid: process.pid, ...run }, null, 2), "utf8");
  await rename(tmp, ACTIVE_RUN_FILE);
}

/** Remove the marker. With sid: only if it belongs to that session.
 *  Returns true when a marker was actually removed. */
export async function clearActiveRun(sid?: string): Promise<boolean> {
  const run = await readActiveRun();
  if (!run) return false;
  if (sid && run.sid !== sid) return false;
  await rm(ACTIVE_RUN_FILE, { force: true });
  return true;
}

export function activeRunExpired(run: ActiveRun, now: number = Date.now()): boolean {
  const started = Date.parse(run.started);
  if (Number.isNaN(started)) return true; // unparseable = stale
  return now - started > ACTIVE_RUN_TTL_MS;
}

/** False once the run is too old or the pi that owned it is gone, like after a
 *  crash, so a dead session can't block the next run. */
export function runIsLive(run: ActiveRun): boolean {
  if (activeRunExpired(run)) return false;
  if (run.pid === undefined) return true;
  try {
    process.kill(run.pid, 0); // signal 0 only asks whether it exists
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

// ---------- depth gauge ----------

// Multi-part wording: enumeration, comparison, or explanation requests.
const MULTI_PART_RE =
  /\b(and|also|or|versus|vs|compare|contrast|both|each|pros|cons|difference|differences|why|how|explain|evaluate|analyze|analyse|history|steps|process)\b/i;

/** Up-front depth gauge. Default standard; moves only on explicit triggers
 *  (plan §4.0): --deep flag, or a single well-defined fact/claim question.
 *  Mid-run triggers (contradictions, no primary source, >6 sub-claims) are
 *  handled by the protocol, not here. */
export function gaugeTier(question: string, opts: { deep?: boolean } = {}): { tier: Tier; reason: string } {
  if (opts.deep) return { tier: "deep", reason: "--deep flag (manual override)" };
  const q = question.trim();
  const words = q.split(/\s+/).filter(Boolean).length;
  const multiClause = /[,;]/.test(q) || MULTI_PART_RE.test(q);
  if (words <= 12 && !multiClause) {
    return { tier: "quick", reason: "single well-defined fact/claim: short question, no multi-part wording" };
  }
  return { tier: "standard", reason: "default tier (no explicit quick trigger)" };
}

// ---------- source numbering / workspace discovery ----------

/** Next NNN for sources/NNN-<name>.md files already in dir. Any digit count
 *  counts (matches pi-brave's capture numbering). */
export async function nextSourceNum(dir: string): Promise<number> {
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return 1;
  }
  let max = 0;
  for (const n of names) {
    const m = n.match(/^(\d+)-.*\.md$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max + 1;
}

/** Most recent workspace dir under RESEARCH_ROOT (by mtime), or null. */
export async function latestWorkspace(): Promise<string | null> {
  let names: string[] = [];
  try {
    names = await readdir(RESEARCH_ROOT);
  } catch {
    return null;
  }
  const candidates = names.filter((n) => /^\d{4}-\d{2}-\d{2}-.+/.test(n));
  let best: { path: string; mtime: number } | null = null;
  for (const n of candidates) {
    const p = join(RESEARCH_ROOT, n);
    const st = await stat(p).catch(() => null);
    if (!st?.isDirectory()) continue;
    if (!best || st.mtimeMs > best.mtime) best = { path: p, mtime: st.mtimeMs };
  }
  return best?.path ?? null;
}

// ---------- claim helpers (used by /research-save) ----------

/** Claims eligible for memory handoff: corroborated status, >=2 source ids,
 *  non-empty text. Independence is checked separately (circular-citation). */
export function corroboratedClaims(index: RunIndex): Claim[] {
  return index.claims.filter(
    (c) =>
      c.status === "corroborated" &&
      Array.isArray(c.sources) &&
      c.sources.length >= 2 &&
      c.text.trim().length > 0,
  );
}

export function sourceById(index: RunIndex, id: number): SourceRef | undefined {
  return index.sources.find((s) => s.id === id);
}