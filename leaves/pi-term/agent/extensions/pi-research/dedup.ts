// Mechanical circular-citation check (plan §5): shingle the text of each
// sources/ capture, group near-identical texts as one origin. A 35B model
// cannot reliably spot near-identical wording across pages; n-gram overlap can.
// Pure node, bun-testable.
export function tokenize(text: string): string[] {
  // Any script counts. Chinese, Japanese and Thai have no spaces between words,
  // so those go one character at a time.
  const words = text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]|[\p{L}\p{M}\p{N}]+/gu);
  return (words ?? []).filter((t) => t.length > 1 || t > "\u007f");
}

/** Word k-shingles. Texts shorter than k shingle as their whole token list so
 *  tiny captures still compare instead of all scoring 0. */
export function shingles(text: string, k = 5): Set<string> {
  const toks = tokenize(text);
  const out = new Set<string>();
  if (toks.length === 0) return out;
  if (toks.length < k) {
    out.add(toks.join(" "));
    return out;
  }
  for (let i = 0; i + k <= toks.length; i++) out.add(toks.slice(i, i + k).join(" "));
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const s of small) if (large.has(s)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Jaccard >= this = same origin (one page, mirrored/syndicated/copied). */
export const ORIGIN_THRESHOLD = 0.6;

/** Capture files carry a generated header (title/url/fetched/flag lines before
 *  the first --- separator). Strip it: the header differs between mirrors of
 *  the same page and would dilute the shingle overlap. */
export function stripCaptureHeader(text: string): string {
  const idx = text.indexOf("\n---\n");
  return idx === -1 ? text : text.slice(idx + 5);
}

export interface OriginGroup {
  origin: number;
  files: string[];
}

export interface OriginReport {
  groups: OriginGroup[];
  independentOrigins: number;
  pairs: { a: string; b: string; score: number }[];
}

/** Union-find over pairs whose shingle overlap >= threshold. Every input file
 *  lands in exactly one group; groups with >1 file are circular citations. */
export function findDuplicateOrigins(
  files: { name: string; text: string }[],
  threshold: number = ORIGIN_THRESHOLD,
): OriginReport {
  const sh = files.map((f) => ({ name: f.name, s: shingles(f.text) }));
  const parent = files.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r] as number;
    while (parent[i] !== r) {
      const next = parent[i] as number;
      parent[i] = r;
      i = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  const pairs: { a: string; b: string; score: number }[] = [];
  for (let i = 0; i < sh.length; i++) {
    for (let j = i + 1; j < sh.length; j++) {
      const score = jaccard(sh[i].s, sh[j].s);
      if (score >= threshold) {
        pairs.push({ a: sh[i].name, b: sh[j].name, score });
        union(i, j);
      }
    }
  }
  const byRoot = new Map<number, string[]>();
  sh.forEach((f, i) => {
    const r = find(i);
    byRoot.set(r, [...(byRoot.get(r) ?? []), f.name]);
  });
  const groups: OriginGroup[] = [...byRoot.values()].map((members, idx) => ({ origin: idx + 1, files: members }));
  return { groups, independentOrigins: groups.length, pairs };
}