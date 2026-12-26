# Plan: pi-peek — see pi's artifacts in a Windows browser

Date: 2026-12-26 · Status: **v7 COMPLETE — phases 0.6, 1, 2 all built and tested 2026-12-26.
Server: ~/pi-peek/server.ts (bun, marked/xlsx/mammoth). Extension: ~/.pi/agent/extensions/pi-peek/.
AGENTS.md peek rule added. git repo initialized at ~/pi-peek (never npm).** ·
Name: `pi-peek` (user's pick)

The tool is simple: pi's TUI stays the working surface; `pi-peek` serves files over a localhost
port so you pull artifacts up in a Windows browser. WSL2 forwards localhost by default —
verified live 2026-12-26 (amber reel page rendered from Windows at localhost:8765).

**Naming note:** npm `pi-peek` exists — Yeshwanthyk/pi-peek, a session-scrollback browser,
24 dl/wk, unmaintained since 2026-05. Different concept; no collision in practice. Local/repo
name stays `pi-peek`; we'll never publish to npm (v7), so the collision is moot.

## 1. Tool spec

`~/pi-peek/server.ts` — one Bun file, zero dependencies:

- Serve a directory at `http://localhost:<port>`, bind `127.0.0.1`
  (WSL2 forwarding still works; no LAN exposure). **Ephemeral port (v7):** bind port 0,
  write `{port, token, pid, dir}` to `~/pi-peek/state.json` so `/peek` and the AGENTS.md
  rule can find the running server. Auto start/stop (v7): the extension spawns the server
  as a child and kills it on pi exit / new session; server also self-exits if its parent
  disappears (cheap insurance vs SIGKILL leaving a stray listener).
- **Dark theme default** (user's eyes): chassis `#141417`, panels `#232329`, cream text
  `#e8e0d0`, amber accent `#ffb000`, dim `#8a8272`, lines `#34343c` — five-plus CSS vars,
  one place to retheme (green phosphor is a one-line change).
- Header: inline SVG cassette glyph (shell outline, two spoked amber reels, tape window)
  + silkscreen `PI-PEEK` title. User-approved after rejecting the earlier bare orange dots.
- Routes:
  - `/` — directory listing, cassette-lite chrome (cream plastic, charcoal panel, amber
    accent, twin reel dots, silkscreen mono type).
  - `/view/<rel>` — per-type page: images as `<img>`, pdf as `<embed>`, html as sandboxed
    iframe (`sandbox="allow-scripts"` only — opaque origin), md/txt/code as escaped `<pre>`,
    anything else a download link.
  - `/file/<rel>` — raw bytes, correct MIME.
- Path-traversal guard (resolve within root, 403 outside) — **on ALL routes**, see bug 1.
- URL token auth: random token at start, `?t=...` on the printed URL, 403 on mismatch
  (cheap insurance vs mirrored-networking mode / future portproxy exposing :8765 to LAN).
- `Cache-Control: no-cache` + ETag on `/file` so rewritten artifacts aren't served stale.

pi extension `/peek [dir]` (phase 1, needs your OK for ~/.pi): starts the server (ephemeral
port, reuse if its child is still alive), print the URL in the TUI as an **OSC 8 clickable
hyperlink** (pi supports OSC 8; tmux may need `allow-passthrough on`); click opens your
Windows browser. `/peek-stop` to kill it. No interop on this box (no /mnt/c), so a link is
the only handoff.

**AGENTS.md peek-awareness (v7, phase 1):** add a rule to `~/.pi/agent/AGENTS.md` — when I
create an artifact, display it inline in the TUI when easy (text/md/code); when not
(images, html, video, pdf, anything binary), hand you a pi-peek link to review. The
extension supports this by (a) injecting the running server's URL + token into context so
the agent can emit links, and (b) registering a small `peek` tool that registers an
artifact and returns its URL. **Lifecycle (v7):** extension owns it — kill the server on
`session_shutdown` (covers quit/reload/new/fork, verified in pi extension docs) and on
`session_start` with reason new/resume, so a fresh session never inherits a stale server.

## 1.5 Review pass 2026-12-26 (v5): confirmed bugs + improvements

Bugs (all curl-verified against the running server):

1. **Traversal hole in index route.** `resolveSafe` only guards `/view` + `/file`; the
   directory-listing branch doesn't. `GET /..%2f` listed all of `/home/isaac` (.pi/ incl.
   auth.json, .bash_history, strata-data). Fix: run index's dir through `resolveSafe`.
2. **Start-or-reuse specified but not implemented.** Second instance on a live port dies
   with EADDRINUSE instead of printing the existing URL. Superseded by v7's ephemeral port:
   a second instance just takes a fresh port; reuse becomes the extension's job (check
   `state.json` pid alive → reuse, else spawn).
3. **Crumb `..` always points at root**, not parent — nested dirs have no way up.
   Fix: real breadcrumb trail of escaped path segments.
4. **`/file/` bypasses the iframe sandbox.** Direct `/file/foo.html` runs same-origin on
   :8765 and can fetch every other file. Agent-generated HTML is the untrusted-ish content.
   Fix: serve raw HTML with `Content-Disposition: attachment`, or proxy through the
   opaque-origin sandbox route only.
5. **No size cap on text views.** `await f.text()` on a 2 GB log OOMs the one Bun process.
   Fix: cap ~10 MB, truncate with a `[truncated]` marker.
6. **`listDir` 500s on dangling symlinks** (`statSync` throws, kills whole listing).
   Fix: skip entries whose stat throws.
7. **No cache-control / live refresh.** Agents rewrite artifacts constantly; browser serves
   stale bytes, no auto-refresh. (See improvement 1.)

Improvements (accepted):

1. **SSE auto-refresh — pull forward into phase 0.6.** `fs.watch` on root → EventSource →
   reload current view when the artifact changes. open-artifacts' (88★) core UX; ~30 lines.
2. **Artifact index page instead of raw dir listing — minimal version in phase 0.6.**
   Landing page = artifacts touched in last N hours by mtime (no extension needed); the
   write/edit-tool-call registry stays phase 2. This is the "why not miniserve" answer.
3. **Markdown rendered, not `<pre>`** — `marked` (already picked) with rendered/raw toggle
   per view page; md is the most common agent artifact.
4. **`<video>`/`<audio>` in `kind()`** — mp4/webm/mp3/wav one-liner; the handoff layer *is*
   a browser, so "video = handoff-only" was wrong.
5. **URL token auth** (in spec above).
6. **Dir download-as-zip** (tiny store-only zip, ~40 lines, zero deps) + human-readable
   sizes in the listing table.
7. **Misc:** extensionless files (`README`) sniff as text, not `bin`; crumb shows full
   escaped path trail (part of bug 3).

## 2. Phases

- **Phase 0.5 — DONE 2026-12-26:** `~/pi-peek/server.ts` (one Bun file, zero deps) built and
  curl-tested (index/view/file 200, encoded traversal 403, missing 404); verified live from
  the Windows browser (WSL2 localhost forwarding); dark theme + cassette glyph applied;
  server stopped (`kill` by port pid), restart with
  `bun ~/pi-peek/server.ts <dir> [port]`. Bugs fixed en route: `Bun.resolveSync` is a module
  resolver, not a path normalizer (use `node:path`); index branch crashed on nonexistent dirs.
- **Phase 0.6 — queued:** fix bugs 1–7; add SSE auto-refresh (imp 1), mtime artifact index
  (imp 2), marked rendering + toggle (imp 3), video/audio (imp 4), token auth (imp 5),
  dir-zip + human sizes (imp 6), extensionless sniff (imp 7). Still one Bun file, zero deps
  (marked vendored or via npm — it clears the dependency bar easily either way).
- **Phase 1:** pi extension `/peek` + `/peek-stop`, OSC 8 links (with `?t=` token),
  ephemeral port + state.json, auto start/stop via `session_shutdown` / `session_start`
  reasons, and the AGENTS.md peek-awareness rule (inline text, link for the rest).
- **Phase 2:** xlsx viewer (SheetJS → table), docx (mammoth), artifact registry (watch
  write/edit tool calls; versioned artifacts), read-only session history from JSONL.

No phase 3: pi-peek is purely artifact files. Browser streaming (CDP screencast), KasmVNC
pane, connectOverCDP bridge, and the full transcript UI are cut — that's pi-web/cockpit
territory, not this.

## 3. Research digest (condensed)

- **Handoff servers:** miniserve (svenstaro), static-web-server, caddy `file_server`, npm
  `serve`/`http-server` all do one-shot static serving; none render markdown/xlsx or know
  about agent artifacts. Ours = same idea + agent-aware per-type pages + OSC 8 handoff.
- **TUI media practice (industry):** three layers — inline graphics (kitty/sixel/iTerm2
  protocols; converters chafa/catimg/bicat; tmux needs passthrough; pi speaks kitty/iterm2
  natively, Claude Code shows `[Image]` placeholders with community mods, opencode via
  plugins, Codex CLI added inline images), text rendering (pdftotext, pandoc/mammoth,
  glow/bat, openpyxl tables), and external-viewer handoff (the common layer: xdg-open/
  wslview; on WSL2 localhost forwarding / WSLg windows / \\wsl$ paths). Video only exists
  in the handoff layer (mpv window or browser).
- **This box's gaps (verified):** no /mnt/c → no wslview/explorer handoff; /mnt/wslg has no
  wayland socket → GUI viewer windows dead; tmux 3.5a without passthrough; terminal likely
  Windows Terminal (sixel only, pi doesn't speak sixel natively). localhost handoff sidesteps
  all four.
- **pi ecosystem precedent:** pi-webman (loopback web cockpit as a pi package — 2★, reference
  only), @jmfederico/pi-web (1,009★, 7.8k dl/wk — solid), pitago (TUI over RPC), pi-chrome /
  betterwright / narumitw CDP tools (browser side). Dependency rule: ≳100★ or ≳1k npm dl/wk,
  push within ~2 weeks, identifiable maintainer; below that = reference/vendor only.
- **Viewer libs (all clear the bar):** SheetJS (xlsx→table), mammoth (docx→html), marked
  (md), shiki (code); chafa + poppler-utils as system packages for the TUI-side fallback.
- **Artifact iframe sandbox:** `allow-scripts` alone (opaque origin); the
  `allow-scripts`+`allow-same-origin` srcdoc combo is a documented escape vector.

## 3.5 Similar projects (adoption-audited 2026-12-26)

| Project | What it does | Traction | Verdict |
|---|---|---|---|
| **agent-markdown-preview** (omaclaren) | Browser previews of Claude Code / Codex / **Pi** / OpenCode session histories; reads existing session files, zero agent config; equations + diagrams | 2★, 92 dl/wk, pushed Dec 2 | reference-only; the "read history, no config" idea is exactly ours |
| **open-artifacts** (coda0HQ, artifactserver.com) | Self-hosted Claude-Code-artifacts: agents publish self-contained HTML/MD to shareable URLs, passwords, live updates as project evolves | 88★, pushed Nov 13 | reference for publish/version/share model |
| **open-artifacts** (mayfer) | Claude artifacts clone; esbuild-wasm bundling runs in-browser | 215★ but stale (Feb 2025) | reference for in-browser bundling |
| **pi-peek** (Yeshwanthyk) | TUI keyboard overlay scrollback browser — same name, different concept | 0★, 24 dl/wk, stale since May | name collision only |
| **pi-webman / @jmfederico/pi-web / pitago** | Web cockpit / browser control surface / TUI-over-RPC frontends for pi | 2★ / 1,009★ / 39★ | pi-web reference-only; pi-web solid |
| **miniserve / static-web-server / caddy file_server / npm serve** | One-shot static file servers | mature | our server.ts = same idea + agent-aware per-type pages + OSC 8 handoff |
| **wslu wslview / mkletri wslopen / wsl-open-win-browser** | Open URLs/files in Windows apps from WSL via interop | wslu is the standard; wslopen fixes UNC-path refusal | blocked here (no /mnt/c → no interop binaries); revisit if automount is enabled |

WSL handoff notes: `explorer.exe <url>` is instant vs wslview's slow powershell path
(superuser); wslopen's point is that some Windows apps refuse `\\wsl.localhost\\` UNC paths —
irrelevant for us because we hand off **localhost URLs**, not files, which every browser and
WSL2 forwarding mode handles.

## 4. Decisions log

- Name: **pi-peek** (not pi-deck — deck was the full-UI idea, peek is the tool). npm
  `pi-peek` is a different stalled scrollback overlay; we never publish (v7), moot.
- Handoff = **localhost URL**, not file paths: sidesteps missing /mnt/c interop, wslview's
  powershell slowness, and Windows apps' UNC-path refusal.
- Dark theme default; cassette SVG glyph in header.
- TUI stays the working surface; pi-peek is the side door.
- Dependency rule: ≳100★ or ≳1k npm dl/wk + push within ~2 weeks + identifiable maintainer;
  below that, reference/vendor only (pi-webman 2★ and agent-markdown-preview 2★ qualify as
  reference-only).
- v5 (2026-12-26): re-review found 7 real bugs (worst: index-route traversal leaks all of
  $HOME incl. ~/.pi) + 7 accepted improvements; phase 0.6 inserted before phase 1.
- SSE auto-refresh + mtime artifact index pull forward from phase 2 into 0.6 — they're the
  differentiator vs plain static servers and cost almost nothing.
- v7 (2026-12-26): ephemeral port (bind 0 + `state.json`), auto start/stop — extension owns
  the server lifecycle, kills on pi exit and on new-session start. AGENTS.md becomes
  peek-aware: text artifacts inline, images/html/etc get a review link. Never publish to
  npm — ever, not even a scoped name; personal system, local + git only.
- pi-only scope (2026-12-26): no MCP server, no agent-skill distribution, no multi-agent
  (Claude Code/Codex/OpenCode) support. Personal side door for pi, not a reusable product;
  phase 1's pi extension is the only integration surface.
- Artifacts-only scope (2026-12-26): phase 3 / the old "deck" cut — no CDP screencast,
  KasmVNC, connectOverCDP bridge, or streaming transcript UI. pi-peek serves artifact files,
  full stop; live browser/session cockpit stuff belongs to pi-web if ever.

## 5. Open questions (for later, not blocking)

- ~~Port strategy~~ — resolved v7: ephemeral + state.json.
- Artifact dir convention: cwd, a `peek/` folder, or per-project auto-detect?
- ~~Publish to npm~~ — resolved v7: never; local + git only.
- TUI-side extras later: sixel images via chafa (needs tmux passthrough + WT 1.22+),
  WSLg revival Windows-side for mpv/pdf windows, /mnt/c automount for wslview.

## 6. Next up — DONE 2026-12-26

1. ~~Phase 0.6~~ DONE: bugs 1–7 fixed (traversal on all routes via realpath containment,
   ephemeral port + state.json, real crumbs, /embed vs /file attachment sandbox split,
   10 MB text cap, dangling-symlink-safe listing, no-cache+ETag) + SSE auto-refresh,
   mtime artifact index, marked rendered/raw toggle, video/audio, token auth, dir-zip +
   human sizes, extensionless sniff.
2. ~~Phase 1~~ DONE: `/peek [dir]` + `/peek-stop`, `peek` tool, OSC 8 markdown link in TUI,
   URL+token injected per-run via before_agent_start, kill-on-session_shutdown + stale
   eviction on session_start, AGENTS.md peek rule. Verified live in tmux: start, reuse,
   registry write from write-tool call, clean exit.
3. ~~Phase 2~~ DONE: xlsx (SheetJS table, 64 MB cap) + docx (mammoth) viewers, artifact
   registry.json from write/edit tool calls (EDITS column on landing page), read-only
   /sessions JSONL history (nested session dirs supported).

Roadmap ends here — no phase 3.