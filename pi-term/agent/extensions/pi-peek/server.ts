// pi-peek server — TUI→browser handoff. Serves a directory from WSL at
// http://localhost:<port> for the Windows host browser (WSL2 forwards localhost).
// Usage: bun server.ts [dir] [--port N]   (default: cwd, ephemeral port)
// Writes {port, token, pid, dir} to state.json next to this file; the pi extension
// uses it to find/reuse the server and print a token'd URL.
import { readdirSync, statSync, lstatSync, readFileSync, writeFileSync, unlinkSync, openSync, readSync, closeSync, watch, realpathSync } from "node:fs";
import { resolve, join } from "node:path";
import { marked } from "marked";
import * as XLSX from "xlsx";
import mammoth from "mammoth";

const argDir = Bun.argv[2] && !Bun.argv[2].startsWith("--") ? Bun.argv[2] : null;
const portArgIdx = Bun.argv.indexOf("--port");
const root = resolve(argDir ?? process.cwd());
const parsedPort = portArgIdx >= 0 ? Number(Bun.argv[portArgIdx + 1]) : 0;
const portArg = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 0;
const STATE_FILE = join(import.meta.dir, "state.json");

const TOKEN = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
// Only in embed URLs, so a page there never learns the app's token.
const EMBED_TOKEN = crypto.randomUUID();
const NONCE = crypto.randomUUID();
const TEXT_CAP = 10 * 1024 * 1024; // bug 5: cap text views at 10 MB
const SCAN_CAP = 5000; // artifact index scan bound
const ARTIFACT_WINDOW_H = 24;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// bug 2: rendered markdown must not pass raw HTML/JS through — the page is
// same-origin with the app and carries the token in its query string.
marked.use({
  renderer: {
    html(token: any) {
      return esc(token.text ?? token.raw ?? "");
    },
    link(token: any) {
      const href = String(token.href ?? "");
      const bare = href.replace(/[\u0000-\u0020]/g, "");
      const bad = /^(javascript|vbscript):/i.test(bare) || (/^data:/i.test(bare) && !/^data:image\//i.test(bare));
      const title = token.title ? ` title="${esc(String(token.title))}"` : "";
      const parser = (this as any).parser;
      const inner = token.tokens && parser ? parser.parseInline(token.tokens) : esc(token.text ?? "");
      return `<a href="${esc(bad ? "#" : href)}"${title}>${inner}</a>`;
    },
  },
});

const CHROME = (title: string, extraHead = "") => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · PI-PEEK</title><style>
:root{--plastic:#141417;--panel:#232329;--amber:#ffb000;--ink:#e8e0d0;--silk:#f4efe4;--dim:#8a8272;--line:#34343c}
body{margin:0;background:var(--plastic);color:var(--ink);font:14px/1.5 ui-monospace,Menlo,Consolas,monospace}
header{background:var(--panel);color:var(--silk);padding:10px 16px;display:flex;align-items:center;gap:14px;
  border-bottom:3px solid var(--amber);box-shadow:0 2px 12px #0008}
h1{font-size:14px;letter-spacing:3px;margin:0;font-weight:600}
main{padding:16px;max-width:1100px;margin:0 auto}
a{color:var(--amber);text-decoration:none}a:hover{text-decoration:underline}
table{border-collapse:collapse;width:100%}td,th{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left}
th{font-size:11px;letter-spacing:2px;color:var(--dim)}
pre{background:var(--panel);color:var(--silk);padding:14px;overflow:auto;border-radius:4px;white-space:pre-wrap}
img.max{max-width:100%;background:var(--panel)}
iframe.doc{width:100%;height:82vh;border:0;background:#fff}
video.doc,audio.doc{max-width:100%;background:#000}
.crumb{font-size:12px;color:var(--dim);margin-bottom:10px}
.md{background:var(--panel);padding:16px 20px;border-radius:4px}
.md h1,.md h2{border-bottom:1px solid var(--line);padding-bottom:4px}
.md code{background:#0008;padding:1px 5px;border-radius:3px}
.md pre{margin:8px 0}
.bar{display:flex;gap:10px;align-items:center;margin-bottom:10px;font-size:12px}
.pill{border:1px solid var(--line);border-radius:12px;padding:2px 10px;color:var(--dim)}
.md table td,.md table th{border:1px solid var(--line)}
</style><header><svg width="38" height="24" viewBox="0 0 38 24" aria-label="cassette">
<rect x="1" y="1" width="36" height="22" rx="3" fill="none" stroke="var(--silk)" stroke-width="1.5"/>
<circle cx="12" cy="9.5" r="4.5" fill="none" stroke="var(--amber)" stroke-width="1.5"/>
<circle cx="26" cy="9.5" r="4.5" fill="none" stroke="var(--amber)" stroke-width="1.5"/>
<g stroke="var(--amber)" stroke-width="1">
<line x1="12" y1="9.5" x2="12" y2="5.5"/><line x1="12" y1="9.5" x2="15.5" y2="11.5"/><line x1="12" y1="9.5" x2="8.5" y2="11.5"/>
<line x1="26" y1="9.5" x2="26" y2="5.5"/><line x1="26" y1="9.5" x2="29.5" y2="11.5"/><line x1="26" y1="9.5" x2="22.5" y2="11.5"/>
</g>
<rect x="9" y="17" width="20" height="3.5" rx="1" fill="none" stroke="var(--silk)" stroke-width="1"/>
</svg><h1>PI-PEEK</h1><span style="color:var(--dim);font-size:11px">${esc(title)}</span></header><main>${extraHead}`;

const SUFFIXES = {
  image: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"],
  pdf: ["pdf"],
  html: ["html", "htm"],
  text: ["md", "txt", "json", "ts", "js", "tsx", "jsx", "py", "css", "log", "csv", "yml", "yaml", "toml", "sh", "rs", "go", "xml", "sql", "env", "ini", "cfg", "conf"],
  video: ["mp4", "webm", "mov", "mkv", "ogv"],
  audio: ["mp3", "wav", "ogg", "flac", "m4a"],
  sheet: ["xlsx", "xls"],
  doc: ["docx"],
};
const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", bmp: "image/bmp", ico: "image/x-icon", pdf: "application/pdf",
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8", json: "application/json", csv: "text/csv; charset=utf-8",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska", ogv: "video/ogg",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", ts: "text/javascript; charset=utf-8",
  zip: "application/zip",
};

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

// imp 7: extensionless files sniff as text unless they look binary
function looksBinary(p: string): boolean {
  try {
    const fd = openSync(p, "r");
    const buf = Buffer.alloc(8192);
    let n = 0;
    try { n = readSync(fd, buf, 0, 8192, 0); } finally { closeSync(fd); }
    const slice = buf.subarray(0, n);
    for (const b of slice) if (b === 0) return true;
    let bad = 0;
    for (const b of slice) if (b < 9 || (b > 13 && b < 32)) bad++;
    return n > 0 && bad / n > 0.3;
  } catch { return true; }
}

type Kind = keyof typeof SUFFIXES | "text" | "bin";
function kind(name: string): Kind {
  const e = extOf(name);
  for (const [k, list] of Object.entries(SUFFIXES)) if ((list as string[]).includes(e)) return k as Kind;
  if (!e) return looksBinary(resolve(root, name)) ? "bin" : "text";
  return "bin";
}

// bug 1 + guard on ALL routes; realpath containment catches symlink chains.
const REAL_ROOT = (() => { try { return realpathSync(root); } catch { return root; } })();
function resolveSafe(rel: string): string | null {
  const p = resolve(root, rel);
  if (p !== root && !p.startsWith(root + "/")) return null;
  let rt;
  try { rt = realpathSync(p); } catch { return p; } // nonexistent: fine, 404 later
  return rt === REAL_ROOT || rt.startsWith(REAL_ROOT + "/") ? p : null;
}

function humanSize(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

// bug 6: lstat so dangling symlinks don't kill the listing; skip entries that throw
function listDir(p: string) {
  let names: string[];
  try { names = readdirSync(p); } catch { return []; }
  const out: { name: string; isDir: boolean; size: number; mtimeMs: number }[] = [];
  for (const name of names) {
    try {
      const st = lstatSync(join(p, name));
      const real = st.isSymbolicLink() ? statSync(join(p, name)) : st; // follow for size/isDir; may throw → skip
      out.push({ name, isDir: real.isDirectory(), size: real.size, mtimeMs: real.mtimeMs });
    } catch { /* skip unreadable/dangling */ }
  }
  return out.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
}

// imp 2: recursive mtime artifact scan
function scanArtifacts(): { rel: string; size: number; mtimeMs: number }[] {
  const out: { rel: string; size: number; mtimeMs: number }[] = [];
  let count = 0;
  const walk = (dir: string, rel: string) => {
    if (count >= SCAN_CAP) return;
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (count >= SCAN_CAP) return;
      if ((name.startsWith(".") && name !== ".peek-staging") || name === "node_modules") continue;
      const full = join(dir, name);
      const r = rel ? rel + "/" + name : name;
      let st;
      try { st = lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) continue; // skip symlinks: avoids infinite loop dirs
      if (st.isDirectory()) { walk(full, r); continue; }
      if (!st.isFile()) continue;
      count++;
      out.push({ rel: r, size: st.size, mtimeMs: st.mtimeMs });
    }
  };
  walk(root, "");
  return out;
}

const enc = (rel: string) => rel.split("/").filter(Boolean).map(encodeURIComponent).join("/");
const q = (extra: Record<string, string> = {}) => "?" + new URLSearchParams({ t: TOKEN, ...extra }).toString();
// bug 12: decodeURIComponent throws URIError on malformed input (/%zz, truncated UTF-8);
// unhandled in fetch that's a 500 error page, so decode safely per segment
function safeDecode(s: string): string | null {
  try { return decodeURIComponent(s); } catch { return null; }
}
function decodePath(pathname: string): string[] | null {
  const out = pathname.split("/").filter(Boolean).map(safeDecode);
  return out.includes(null) ? null : (out as string[]);
}

function notFound(): Response { return new Response("not found", { status: 404 }); }
function forbidden(): Response { return new Response("forbidden", { status: 403 }); }

// bug 3: real breadcrumb trail; last segment is plain text (it's the current page)
function crumbs(rel: string, base: string, baseLabel: string): string {
  const parts = rel.split("/").filter(Boolean);
  let html = `<div class="crumb"><a href="/${base ? enc(base) : ""}${q()}">${esc(baseLabel)}</a>`;
  let acc = "";
  parts.forEach((p, i) => {
    acc = acc ? acc + "/" + p : p;
    html += i === parts.length - 1
      ? ` / ${esc(p)}`
      : ` / <a href="/${base ? enc(base) + "/" : ""}${enc(acc)}${q()}">${esc(p)}</a>`;
  });
  return html + "</div>";
}

// ---- index: recent artifacts (imp 2) + registry (phase 2) ----
function registry(): Record<string, { edits: number; firstSeen: number; lastSeen: number }> {
  try { return JSON.parse(readFileSync(join(import.meta.dir, "registry.json"), "utf8")); } catch { return {}; }
}

function indexPage(): Response {
  const arts = scanArtifacts().sort((a, b) => b.mtimeMs - a.mtimeMs);
  const cutoff = Date.now() - ARTIFACT_WINDOW_H * 3600_000;
  const recent = arts.filter((a) => a.mtimeMs >= cutoff);
  const reg = registry();
  const rows = (recent.length ? recent : arts.slice(0, 20)).slice(0, 150);
  const body = rows.length
    ? `<table><tr><th>TYPE</th><th>NAME</th><th>SIZE</th><th>MODIFIED</th><th>EDITS</th></tr>${rows
        .map((r) => {
          const edits = reg[r.rel]?.edits ?? reg[join(root, r.rel)]?.edits;
          return `<tr><td>${kind(r.rel)}</td><td><a href="/view/${enc(r.rel)}${q()}">${esc(r.rel)}</a></td><td>${humanSize(r.size)}</td><td>${new Date(r.mtimeMs).toLocaleString()}</td><td>${edits ?? ""}</td></tr>`;
        })
        .join("")}</table>`
    : "<p>no artifacts yet</p>";
  return new Response(
    `${CHROME("artifacts")}
<div class="bar"><span class="pill">${recent.length} artifact${recent.length === 1 ? "" : "s"} in last ${ARTIFACT_WINDOW_H}h</span>
<a href="/browse/${q()}">browse all files</a> · <a href="/zip/${q({ dir: "" })}">download root as zip</a></div>
${body}${AUTO_REFRESH}</main>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } },
  );
}

// ---- directory browse ----
function browsePage(rel: string): Response | null {
  const dir = rel ? resolveSafe(rel) : root;
  if (!dir) return forbidden();
  let st;
  try { st = statSync(dir, { throwIfNoEntry: false }); } catch { st = undefined; }
  if (!st?.isDirectory()) return notFound();
  const rows = listDir(dir);
  const body = rows.length
    ? `<table><tr><th>TYPE</th><th>NAME</th><th>SIZE</th></tr>${rows
        .map((r) => {
          const href = rel ? rel + "/" + r.name : r.name;
          return `<tr><td>${r.isDir ? "dir" : kind(rel ? rel + "/" + r.name : r.name)}</td><td><a href="/view/${enc(href)}${q()}">${esc(r.name)}${r.isDir ? "/" : ""}</a></td><td>${r.isDir ? "" : humanSize(r.size)}</td></tr>`;
        })
        .join("")}</table>`
    : "<p>empty</p>";
  return new Response(
    `${CHROME(rel || root)}${crumbs(rel, "", root)}
<div class="bar"><a href="/${q()}">recent artifacts</a>${rel ? ` · <a href="/zip/${enc(rel)}${q()}">zip this folder</a>` : ""}</div>
${body}${AUTO_REFRESH}</main>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } },
  );
}

// ---- raw bytes ----
async function fileResponse(rel: string, disposition: "inline" | "attachment"): Promise<Response> {
  const p = resolveSafe(rel);
  if (!p) return forbidden();
  const f = Bun.file(p);
  if (!(await f.exists())) return notFound();
  const st = await f.stat();
  if (st.isDirectory()) return notFound();
  const etag = `W/"${st.mtimeMs.toString(16)}-${st.size.toString(16)}"`;
  const type = MIME[extOf(rel)] ?? "application/octet-stream";
  const headers: Record<string, string> = {
    "content-type": type,
    "cache-control": "no-cache",
    etag,
  };
  if (disposition === "attachment" && (type.startsWith("text/html") || extOf(rel) === "svg")) {
    const fname = (rel.split("/").pop() ?? "file").replace(/[^\w.\-]/g, "_");
    headers["content-disposition"] = `attachment; filename="${fname}"`;
  }
  return new Response(f, { headers });
}

// ---- xlsx / docx (phase 2) ----
const OFFICE_CAP = 64 * 1024 * 1024; // don't OOM the one Bun process on giant workbooks
// Neither library cleans links, so only web, mail and in-page ones are kept.
const safeLinks = (html: string) => html.replace(/ href="(?!https?:|mailto:|#)[^"]*"/gi, "");
async function sheetHtml(rel: string): Promise<string> {
  const p = resolveSafe(rel)!;
  const sz = (await Bun.file(p).stat()).size;
  if (sz > OFFICE_CAP) throw new Error(`file too large (${humanSize(sz)})`);
  const wb = XLSX.read(await Bun.file(p).arrayBuffer(), { type: "array" });
  let html = "";
  for (const name of wb.SheetNames) {
    html += `<h2>${esc(name)}</h2>` + XLSX.utils.sheet_to_html(wb.Sheets[name], { editable: false });
  }
  return safeLinks(html);
}

async function docxHtml(rel: string): Promise<string> {
  const p = resolveSafe(rel)!;
  const sz = (await Bun.file(p).stat()).size;
  if (sz > OFFICE_CAP) throw new Error(`file too large (${humanSize(sz)})`);
  const res = await mammoth.convertToHtml({ path: p });
  return safeLinks(res.value) + (res.messages.length ? `<div class="crumb">${res.messages.map((m) => esc(m.message)).join("<br>")}</div>` : "");
}

// ---- view page ----
async function viewPage(rel: string, raw: boolean): Promise<Response> {
  const p = resolveSafe(rel);
  if (!p) return forbidden();
  const f = Bun.file(p);
  if (!(await f.exists())) return notFound();
  let st;
  try { st = await f.stat(); } catch { return notFound(); }
  if (st.isDirectory()) return browsePage(rel);
  const src = `http://127.0.0.1:${embedServer.port}/embed/${EMBED_TOKEN}/${enc(rel)}`;
  const k = kind(rel);
  let body: string;
  let extraHead = "";
  if (k === "image") body = `<img class="max" src="${src}" alt="${esc(rel)}">`;
  else if (k === "pdf") body = `<embed class="doc" src="${src}" type="application/pdf">`;
  else if (k === "html") {
    // bug 4: iframe renders via /embed (opaque sandbox origin); /file stays attachment
    body = `<iframe class="doc" sandbox="allow-scripts" src="${src}"></iframe>`;
  } else if (k === "video") body = `<video class="doc" controls src="${src}"></video>`;
  else if (k === "audio") body = `<audio class="doc" controls src="${src}"></audio>`;
  else if (k === "sheet") {
    try { body = `<div class="md">${await sheetHtml(rel)}</div>`; }
    catch (e) { body = `<p>sheet parse failed: ${esc(String(e))} — <a href="/file/${enc(rel)}${q()}" download>download</a></p>`; }
  } else if (k === "doc") {
    try { body = `<div class="md">${await docxHtml(rel)}</div>`; }
    catch (e) { body = `<p>docx parse failed: ${esc(String(e))} — <a href="/file/${enc(rel)}${q()}" download>download</a></p>`; }
  } else if (k === "text") {
    // bug 5: size-capped read
    const blob = st.size > TEXT_CAP ? f.slice(0, TEXT_CAP) : f;
    let text = await blob.text();
    let truncated = st.size > TEXT_CAP;
    if (truncated) text = text.replace(/\uFFFD+$/, ""); // slice may have cut a multibyte char
    if (!truncated && text.includes("\u0000")) text = text.slice(0, text.indexOf("\u0000"));
    if (extOf(rel) === "md" && !raw) {
      // imp 3: rendered markdown with raw toggle
      extraHead = `<div class="bar"><a href="/view/${enc(rel)}${q({ raw: "1" })}">raw</a><span class="pill">rendered</span></div>`;
      body = `<div class="md">${marked.parse(text)}</div>`;
    } else {
      extraHead = `<div class="bar"><a href="/view/${enc(rel)}${q()}">rendered</a><span class="pill">raw</span></div>`;
      body = `<pre>${esc(text)}</pre>`;
    }
    if (truncated) body += `<p style="color:var(--amber)">[truncated at ${humanSize(TEXT_CAP)} of ${humanSize(st.size)}]</p>`;
  } else body = `<p>Binary file — <a href="/file/${enc(rel)}${q()}" download>download ${esc(rel)}</a></p>`;
  return new Response(`${CHROME(rel)}${crumbs(rel, "browse", root)}${extraHead}${body}${AUTO_REFRESH}</main>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
  });
}

// ---- store-only zip (imp 6) ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(d: Date): { time: number; date: number } {
  const y = Math.min(2107, Math.max(1980, d.getFullYear())); // pre-1980 mtimes would go negative
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    // bug 14: month field is bits 5-8, so shift by 5 (<<4 leaked the low month bit
    // into the day field: Jan 15 decoded as month 0 day 31, Dec as Jun)
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}
async function zipDir(rel: string): Promise<Response> {
  const base = rel ? resolveSafe(rel) : root;
  if (!base) return forbidden();
  let st;
  try { st = statSync(base, { throwIfNoEntry: false }); } catch { st = undefined; }
  if (!st) return notFound();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const add = (full: string, name: string, isDir: boolean) => {
    const nameBuf = Buffer.from(name, "utf8");
    let mtime: Date;
    try { mtime = statSync(full).mtime; } catch { return; } // vanished mid-zip
    const dt = dosTime(mtime);
    if (isDir) {
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8); // bug 15: bit 11 = UTF-8 names
      lh.writeUInt16LE(dt.time, 10); lh.writeUInt16LE(dt.date, 12);
      lh.writeUInt32LE(0, 14); lh.writeUInt32LE(0, 18); lh.writeUInt32LE(0, 22); lh.writeUInt16LE(nameBuf.length, 26);
      locals.push(lh, nameBuf);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
      ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
      ch.writeUInt16LE(dt.time, 12); ch.writeUInt16LE(dt.date, 14);
      ch.writeUInt32LE(0, 16); ch.writeUInt32LE(0, 20); ch.writeUInt32LE(0, 24);
      ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
      centrals.push(ch, nameBuf);
      offset += 30 + nameBuf.length;
    } else {
      const data = readFileSync(full);
      const crc = crc32(data);
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8); // bug 15: UTF-8 names
      lh.writeUInt16LE(dt.time, 10); lh.writeUInt16LE(dt.date, 12);
      lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
      lh.writeUInt16LE(nameBuf.length, 26);
      locals.push(lh, nameBuf, data);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
      ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
      ch.writeUInt16LE(dt.time, 12); ch.writeUInt16LE(dt.date, 14);
      ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
      ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
      centrals.push(ch, nameBuf);
      offset += 30 + nameBuf.length + data.length;
    }
  };
  const walk = (full: string, prefix: string) => {
    for (const name of listDir(full)) {
      if (name.name.startsWith(".") || name.name === "node_modules") continue; // match scanArtifacts
      const fpath = join(full, name.name);
      let st;
      try { st = lstatSync(fpath); } catch { continue; }
      if (st.isSymbolicLink()) continue; // no symlink contents in the zip
      const np = prefix ? prefix + "/" + name.name : name.name;
      if (name.isDir) { add(fpath, np + "/", true); walk(fpath, np); }
      else add(fpath, np, false);
    }
  };
  const rootName = rel ? rel.split("/").pop()! : root.split("/").pop() || "root";
  if (st.isDirectory()) { add(base, rootName + "/", true); walk(base, rootName); }
  else add(base, rootName, false);
  const central = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length / 2, 8); eocd.writeUInt16LE(centrals.length / 2, 10);
  eocd.writeUInt32LE(central.length, 12); eocd.writeUInt32LE(offset, 16);
  return new Response(Buffer.concat([...locals, central, eocd]), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${rootName}.zip"`,
    },
  });
}

// ---- SSE live refresh (imp 1) ----
const sseClients = new Set<ReadableStreamDefaultController>();
let watcher: import("node:fs").FSWatcher | null = null;
let watchTimer: ReturnType<typeof setTimeout> | null = null;
function ensureWatcher() {
  if (watcher) return;
  try {
    watcher = watch(root, { recursive: true }, (_evt, filename) => {
      // bug 5: the extension rewrites registry.json on every write/edit tool call
      // and git churns .git — neither should reload the user's open pages
      const f = filename ?? "";
      const base = f.split("/").pop() ?? "";
      if (f === ".git" || f.startsWith(".git/") || f.includes("/.git/") || /^registry\.json(\.tmp)?$/.test(base)) return;
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        for (const c of sseClients) {
          try { c.enqueue(new TextEncoder().encode("event: change\ndata: reload\n\n")); } catch { sseClients.delete(c); }
        }
      }, 300);
    });
  } catch { watcher = null; }
}
function sseResponse(): Response {
  ensureWatcher();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      sseClients.add(c);
      c.enqueue(new TextEncoder().encode("event: hello\ndata: ok\n\n"));
    },
    cancel(c) { sseClients.delete(c); },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
  });
}

const AUTO_REFRESH = `<script nonce="${NONCE}">
try {
  const es = new EventSource("/events" + (location.search || "?t="));
  es.addEventListener("change", () => location.reload());
} catch (e) {}
</script>`;

// ---- sessions (phase 2): read-only JSONL history ----
const SESSION_DIR = join(process.env.HOME ?? "~", ".pi", "agent", "sessions");
const REAL_SESSION_DIR = (() => { try { return realpathSync(SESSION_DIR); } catch { return SESSION_DIR; } })();
function sessionFiles(): { file: string; mtimeMs: number }[] {
  const out: { file: string; mtimeMs: number }[] = [];
  const walk = (dir: string, rel: string) => {
    let names: string[];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const full = join(dir, n);
      let st;
      try { st = lstatSync(full); } catch { continue; }
      if (st.isDirectory()) { walk(full, rel ? rel + "/" + n : n); continue; }
      if (!n.endsWith(".jsonl")) continue;
      try { out.push({ file: rel ? rel + "/" + n : n, mtimeMs: statSync(full).mtimeMs }); } catch {}
    }
  };
  walk(SESSION_DIR, "");
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}
function sessionsPage(): Response {
  const rows = sessionFiles().slice(0, 100);
  const body = rows.length
    ? `<table><tr><th>SESSION</th><th>MODIFIED</th></tr>${rows
        .map((r) => `<tr><td><a href="/sessions/${enc(r.file)}${q()}">${esc(r.file)}</a></td><td>${new Date(r.mtimeMs).toLocaleString()}</td></tr>`)
        .join("")}</table>`
    : `<p>no sessions found in ${esc(SESSION_DIR)}</p>`;
  return new Response(`${CHROME("sessions")}${body}${AUTO_REFRESH}</main>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
  });
}
function sessionViewPage(rel: string): Response {
  if (!rel.endsWith(".jsonl") || rel.split("/").some((s) => s === "..")) return forbidden();
  const p = join(SESSION_DIR, rel);
  let rt: string;
  try { rt = realpathSync(p); } catch { return notFound(); }
  if (rt !== REAL_SESSION_DIR && !rt.startsWith(REAL_SESSION_DIR + "/")) return forbidden();
  let lines: string;
  try { lines = readFileSync(rt, "utf8"); } catch { return notFound(); }
  const html: string[] = [];
  for (const line of lines.split("\n")) {
    if (!line.trim()) continue;
    let e: any;
    try { e = JSON.parse(line); } catch { continue; }
    try {
      // bug 16: extensions put arbitrary shapes in custom_message.content; esc() on a
      // non-string used to throw and kill the whole session view at that line
      const rawRole = e.message?.role ?? e.type;
      const role = typeof rawRole === "string" ? rawRole : JSON.stringify(rawRole);
      let text = "";
      if (typeof e.message?.content === "string") text = e.message.content;
      else if (Array.isArray(e.message?.content)) text = e.message.content
        .filter((c: any) => c?.type === "text")
        .map((c: any) => (typeof c?.text === "string" ? c.text : JSON.stringify(c?.text ?? "")))
        .join("\n");
      if (!text && e.type === "custom_message") {
        text = typeof e.content === "string" ? e.content : e.content == null ? "" : JSON.stringify(e.content, null, 1);
      }
      if (!text) continue;
      html.push(`<div class="md" style="margin-bottom:8px"><b style="color:var(--amber)">${esc(role)}</b><pre style="margin:4px 0">${esc(text)}</pre></div>`);
    } catch { continue; }
  }
  return new Response(`${CHROME(rel)}<div class="bar"><a href="/sessions${q()}">all sessions</a></div>${html.join("")}${AUTO_REFRESH}</main>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
  });
}

// ---- server ----
// Only our own script runs on the app's origin, whatever a spreadsheet, document
// or markdown file puts in the page. That covers javascript: links too.
function lockDown(res: Response): Response {
  const embed = `http://127.0.0.1:${embedServer.port}`;
  res.headers.set("content-security-policy", `default-src 'none'; script-src 'nonce-${NONCE}'; style-src 'unsafe-inline'; connect-src 'self'; img-src * data:; media-src ${embed}; frame-src ${embed}; object-src ${embed}; base-uri 'none'; form-action 'none'`);
  res.headers.set("x-content-type-options", "nosniff");
  res.headers.set("referrer-policy", "no-referrer");
  return res;
}
const server = Bun.serve({
  port: portArg,
  hostname: "127.0.0.1",
  fetch: async (req) => lockDown(await handle(req)),
});
async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.searchParams.get("t") !== TOKEN) return forbidden();
  const parts = decodePath(url.pathname);
  if (!parts) return new Response("bad encoding", { status: 400 }); // bug 12
  const route = parts.shift() ?? "";
  const rel = parts.join("/");

  if (route === "events") return sseResponse();
  if (route === "sessions") return parts.length ? sessionViewPage(parts.join("/")) : sessionsPage();
  if (route === "file") return fileResponse(rel, "attachment");
  if (route === "zip") return zipDir(url.searchParams.get("dir") ?? rel);
  if (route === "browse") return browsePage(rel) ?? notFound();
  if (route === "view") return viewPage(rel, url.searchParams.get("raw") === "1");
  if (route === "") return indexPage();
  return notFound();
}

// bug 13: embeds (html/svg/js assets) live on a SEPARATE origin+port with no token.
// The app origin (localhost:<port>) carries the token in every URL; a same-origin
// /embed let any served file's script read location.search and exfil the whole tree
// via /zip. Cross-origin here means sandboxed-iframe and direct-navigation scripts
// get the files but never the app token (no CORS headers on the app server).
const embedServer = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    const parts = decodePath(url.pathname);
    if (!parts) return new Response("bad encoding", { status: 400 });
    if (parts[0] !== "embed" || parts[1] !== EMBED_TOKEN) return notFound();
    const path = parts.slice(2);
    if (!path.length || path.some((p) => p.startsWith(".") && p !== ".peek-staging")) return notFound();
    const res = await fileResponse(path.join("/"), "inline");
    res.headers.set("x-content-type-options", "nosniff");
    res.headers.set("referrer-policy", "no-referrer");
    // Opened on its own instead of in our iframe, a page still can't read the other files.
    // PDFs are left out since the browser's viewer doesn't work in a sandbox.
    if (/html|svg/.test(res.headers.get("content-type") ?? "")) res.headers.set("content-security-policy", "sandbox allow-scripts");
    return res;
  },
});

// state.json for the extension
writeFileSync(STATE_FILE, JSON.stringify({ port: server.port, embedPort: embedServer.port, token: TOKEN, pid: process.pid, dir: root }, null, 2));
const cleanup = () => {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (s.pid === process.pid) unlinkSync(STATE_FILE);
  } catch {}
  process.exit(0);
};
process.on("SIGTERM", cleanup);
process.on("SIGINT", cleanup);
process.on("SIGHUP", cleanup); // tmux kill-session / shell hangup shouldn't leave stale state.json
process.on("exit", () => {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (s.pid === process.pid) unlinkSync(STATE_FILE);
  } catch {}
});

// v7 lifecycle insurance: exit if we got orphaned (parent died) or state.json no longer
// points at us (another pi session took over / extension cleaned up).
setInterval(() => {
  try {
    if (process.ppid === 1) return cleanup();
    const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (s.pid !== process.pid) return cleanup();
  } catch { return cleanup(); }
}, 5000).unref();

console.log(`pi-peek: serving ${root} at http://localhost:${server.port}/ (token in ${STATE_FILE})`);