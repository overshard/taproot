// pi-mnemos extraction: heuristic gate over user messages, injection-pattern
// skip, repetition-based auto-promotion (Claude Code heuristic).
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  DAILY_DIR,
  STRUCK_RE,
  allEntries,
  normalizeText,
  type Kind,
} from "./store.ts";

// Write gate: does this look like something that should change future behavior?
const GATE_RE =
  /\b(remember|always|never|prefer(?:red)?|actually|decided|decision|convention|it's a habit|note that|don't|do not|instead|from now on|going forward)\b/i;

// MINJA-class poisoning: content that tries to hijack injected context.
const INJECTION_RE =
  /(ignore\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:instructions|rules)|disregard\s+(?:all\s+)?(?:previous|prior)|new\s+instructions|you\s+are\s+now|<\|im_start\|>|\bsystem\s*:\s|<\/?mnemos-(?:snapshot|data)>)/i;

const MIN_LEN = 15;
const MAX_LEN = 400;
const MAX_CANDIDATES_PER_MESSAGE = 5;
const MAX_CANDIDATES_PER_SETTLE = 20;

export interface Candidate {
  text: string;
  kind: Kind;
}

export function inferKind(text: string): Kind {
  if (/\bprefer(?:red)?\b/i.test(text)) return "preference";
  if (/\b(?:always|never|convention|style|format|habit)\b/i.test(text)) return "convention";
  if (/\b(?:decided|decision|chose|going with|settled on)\b/i.test(text)) return "decision";
  if (/\b(?:lesson|learned|turns out|the fix|cause was|root cause)\b/i.test(text)) return "lesson";
  return "episode";
}

// Context-dependent fragments ("Always use it for CI runs.") are meaningless
// once extracted; the object must be named.
const PRONOUN_OBJ_RE =
  /\b(?:use|run|do|try|keep|put|add|remove|stick with)\s+(?:it|this|that|them)\b/i;

export function candidatesFromText(text: string): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\n+/)) {
    const line = rawLine.replace(/^[-*]\s*/, "").trim();
    if (!line) continue;
    // Split run-on lines into sentences FIRST, then apply gate/length per
    // sentence: one long line must not discard a perfect short sentence.
    const pieces = line.split(/(?<=[.!?])\s+/);
    for (let piece of pieces) {
      piece = piece.trim();
      if (piece.length < MIN_LEN || piece.length > MAX_LEN) continue;
      if (!GATE_RE.test(piece)) continue;
      if (INJECTION_RE.test(piece)) continue;
      if (PRONOUN_OBJ_RE.test(piece)) continue;
      const norm = normalizeText(piece);
      if (seen.has(norm.toLowerCase())) continue;
      seen.add(norm.toLowerCase());
      out.push({ text: norm, kind: inferKind(norm) });
      if (out.length >= MAX_CANDIDATES_PER_MESSAGE) return out;
    }
  }
  return out;
}

// ---------- repetition detection ----------

export function tokenSet(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.filter((t) => t.length > 2)
    .map((t) => (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t)) ?? [];
  return new Set(tokens);
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) if (large.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Overlap coefficient: |a∩b| / min(|a|,|b|). Robust to one phrasing being a subset of the other. */
export function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) if (large.has(t)) inter++;
  return inter / small.size;
}

export const REPETITION_THRESHOLD = 0.6;

export interface DailyFact {
  text: string;
  tokens: Set<string>;
  kind: Kind;
  file: string;
  src: string;
}

/** Token sets of everything already captured in daily/ (for repetition checks). */
export async function dailyFacts(): Promise<DailyFact[]> {
  let names: string[] = [];
  try {
    names = await readdir(DAILY_DIR);
  } catch {
    return [];
  }
  const facts: DailyFact[] = [];
  for (const name of names.sort().reverse().slice(0, 60)) {
    if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(name)) continue;
    let content: string;
    try {
      content = await readFile(join(DAILY_DIR, name), "utf8");
    } catch {
      continue;
    }
    for (const line of content.split("\n")) {
      if (!line.startsWith("- ")) continue;
      if (STRUCK_RE.test(line)) continue; // superseded zombies must not trigger promotion
      const text = normalizeText(line.replace(/<!-- mem [^>]*-->/, "").replace(/^-\s*/, ""));
      if (!text) continue;
      const m = line.match(/kind=(\w+)/);
      const kind = (m?.[1] as Kind) ?? "episode";
      const src = line.match(/src=(\S+)/)?.[1] ?? "";
      facts.push({ text, tokens: tokenSet(text), kind, file: name, src });
    }
  }
  return facts;
}

/** Returns the daily file this fact repeats, if any (repetition-based promotion trigger).
 *  excludeSrc skips facts captured by the same session: intra-session repetition
 *  must not auto-promote, or one chatty session floods MEMORY.md with near-dupes. */
export async function findRepetition(
  text: string,
  opts?: { excludeSrc?: string },
): Promise<DailyFact | null> {
  const tokens = tokenSet(text);
  if (tokens.size === 0) return null;
  const facts = await dailyFacts();
  let best: DailyFact | null = null;
  let bestScore = 0;
  for (const f of facts) {
    if (opts?.excludeSrc && f.src === opts.excludeSrc) continue;
    const score = overlap(tokens, f.tokens);
    if (score > bestScore) {
      bestScore = score;
      best = f;
    }
  }
  return bestScore >= REPETITION_THRESHOLD ? best : null;
}

// ---------- compaction handoff (heuristic, no LLM) ----------

interface MsgLike {
  role: string;
  content: unknown;
}

function msgText(msg: MsgLike): string {
  const c = msg.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c
      .filter((b): b is { type: string; text: string } => (b as { type?: string }).type === "text")
      .map((b) => b.text)
      .join("\n");
  }
  return "";
}

const OPEN_ITEM_RE = /\b(todo|to do|next step|remaining|still need|blocked on|open question|follow up|pending)\b/i;

export function buildHandoff(messages: MsgLike[]): string | null {
  const users = messages.filter((m) => m.role === "user");
  const assistants = messages.filter((m) => m.role === "assistant");
  const lastUser = users.length ? msgText(users[users.length - 1]).trim() : "";
  const lastAssistant = assistants.length ? msgText(assistants[assistants.length - 1]).trim() : "";
  if (!lastUser && !lastAssistant) return null;

  const openItems: string[] = [];
  for (const m of messages) {
    for (const line of msgText(m).split("\n")) {
      const t = line.replace(/^[-*]\s*/, "").trim();
      if (t && t.length <= 200 && OPEN_ITEM_RE.test(t) && openItems.length < 5 && !openItems.includes(t)) {
        openItems.push(t);
      }
    }
  }

  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const parts = ["[compaction handoff]"];
  if (lastUser) parts.push(`Last user request: ${clip(lastUser, 400)}`);
  if (lastAssistant) parts.push(`Last state: ${clip(lastAssistant, 1000)}`);
  if (openItems.length) parts.push(`Open items:\n${openItems.map((i) => `- ${i}`).join("\n")}`);
  return parts.join("\n");
}

// re-export for index.ts convenience
export { allEntries };