// Checks claims against the captures they cite. A claim only counts as
// corroborated when it has an exact quote from at least two sources, each quote
// is really in that source's capture, and the sources aren't copies of each
// other. It can't tell whether a quote supports the claim, but finding the quote
// makes the agent open the source again, and a made up one doesn't pass.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { findDuplicateOrigins, stripCaptureHeader } from "./dedup.ts";
import type { Claim, RunIndex } from "./workspace.ts";

export interface Capture {
  text: string;
  /** pi-brave marked the page as a bot wall, so it's no evidence of anything. */
  blocked: boolean;
}

/** Source id -> capture. Falls back to the NNN- prefix when index.json has a
 *  stale file name. */
export async function loadCaptures(ws: string, index: RunIndex): Promise<Map<number, Capture>> {
  const out = new Map<number, Capture>();
  const names = await readdir(join(ws, "sources")).catch(() => [] as string[]);
  for (const s of index.sources) {
    const prefix = String(s.id).padStart(3, "0") + "-";
    const listed = typeof s.file === "string" ? s.file.replace(/^sources\//, "") : "";
    const name = names.includes(listed) ? listed : names.find((n) => n.startsWith(prefix) && n.endsWith(".md"));
    if (!name) continue;
    const raw = await readFile(join(ws, "sources", name), "utf8").catch(() => null);
    if (raw === null) continue;
    const text = stripCaptureHeader(raw);
    const header = raw.slice(0, raw.length - text.length);
    out.set(s.id, { text, blocked: header.includes("[BLOCKED:") });
  }
  return out;
}

// Curly quotes, dashes and line breaks differ between a page and a retyped quote.
function plain(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

const MIN_QUOTE = 20;
const MIN_QUOTE_DENSE = 8; // scripts like Chinese say as much in fewer characters

/** True when the quote is in the text. "..." may stand for skipped words, as
 *  long as the parts are there in the same order. */
export function quoteFound(quote: string, text: string): boolean {
  const parts = plain(quote.replace(/\[?(?:\.{3,}|\u2026)\]?/g, "\n").replace(/\n+/g, "\u0000"))
    .split("\u0000")
    .map((p) => p.replace(/^[\s"']+|[\s"']+$/g, ""))
    .filter(Boolean);
  const all = parts.join("");
  const dense = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(all);
  if (all.length < (dense ? MIN_QUOTE_DENSE : MIN_QUOTE)) return false;
  const hay = plain(text);
  let at = 0;
  for (const p of parts) {
    const i = hay.indexOf(p, at);
    if (i === -1) return false;
    at = i + p.length;
  }
  return true;
}

export interface ClaimCheck {
  claim: Claim;
  ok: boolean;
  reason: string;
}

export function checkClaims(claims: Claim[], captures: Map<number, Capture>): ClaimCheck[] {
  const dupes = findDuplicateOrigins([...captures].map(([id, c]) => ({ name: String(id), text: c.text })));
  const originOf = new Map<number, number>();
  dupes.groups.forEach((g, gi) => g.files.forEach((f) => originOf.set(Number(f), gi)));

  return claims.map((claim) => {
    const fail = (reason: string): ClaimCheck => ({ claim, ok: false, reason });
    const evidence = claim.evidence ?? [];
    if (evidence.length === 0) return fail("no quotes in evidence[]");
    const good = new Set<number>();
    const problems: string[] = [];
    for (const e of evidence) {
      const cap = captures.get(e.source);
      if (!claim.sources.includes(e.source)) problems.push(`source ${e.source} isn't in the claim's sources`);
      else if (!cap) problems.push(`source ${e.source} has no capture`);
      else if (cap.blocked) problems.push(`source ${e.source} is a bot wall`);
      else if (!quoteFound(e.quote, cap.text)) problems.push(`the quote for source ${e.source} isn't in it or is too short`);
      else good.add(e.source);
    }
    const why = problems.length ? ` (${problems.join("; ")})` : "";
    if (good.size < 2) return fail(`${good.size} of the 2 sources needed have a quote that checks out${why}`);
    if (new Set([...good].map((id) => originOf.get(id))).size < 2) return fail("its sources are copies of one page");
    return { claim, ok: true, reason: `quotes found in sources ${[...good].join(", ")}` };
  });
}
