// Tests for the pi-peek extension (../index.ts),
// driven through a mocked ExtensionAPI against the real module + real server.
// Bugs 7-11 + registry regression.
import { test, expect, beforeAll } from "bun:test";
import { spawn } from "bun";
import { join } from "node:path";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";

const EXT = join(import.meta.dir, "..", "index.ts");
const PEEK_HOME = join(import.meta.dir, "..");
const STATE = join(PEEK_HOME, "state.json");
const REGISTRY = join(PEEK_HOME, "registry.json");

const sig = new AbortController().signal;
const EXT_SRC = readFileSync(EXT, "utf8");
let modN = 0;
async function freshExt() {
  // fresh module instance per call: the extension keeps module-level state
  // (child, lastDir), and tests need instances that never spawned the server.
  const f = join(PEEK_HOME, `.ext-instance-${++modN}.ts`);
  writeFileSync(f, EXT_SRC);
  const mod = await import(f);
  const H: any = {};
  const api: any = {
    registerCommand: (n: string, d: any) => (H["cmd:" + n] = d),
    registerTool: (d: any) => (H["tool:" + d.name] = d),
    on: (e: string, fn: any) => ((H[e] ??= []).push(fn)),
    sendMessage: () => {},
  };
  mod.default(api);
  return H;
}

const dir = (name: string) => {
  const d = mkdtempSync(join(tmpdir(), `peek-ext-${name}-`));
  return d;
};
const peek = (H: any) => H["tool:peek"];
const doPeek = (H: any, cwd: string, path: string) =>
  peek(H).execute("tc", { path }, sig, () => {}, { cwd } as any);
const readState = () => JSON.parse(readFileSync(STATE, "utf8"));

const dirA = dir("a");
const dirB = dir("b");
const dirX = dir("x");
const dirY = dir("y");
const dirC = dir("c");
writeFileSync(join(dirB, "report.md"), "# B version\n");
writeFileSync(join(dirX, "report.md"), "# X version\n");
writeFileSync(join(dirY, "report.md"), "# Y version\n");

let shared: any; // extension instance with a live server, reused by later tests
let sharedUrl: string; // URL issued by the first peek

beforeAll(async () => {
  try { rmSync(STATE); } catch {}
  shared = await freshExt();
  const r = await doPeek(shared, dirA, join(dirB, "report.md")); // spawns server rooted at dirA
  sharedUrl = r.details.url;
});

// ---- bug 7: peek re-roots the server whenever cwd != served dir (URLs die) ----
test("bug7: peek from a different cwd reuses the running server (same port+token)", async () => {
  const st1 = readState();
  const r = await doPeek(shared, dirB, join(dirB, "report.md"));
  const st2 = readState();
  expect(st2.port).toBe(st1.port); // currently: killed + respawned on a new port
  expect(st2.token).toBe(st1.token);
  // the URL issued in beforeAll is still alive and serves the file
  const res = await fetch(sharedUrl);
  expect(res.status).toBe(200);
  expect(await res.text()).toContain("B version");
});

// ---- bug 8: staging basename collisions silently overwrite ----
test("bug8: two same-named files from different dirs both survive staging", async () => {
  const rx = await doPeek(shared, dirX, join(dirX, "report.md"));
  const ry = await doPeek(shared, dirY, join(dirY, "report.md"));
  expect(rx.details.url).not.toBe(ry.details.url); // currently identical (same basename)
  const cx = await (await fetch(rx.details.url)).text();
  const cy = await (await fetch(ry.details.url)).text();
  expect(cx).toContain("X version"); // currently: dead port and/or overwritten
  expect(cy).toContain("Y version");
});

// ---- bug 9: staged artifacts invisible on the landing page (dot-skip) ----
test("bug9: index page lists .peek-staging artifacts", async () => {
  const st = readState();
  const html = await (await fetch(`http://127.0.0.1:${st.port}/?t=${st.token}`)).text();
  expect(html).toContain(".peek-staging"); // currently skipped as a dot dir
});

// ---- bug 10: session_shutdown kills another pi session's server ----
test("bug10: shutdown leaves a foreign-owned server alive but kills our own", async () => {
  // foreign: detached via setsid so its ppid is 1, not this process
  const p = spawn({ cmd: ["sh", "-c", "setsid sleep 300 >/dev/null 2>&1 & echo $!"], stdout: "pipe", stderr: "ignore" });
  const foreignPid = parseInt((await new Response(p.stdout).text()).trim(), 10);
  expect(foreignPid).toBeGreaterThan(0);
  writeFileSync(STATE, JSON.stringify({ port: 1, token: "x", pid: foreignPid, dir: dirA }));
  const extForeign = await freshExt(); // child === null, never spawned it
  await extForeign["session_shutdown"][0]({}, {});
  await Bun.sleep(300);
  let alive = true;
  try { process.kill(foreignPid, 0); } catch { alive = false; }
  expect(alive).toBe(true); // currently: SIGTERMed

  // ours: spawned directly by this process (ppid === process.pid)
  const mine = spawn({ cmd: ["sleep", "300"], stdout: "ignore", stderr: "ignore" });
  writeFileSync(STATE, JSON.stringify({ port: 2, token: "y", pid: mine.pid, dir: dirA }));
  const extMine = await freshExt();
  await extMine["session_shutdown"][0]({}, {});
  await Bun.sleep(300);
  let dead = false;
  try { process.kill(mine.pid, 0); } catch { dead = true; }
  expect(dead).toBe(true);
});

// ---- bug 11: before_agent_start replaces the whole system prompt (cache miss) ----
test("bug11: before_agent_start patches systemPromptOptions.sections, no full replacement", async () => {
  try { rmSync(STATE); } catch {}
  const H = await freshExt();
  writeFileSync(join(dirC, "x.md"), "hi");
  await doPeek(H, dirC, join(dirC, "x.md")); // spawn a fresh server + state
  const st = readState();
  const event: any = {
    messageType: "user",
    prompt: "hi",
    systemPrompt: "BASE PROMPT",
    systemPromptOptions: { sections: {} },
  };
  const r = await H["before_agent_start"][0](event, { cwd: dirC });
  // no whole-prompt replacement (cache miss on every token/port change)
  expect(r?.systemPrompt).toBeUndefined(); // currently: full "BASE PROMPT\n\n<pi-peek>..." string
  const sec = event.systemPromptOptions.sections["pi-peek"];
  expect(sec).toBeDefined();
  expect(sec).toContain(`localhost:${st.port}`);
});

// ---- registry regression: write/edit tool calls still tracked ----
test("registry: write tool_call recorded under served dir", async () => {
  try { rmSync(REGISTRY); } catch {}
  const st = readState();
  const H = await freshExt();
  writeFileSync(join(st.dir, "note.md"), "n");
  await H["tool_call"][0]({ toolName: "write", input: { path: "note.md" } }, { cwd: st.dir });
  const reg = JSON.parse(readFileSync(REGISTRY, "utf8"));
  expect(reg["note.md"]).toBeDefined();
  expect(reg["note.md"].edits).toBe(1);
});

// ---- bug 17: concurrent peek tool calls race on server spawn (pi runs siblings in parallel) ----
test("bug17: two concurrent peek calls share one server", async () => {
  try { rmSync(STATE); } catch {}
  const H = await freshExt();
  const d1 = dir("r1"), d2 = dir("r2");
  writeFileSync(join(d1, "one.txt"), "one");
  writeFileSync(join(d2, "two.txt"), "two");
  const [a, b] = await Promise.allSettled([
    H["tool:peek"].execute("c1", { path: join(d1, "one.txt") }, sig, () => {}, { cwd: d1 } as any),
    H["tool:peek"].execute("c2", { path: join(d2, "two.txt") }, sig, () => {}, { cwd: d2 } as any),
  ]);
  // currently: call 1 rejects with "failed to start (no state.json)" after 5s —
  // both callers saw empty state, both spawned, second overwrote state.json
  expect(a.status).toBe("fulfilled");
  expect(b.status).toBe("fulfilled");
  if (a.status === "fulfilled" && b.status === "fulfilled") {
    const sa = new URL(a.value.details.url), sb = new URL(b.value.details.url);
    expect(sa.port).toBe(sb.port); // one server, not two
    expect((await fetch(sa.href)).status).toBe(200);
    expect((await fetch(sb.href)).status).toBe(200); // out-of-tree file staged, still servable
  }
});

// ---- bug 18: session_start of a second pi session kills the first session's live server ----
test("bug18: session_start reuses a live foreign server instead of killing it", async () => {
  const st = readState(); // server spawned by bug17's extension instance
  const H2 = await freshExt(); // simulates a second pi session starting up
  await H2["session_start"][0]({}, {});
  await Bun.sleep(200);
  let alive = true;
  try { process.kill(st.pid, 0); } catch { alive = false; }
  expect(alive).toBe(true); // currently SIGTERMed
  expect(existsSync(STATE)).toBe(true); // currently state.json deleted
  expect((await fetch(`http://127.0.0.1:${st.port}/?t=${st.token}`)).status).toBe(200);
});

// ---- bug 19: registry loses entries when two pi processes write concurrently ----
test("bug19: registry keeps every key under two-process concurrent writes", async () => {
  try { rmSync(REGISTRY); } catch {}
  const workers: string[] = [];
  for (const p of ["A", "B"]) {
    const wf = join(import.meta.dir, `.race-${p}.ts`);
    await Bun.write(wf, `
const mod = await import(${JSON.stringify(EXT)});
const H: any = {};
mod.default({
  registerCommand() {}, registerTool() {},
  on(e: string, fn: any) { (H[e] ??= []).push(fn); },
  sendMessage() {},
});
for (let i = 0; i < 40; i++) {
  H["tool_call"][0]({ toolName: "write", input: { path: "${p}" + i + ".md" } }, { cwd: "/tmp" });
}
`);
    workers.push(wf);
  }
  const wA = Bun.spawn(["bun", "run", workers[0]], { stdout: "ignore", stderr: "ignore" });
  const wB = Bun.spawn(["bun", "run", workers[1]], { stdout: "ignore", stderr: "ignore" });
  const [ea, eb] = await Promise.all([wA.exited, wB.exited]);
  expect(ea).toBe(0);
  expect(eb).toBe(0);
  const reg = JSON.parse(readFileSync(REGISTRY, "utf8"));
  const keys = Object.keys(reg);
  // currently: read-modify-write on the shared file interleaves, ~30% of entries lost
  expect(keys.length).toBe(80);
  expect(keys.filter((k) => k.includes("/A")).length).toBe(40);
  expect(keys.filter((k) => k.includes("/B")).length).toBe(40);
  for (const w of workers) rmSync(w, { force: true });
});
test("an old state.json never gets an unrelated program killed", async () => {
  const other = spawn({ cmd: ["sleep", "300"], stdout: "ignore", stderr: "ignore" });
  writeFileSync(STATE, JSON.stringify({ port: 1, token: "x", pid: other.pid, dir: dirA }));
  const ext = await freshExt();
  await ext["session_start"][0]({}, {});
  await Bun.sleep(300);
  expect(other.exitCode).toBeNull();
  expect(other.signalCode).toBeNull();
  expect(existsSync(STATE)).toBe(false);
  other.kill();
});

test("a registry lock left by a crash doesn't hold up edits", async () => {
  const lock = `${REGISTRY}.lock`;
  mkdirSync(lock, { recursive: true });
  utimesSync(lock, 1, 1);
  const ext = await freshExt();
  const t0 = Date.now();
  await ext["tool_call"][0]({ toolName: "edit", input: { path: "q" } }, { cwd: dirA });
  expect(Date.now() - t0).toBeLessThan(1000);
  expect(existsSync(lock)).toBe(false);
});
