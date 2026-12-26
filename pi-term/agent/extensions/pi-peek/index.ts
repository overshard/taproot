// pi-peek extension — starts/reuses the ../server.ts side-door server,
// prints token'd localhost URLs as clickable links, and keeps the server lifecycle
// tied to the pi session (kill on shutdown, evict stale on session_start).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { spawn, sleepSync, type Subprocess } from "bun";
import { readFileSync, writeFileSync, unlinkSync, existsSync, renameSync, mkdirSync, copyFileSync, cpSync, statSync, rmdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, relative, join, basename } from "node:path";
import { homedir } from "node:os";

const PEEK_HOME = import.meta.dir;
const STATE_FILE = `${PEEK_HOME}/state.json`;
const SERVER = `${PEEK_HOME}/server.ts`;
const REGISTRY = `${PEEK_HOME}/registry.json`;
const REG_LOCK = `${REGISTRY}.lock`;

type State = { port: number; token: string; pid: number; dir: string };

let child: Subprocess | null = null;
let lastDir: string | null = null;
// bug 17: pi runs sibling tool calls concurrently; without this two parallel
// peek calls both see empty state, both spawn, and one caller times out on a
// state.json the other server overwrote
let spawning: Promise<State> | null = null;

function readState(): State | null {
  try {
    const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (typeof s?.port === "number" && typeof s?.token === "string") return s;
  } catch {}
  return null;
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// A pid from an old state.json can belong to another program after a crash or a
// reboot, so only signal one that's running our server.
function isServer(pid: number): boolean {
  try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(SERVER); } catch { return false; }
}

async function urlReachable(s: State): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${s.port}/?t=${encodeURIComponent(s.token)}`, { signal: AbortSignal.timeout(1500) });
    return r.status === 200;
  } catch { return false; }
}

async function ensureServer(dir: string, opts: { reroot?: boolean } = {}): Promise<{ state: State; spawned: boolean }> {
  const s = readState();
  // bug 7: reuse any live server — out-of-tree paths get staged instead of
  // re-rooting (which used to change port+token and kill every URL already issued)
  if (s && pidAlive(s.pid) && (await urlReachable(s))) {
    if (!opts.reroot || resolve(s.dir) === resolve(dir)) return { state: s, spawned: false };
    if (isServer(s.pid)) { try { process.kill(s.pid, "SIGTERM"); } catch {} }
  }
  if (!spawning) {
    spawning = (async () => {
      const proc = spawn({ cmd: ["bun", "run", SERVER, dir], stdout: "ignore", stderr: "ignore", cwd: PEEK_HOME });
      child = proc;
      for (let i = 0; i < 50; i++) {
        await Bun.sleep(100);
        const ns = readState();
        if (ns && ns.pid === proc.pid) return ns;
        if (proc.exitCode !== null) throw new Error(`pi-peek server exited (code ${proc.exitCode})`);
      }
      throw new Error("pi-peek server failed to start (no state.json)");
    })().finally(() => { spawning = null; });
  }
  return { state: await spawning, spawned: true };
}

// bug 10: state.json may point at a server another pi session spawned; only
// kill it when we own it (we spawned it, or it's a direct child of this process)
function ownsState(s: State): boolean {
  if (child && child.pid === s.pid) return true;
  try {
    const stat = readFileSync(`/proc/${s.pid}/stat`, "utf8");
    const ppid = Number(stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[1]);
    return ppid === process.pid;
  } catch { return false; }
}

function killServer() {
  const s = readState();
  const mine = child?.pid ?? (s && pidAlive(s.pid) && ownsState(s) ? s.pid : null);
  if (mine && pidAlive(mine)) { try { process.kill(mine, "SIGTERM"); } catch {} }
  if (s && mine && s.pid === mine) { try { unlinkSync(STATE_FILE); } catch {} }
  child = null;
}

function fileUrl(s: State, p: string): string {
  const rel = relative(s.dir, p);
  if (!rel || rel.startsWith("..")) return `http://localhost:${s.port}/?t=${encodeURIComponent(s.token)}`;
  return `http://localhost:${s.port}/view/${rel.split("/").map(encodeURIComponent).join("/")}?t=${encodeURIComponent(s.token)}`;
}

// bug (2026-12-25 test): out-of-tree paths (e.g. /tmp) fell back to the root
// index URL. Stage them into <servedir>/.peek-staging so they're servable.
function stageOutOfTree(s: State, p: string): string {
  const stageDir = join(s.dir, ".peek-staging");
  mkdirSync(stageDir, { recursive: true });
  // bug 8: hash the source path so same-named files from different dirs don't clobber
  const h = createHash("sha1").update(p).digest("hex").slice(0, 8);
  const target = join(stageDir, `${h}-${basename(p)}`);
  if (statSync(p).isDirectory()) cpSync(p, target, { recursive: true });
  else copyFileSync(p, target);
  return target;
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("peek", {
    description: "Start or reuse the pi-peek server; print a clickable localhost URL",
    handler: async (args, ctx) => {
      const dir = args.trim() ? resolve(args.trim().replace(/^~(?=\/|$)/, homedir())) : ctx.cwd;
      try {
        // explicit /peek <dir> re-roots the server; bare /peek just reuses whatever is live
        const { state, spawned } = await ensureServer(dir, { reroot: !!args.trim() });
        const url = `http://localhost:${state.port}/?t=${encodeURIComponent(state.token)}`;
        pi.sendMessage(
          {
            customType: "peek",
            content: `pi-peek ${spawned ? "started" : "reused"} for \`${state.dir}\`\n\n[▶ Open PI-PEEK](${url})\n\n${url}`,
            display: true,
          },
        );
        ctx.ui.notify(`pi-peek: ${url}`, "info");
      } catch (e) {
        ctx.ui.notify(`pi-peek failed: ${e instanceof Error ? e.message : String(e)}`, "error");
      }
    },
  });

  pi.registerCommand("peek-stop", {
    description: "Stop the pi-peek server",
    handler: async (_args, ctx) => {
      const had = readState();
      killServer();
      ctx.ui.notify(had ? "pi-peek stopped" : "pi-peek was not running", "info");
    },
  });

  pi.registerTool({
    name: "peek",
    label: "Peek",
    description: "Register a file or directory as a pi-peek artifact and get its localhost browser URL for the user to review",
    promptSnippet: "Get a localhost browser URL for an artifact (image, html, pdf, md, video) the user should review",
    promptGuidelines: ["Use the peek tool when you create a binary/visual artifact (image, html page, chart, video, pdf) so the user gets a clickable localhost review link."],
    parameters: Type.Object({
      path: Type.String({ description: "File or directory path (absolute, or relative to cwd)" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const p = resolve(ctx.cwd, params.path);
      if (!existsSync(p)) {
        return { content: [{ type: "text", text: `peek: path does not exist: ${p}` }], details: { error: "missing" } };
      }
      const { state } = await ensureServer(ctx.cwd);
      const rel = relative(state.dir, p);
      const target = !rel || rel.startsWith("..") ? stageOutOfTree(state, p) : p;
      const url = fileUrl(state, target);
      return {
        content: [{ type: "text", text: `pi-peek URL (give this to the user): ${url}` }],
        details: { url },
      };
    },
  });

  // Inject the running server URL + token so the agent can emit review links (v7).
  pi.on("before_agent_start", async (event) => {
    const s = readState();
    if (!s || !pidAlive(s.pid)) return;
    if (!(await urlReachable(s))) return;
    const text =
      `A pi-peek server is serving \`${s.dir}\` at http://localhost:${s.port}/?t=${s.token}. ` +
      `When you create a user-facing artifact (image, html page, chart, video, pdf), hand the user a review link: ` +
      `http://localhost:${s.port}/view/<relative-path>?t=${s.token} (or call the peek tool). ` +
      `Plain text artifacts can stay inline in the TUI. The landing page lists recent artifacts.`;
    // bug 11: patch just our section instead of replacing the whole prompt
    // (whole-prompt replacement = cache miss whenever port/token change)
    if (event.systemPromptOptions) {
      event.systemPromptOptions.sections ??= {};
      event.systemPromptOptions.sections["pi-peek"] = text;
      return;
    }
    return { systemPrompt: event.systemPrompt + `\n\n<pi-peek>\n${text}\n</pi-peek>` };
  });

  // v7 lifecycle: a live, reachable server is reusable (same philosophy as
  // ensureServer) — only evict dead/unreachable ones. Unconditionally killing
  // foreign servers here used to stomp a concurrent pi session's live server
  // and kill every URL it had issued (bug 18).
  pi.on("session_start", async (_event, _ctx) => {
    const s = readState();
    if (!s) return;
    if (pidAlive(s.pid) && (await urlReachable(s))) return;
    if (isServer(s.pid)) { try { process.kill(s.pid, "SIGTERM"); } catch {} }
    try { unlinkSync(STATE_FILE); } catch {}
  });

  // Phase 2: artifact registry — track write/edit tool calls into registry.json,
  // which the server's landing page reads for the EDITS column.
  // bug 19: registry.json is shared by all pi sessions; a plain read-modify-write
  // interleaves across processes and silently drops entries, so serialize with a
  // mkdir lock (atomic) and retry.
  const withRegistry = <T>(fn: (reg: Record<string, { edits: number; firstSeen: number; lastSeen: number }>) => T): T => {
    let locked = false;
    for (let i = 0; i < 100 && !locked; i++) {
      try { mkdirSync(REG_LOCK); locked = true; } catch {
        // Held for milliseconds, so an old one was left by a crash.
        try { if (Date.now() - statSync(REG_LOCK).mtimeMs > 5000) { rmdirSync(REG_LOCK); continue; } } catch {}
        sleepSync(25);
      }
    }
    try {
      let reg: Record<string, { edits: number; firstSeen: number; lastSeen: number }> = {};
      try { reg = JSON.parse(readFileSync(REGISTRY, "utf8")); } catch {}
      const out = fn(reg);
      const tmp = `${REGISTRY}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(reg, null, 1));
      renameSync(tmp, REGISTRY);
      return out;
    } finally {
      if (locked) { try { rmdirSync(REG_LOCK); } catch {} }
    }
  };
  const recordArtifact = (p: string, fallbackDir: string) => {
    try {
      const s = readState();
      const dir = s?.dir ?? lastDir ?? fallbackDir;
      const rel = relative(dir, p);
      const key = rel && !rel.startsWith("..") ? rel : p;
      withRegistry((reg) => {
        const now = Date.now();
        const e = reg[key] ?? { edits: 0, firstSeen: now, lastSeen: now };
        reg[key] = { edits: e.edits + 1, firstSeen: e.firstSeen, lastSeen: now };
      });
      lastDir = dir;
    } catch {}
  };
  pi.on("tool_call", async (event, ctx) => {
    const name = event.toolName;
    if (name !== "write" && name !== "edit") return; // pi has no multiedit tool
    const args = event.input as { path?: string; filePath?: string } | undefined;
    const p = args?.path ?? args?.filePath;
    if (p) recordArtifact(resolve(ctx.cwd, p), ctx.cwd);
  });

  pi.on("session_shutdown", async () => {
    killServer();
  });
}