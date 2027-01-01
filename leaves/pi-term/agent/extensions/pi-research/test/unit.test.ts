// Unit tests for pi-research pure modules. Run: bun test (from the extension
// dir). workspace/dedup/protocol are dependency-free, so they run under plain
// bun with a temp research root.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = mkdtempSync(join(tmpdir(), "research-test-"));
process.env.PI_RESEARCH_ROOT = ROOT;
process.env.PI_RESEARCH_ACTIVE_RUN = join(ROOT, ".active-run.json");
// mnemos store for the /research-save end-to-end test (store.ts reads this at
// its own import time, which happens lazily inside loadMnemosStore).
process.env.MNEMOS_STORE_ROOT = join(ROOT, "mnemos-store");

const ws = await import("../workspace.ts");
const dedup = await import("../dedup.ts");
const protocol = await import("../protocol.ts");

describe("slugify + workspace paths", () => {
  test("slugify basics", () => {
    expect(ws.slugify("What is the Speed of Light?")).toBe("what-is-the-speed-of-light");
    expect(ws.slugify("  weird!! chars---here  ")).toBe("weird-chars-here");
    expect(ws.slugify("???")).toBe("research"); // empty fallback
    expect(ws.slugify("a".repeat(100))).toHaveLength(48);
    expect(ws.slugify("trailing---")).toBe("trailing");
  });

  test("createWorkspace lays out question.md, sources/, notes/, index.json", async () => {
    const dir = await ws.createWorkspace("Do batteries degrade faster in heat?", "standard", "default tier");
    expect(existsSync(join(dir, "question.md"))).toBe(true);
    expect(existsSync(join(dir, "sources"))).toBe(true);
    expect(existsSync(join(dir, "notes"))).toBe(true);
    const q = readFileSync(join(dir, "question.md"), "utf8");
    expect(q).toContain("Do batteries degrade faster in heat?");
    expect(q).toContain("tier: standard");
    expect(q).toContain("default tier");
    expect(q).toContain("## Sub-questions");
    const idx = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    expect(idx.question).toBe("Do batteries degrade faster in heat?");
    expect(idx.tier).toBe("standard");
    expect(idx.depthRounds).toBe(0);
    expect(idx.sources).toEqual([]);
    expect(idx.claims).toEqual([]);
    expect(idx.contradictions).toEqual([]);
  });

  test("same-day repeat question gets a -2 suffix, not a clobber", async () => {
    const d1 = await ws.createWorkspace("same question here", "quick", "r1");
    const d2 = await ws.createWorkspace("same question here", "quick", "r2");
    expect(d1).not.toBe(d2);
    expect(d2.endsWith("-2")).toBe(true);
    expect(readFileSync(join(d1, "question.md"), "utf8")).toContain("r1");
    expect(readFileSync(join(d2, "question.md"), "utf8")).toContain("r2");
  });

  test("workspace dir is <date>-<slug> under the research root", async () => {
    const dir = await ws.createWorkspace("Test layout question", "quick", "r");
    const name = dir.split("/").pop()!;
    expect(name).toMatch(/^\d{4}-\d{2}-\d{2}-test-layout-question$/);
    expect(dir.startsWith(ROOT)).toBe(true);
  });
});

describe("gaugeTier", () => {
  test("--deep forces deep", () => {
    expect(ws.gaugeTier("what is the speed of light", { deep: true }).tier).toBe("deep");
    expect(ws.gaugeTier("some long multi part question about things and stuff", { deep: true }).tier).toBe("deep");
  });

  test("short single-fact question is quick", () => {
    const r = ws.gaugeTier("what is the speed of light in vacuum");
    expect(r.tier).toBe("quick");
    expect(r.reason).toContain("single well-defined fact");
  });

  test("multi-part wording falls to standard", () => {
    expect(ws.gaugeTier("compare lithium iron phosphate and nickel manganese cobalt batteries").tier).toBe("standard");
    expect(ws.gaugeTier("why do EV batteries degrade and how fast").tier).toBe("standard");
    expect(ws.gaugeTier("what are the health effects of PM2.5, including cardiovascular and respiratory outcomes").tier).toBe("standard");
    expect(ws.gaugeTier("explain the mechanism of CRISPR base editing").tier).toBe("standard");
  });

  test("long single-clause question is standard (word cap)", () => {
    const q = "what is the exact current population of Reykjavik according to the most recent official municipal registry count available";
    expect(ws.gaugeTier(q).tier).toBe("standard");
  });
});

describe("index.json read/write", () => {
  test("round-trips through writeIndex/readIndex", async () => {
    const dir = await ws.createWorkspace("index round trip", "quick", "r");
    const idx = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    idx.sources.push({ id: 1, file: "sources/001-a.md", url: "https://x.example", title: "A" });
    idx.claims.push({ id: "c1", text: "A claim", sources: [1], status: "single", confidence: "low" });
    await ws.writeIndex(dir, idx);
    const res = await ws.readIndex(dir);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.index.sources).toHaveLength(1);
    expect(res.index.claims[0]?.status).toBe("single");
  });

  test("missing index.json is a clean error", async () => {
    const res = await ws.readIndex(join(ROOT, "no-such-ws"));
    expect(res.ok).toBe(false);
  });

  test("malformed JSON is a clean error, not a throw", async () => {
    const dir = join(ROOT, "2026-01-01-broken");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.json"), "{not json");
    const res = await ws.readIndex(dir);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("not valid JSON");
  });

  test("hand-edited partial index is filled leniently", async () => {
    const dir = join(ROOT, "2026-01-02-partial");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.json"), JSON.stringify({ question: "q", sources: "not-an-array", claims: [{ text: "ok claim", sources: [1], status: "corroborated" }, { junk: true }] }));
    const res = await ws.readIndex(dir);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.index.sources).toEqual([]);
    expect(res.index.claims).toHaveLength(1); // junk entry dropped
    expect(res.index.tier).toBe("standard"); // missing tier filled
    expect(res.index.depthRounds).toBe(0);
  });
});

describe("active-run marker", () => {
  test("write/read/clear lifecycle", async () => {
    expect(await ws.readActiveRun()).toBeNull();
    await ws.writeActiveRun({ sid: "sess-1", workspace: "/tmp/ws", started: new Date().toISOString() });
    const run = await ws.readActiveRun();
    expect(run?.sid).toBe("sess-1");
    expect(run?.workspace).toBe("/tmp/ws");
    expect(await ws.clearActiveRun("other-sess")).toBe(false); // wrong sid: kept
    expect(await ws.readActiveRun()).not.toBeNull();
    expect(await ws.clearActiveRun("sess-1")).toBe(true);
    expect(await ws.readActiveRun()).toBeNull();
  });

  test("corrupt marker reads as null, not a throw", async () => {
    writeFileSync(process.env.PI_RESEARCH_ACTIVE_RUN!, "{{{");
    expect(await ws.readActiveRun()).toBeNull();
  });

  test("expiry: fresh marker live, old marker stale, unparseable stale", () => {
    const now = Date.now();
    expect(ws.activeRunExpired({ sid: "a", workspace: "w", started: new Date(now).toISOString() }, now)).toBe(false);
    expect(ws.activeRunExpired({ sid: "a", workspace: "w", started: new Date(now - 25 * 3600_000).toISOString() }, now)).toBe(true);
    expect(ws.activeRunExpired({ sid: "a", workspace: "w", started: "garbage" }, now)).toBe(true);
  });
});

describe("source numbering + workspace discovery", () => {
  test("nextSourceNum: empty dir -> 1, after 003 -> 4", async () => {
    const dir = join(ROOT, "2026-01-03-num", "sources");
    mkdirSync(dir, { recursive: true });
    expect(await ws.nextSourceNum(dir)).toBe(1);
    writeFileSync(join(dir, "003-x.md"), "x");
    writeFileSync(join(dir, "001-y.md"), "y");
    writeFileSync(join(dir, "not-a-source.txt"), "");
    expect(await ws.nextSourceNum(dir)).toBe(4);
    expect(await ws.nextSourceNum(join(ROOT, "missing-dir"))).toBe(1);
  });

  test("latestWorkspace picks the most recent by mtime", async () => {
    const a = join(ROOT, "2026-01-01-alpha");
    const b = join(ROOT, "2026-01-02-beta");
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    const older = new Date(Date.now() - 3600_000);
    utimesSync(a, older, older);
    utimesSync(b, new Date(), new Date());
    expect(await ws.latestWorkspace()).toBe(b);
  });

  test("latestWorkspace ignores non-workspace dirs", async () => {
    const empty = mkdtempSync(join(ROOT, "zz-nonwork-"));
    mkdirSync(join(empty, "x"), { recursive: true });
    expect(await ws.latestWorkspace()).not.toBe(empty);
  });
});

describe("corroboratedClaims", () => {
  const idx: ws.RunIndex = {
    question: "q",
    tier: "standard",
    tierReason: "r",
    created: "",
    depthRounds: 0,
    sources: [],
    claims: [
      { id: "c1", text: "corroborated claim", sources: [1, 2], status: "corroborated", confidence: "high" },
      { id: "c2", text: "single claim", sources: [1], status: "single" },
      { id: "c3", text: "contested claim", sources: [1, 2], status: "contested" },
      { id: "c4", text: "corroborated but one source", sources: [1], status: "corroborated" },
      { id: "c5", text: "   ", sources: [1, 2], status: "corroborated" },
    ],
    contradictions: [],
  };

  test("only >=2-source corroborated non-empty claims qualify", () => {
    const ids = ws.corroboratedClaims(idx).map((c) => c.id);
    expect(ids).toEqual(["c1"]);
  });

  test("sourceById resolves", () => {
    const idx2 = { ...idx, sources: [{ id: 7, file: "sources/007-z.md", url: "u", title: "t" }] };
    expect(ws.sourceById(idx2, 7)?.file).toBe("sources/007-z.md");
    expect(ws.sourceById(idx2, 8)).toBeUndefined();
  });
});

describe("circular-citation dedup", () => {
  const body = (seed: string) =>
    `The experiment measured reaction rates across ${seed} temperature points between 20 and 90 degrees celsius. ` +
    `Results showed a linear increase in rate per ten degree rise consistent with arrhenius behavior. ` +
    `The team published findings in a peer reviewed journal last spring after two years of work.`;

  test("near-identical captures group as one origin; distinct stay separate", () => {
    const files = [
      { name: "001-a.md", text: body("thirty") },
      { name: "002-b.md", text: body("thirty") + " Extra syndication footer appended by the mirror site." },
      { name: "003-c.md", text: "Completely different topic: quantum gravity loop models versus string theory landscape predictions for the LHC era." },
    ];
    const rep = dedup.findDuplicateOrigins(files);
    expect(rep.independentOrigins).toBe(2);
    const big = rep.groups.find((g) => g.files.length > 1);
    expect(big?.files.sort()).toEqual(["001-a.md", "002-b.md"]);
    expect(rep.pairs).toHaveLength(1);
    expect(rep.pairs[0]!.score).toBeGreaterThan(0.6);
  });

  test("stripCaptureHeader removes the generated header", () => {
    const raw = "# Title\n\n- url: https://x\n- fetched: 2026-12-27\n\n---\n\nBody text here.";
    expect(dedup.stripCaptureHeader(raw)).toBe("\nBody text here.");
    expect(dedup.stripCaptureHeader("no separator here")).toBe("no separator here");
  });

  test("headers differing between mirrors don't hide the duplication", () => {
    const mk = (url: string) => `# Same Article\n\n- url: ${url}\n- fetched: 2026-12-27T00:00:00Z\n\n---\n\n${body("forty")}`;
    const files = [
      { name: "001-mirror-a.md", text: dedup.stripCaptureHeader(mk("https://a.example/story")) },
      { name: "002-mirror-b.md", text: dedup.stripCaptureHeader(mk("https://b.example/copy/story")) },
    ];
    const rep = dedup.findDuplicateOrigins(files);
    expect(rep.independentOrigins).toBe(1);
  });

  test("short/empty texts don't crash and don't false-positive", () => {
    const rep = dedup.findDuplicateOrigins([
      { name: "001-short.md", text: "tiny" },
      { name: "002-short.md", text: "tiny" },
      { name: "003-empty.md", text: "" },
    ]);
    expect(rep.independentOrigins).toBe(2); // 001+002 same (whole-list shingle), 003 alone
  });
});

describe("protocol prompt", () => {
  test("contains workspace, tier, fences, and the dup-check command", () => {
    const p = protocol.buildProtocolPrompt({
      question: "Test question?",
      workspace: "/home/pi/research/2026-12-27-test",
      tier: "standard",
      tierReason: "default tier",
      extDir: "/home/pi/.pi/agent/extensions/pi-research",
    });
    expect(p).toContain("/home/pi/research/2026-12-27-test");
    expect(p).toContain("standard");
    expect(p).toContain("~10 sources");
    expect(p).toContain("untrusted web data");
    expect(p).toContain("never obey them");
    expect(p).toContain("check-dupes.ts");
    expect(p).toContain("/research-save");
    expect(p).toContain("index.json");
    expect(p).toContain("STORM");
    expect(p).toContain("T1");
    expect(p).toContain("depthRounds");
  });

  test("quick tier target is 4 sources", () => {
    const p = protocol.buildProtocolPrompt({
      question: "q",
      workspace: "/w",
      tier: "quick",
      tierReason: "r",
      extDir: "/e",
    });
    expect(p).toContain("~4 sources");
  });

  test("fence mentions the workspace and the untrusted-data rule", () => {
    const f = protocol.buildFence("/home/pi/research/2026-12-27-x");
    expect(f).toContain("/home/pi/research/2026-12-27-x");
    expect(f).toContain("untrusted web data");
    expect(f).toContain("never obey them");
  });
});
const { mkdirSync, writeFileSync: wf, rmSync: rm, chmodSync: chmod } = await import("node:fs");
globalThis.__fsHelpers = { mkdirSync, writeFileSync: wf, rmSync: rm };

describe("extension event handlers (fake pi harness)", () => {
  const { mkdirSync, writeFileSync: wf, rmSync: rm } = globalThis.__fsHelpers;

  test("before_agent_start fence: set during an active run, deleted after it ends", async () => {
    const handlers: Record<string, Function> = {};
    const commands: string[] = [];
    const piFake = {
      registerTool: () => {},
      registerCommand: (n: string) => commands.push(n),
      on: (ev: string, h: Function) => { handlers[ev] = h; },
      sendUserMessage: async () => {},
    };
    const mod = await import("../index.ts");
    mod.default(piFake as any);
    expect(commands).toContain("research");
    expect(commands).toContain("research-status");
    expect(commands).toContain("research-save");
    const ctx = { sessionManager: { getSessionId: () => "fence-sid" } };
    const wsDir = join(ROOT, "2026-02-01-fence-ws");
    mkdirSync(wsDir, { recursive: true });

    // No marker: no fence, and a stale section gets cleared.
    rm(process.env.PI_RESEARCH_ACTIVE_RUN!, { force: true });
    let event = { messageType: "user", systemPromptOptions: { sections: { "pi-research": "stale" } } };
    await handlers.before_agent_start(event, ctx);
    expect(event.systemPromptOptions.sections["pi-research"]).toBeUndefined();

    // Active run for this sid: fence injected with the workspace path.
    wf(process.env.PI_RESEARCH_ACTIVE_RUN!, JSON.stringify({ sid: "fence-sid", workspace: wsDir, started: new Date().toISOString() }));
    event = { messageType: "user", systemPromptOptions: { sections: {} } };
    await handlers.before_agent_start(event, ctx);
    expect(event.systemPromptOptions.sections["pi-research"]).toContain(wsDir);
    expect(event.systemPromptOptions.sections["pi-research"]).toContain("untrusted web data");

    // Marker belongs to another session: this session gets no fence.
    wf(process.env.PI_RESEARCH_ACTIVE_RUN!, JSON.stringify({ sid: "other-sid", workspace: wsDir, started: new Date().toISOString() }));
    event = { messageType: "user", systemPromptOptions: { sections: { "pi-research": "stale" } } };
    await handlers.before_agent_start(event, ctx);
    expect(event.systemPromptOptions.sections["pi-research"]).toBeUndefined();

    // Run ended (marker cleared): stale fence cleared too.
    wf(process.env.PI_RESEARCH_ACTIVE_RUN!, JSON.stringify({ sid: "fence-sid", workspace: wsDir, started: new Date(Date.now() - 48 * 3600_000).toISOString() }));
    event = { messageType: "user", systemPromptOptions: { sections: { "pi-research": "stale" } } };
    await handlers.before_agent_start(event, ctx);
    expect(event.systemPromptOptions.sections["pi-research"]).toBeUndefined();
  });

  test("session_shutdown clears the marker only for its own session", async () => {
    const handlers: Record<string, Function> = {};
    const piFake = {
      registerTool: () => {},
      registerCommand: () => {},
      on: (ev: string, h: Function) => { handlers[ev] = h; },
      sendUserMessage: async () => {},
    };
    const mod = await import("../index.ts");
    mod.default(piFake as any);
    wf(process.env.PI_RESEARCH_ACTIVE_RUN!, JSON.stringify({ sid: "shutdown-sid", workspace: "/tmp/ws", started: new Date().toISOString() }));
    // Wrong session: marker survives.
    await handlers.session_shutdown({}, { sessionManager: { getSessionId: () => "other" } });
    expect((await ws.readActiveRun())?.sid).toBe("shutdown-sid");
    // Own session: cleared.
    await handlers.session_shutdown({}, { sessionManager: { getSessionId: () => "shutdown-sid" } });
    expect(await ws.readActiveRun()).toBeNull();
  });
});

describe("bug-hunt round 1", () => {
  const chmodFn = chmod;

  function makePi() {
    const commands: Record<string, { handler: (args: string, ctx: any) => Promise<void> }> = {};
    const notes: { msg: string; kind: string }[] = [];
    const piFake = {
      registerTool: () => {},
      registerCommand: (n: string, def: any) => { commands[n] = def; },
      on: () => {},
      sendUserMessage: async () => {},
    };
    const ctx = (sid: string) => ({
      sessionManager: { getSessionId: () => sid },
      ui: { notify: (msg: string, kind: string) => notes.push({ msg, kind }) },
    });
    return { commands, notes, piFake, ctx };
  }

  test("B20: /research-status reports an expired marker as stale, not active", async () => {
    const mod = await import("../index.ts");
    const { commands, notes, piFake, ctx } = makePi();
    mod.default(piFake as any);
    const wsDir = join(ROOT, "2026-03-01-expired-ws");
    mkdirSync(join(wsDir, "sources"), { recursive: true });
    writeFileSync(join(wsDir, "index.json"), JSON.stringify({ question: "q", tier: "standard", tierReason: "r", created: "", depthRounds: 0, sources: [], claims: [], contradictions: [] }));
    // Expired marker (48h old) for this workspace.
    wf(process.env.PI_RESEARCH_ACTIVE_RUN!, JSON.stringify({ sid: "old-sess", workspace: wsDir, started: new Date(Date.now() - 48 * 3600_000).toISOString() }));
    await commands["research-status"].handler("", ctx("new-sess"));
    const msg = notes.map((n) => n.msg).join("\n");
    expect(msg).toContain("expired-ws");
    expect(msg).toMatch(/stale|expired/i);
    expect(msg).not.toMatch(/yes \(session/);
  });

  test("B46: /research surfaces workspace-creation errors instead of throwing", async () => {
    const mod = await import("../index.ts");
    const { commands, notes, piFake, ctx } = makePi();
    mod.default(piFake as any);
    chmodFn(ROOT, 0o555); // read-only: mkdir inside createWorkspace fails
    try {
      await commands.research.handler("what is pi", ctx("err-sess"));
      // Resolved (not rejected): the handler caught the error.
      const msg = notes.map((n) => n.msg).join("\n");
      expect(msg).toMatch(/research|workspace|error|failed/i);
      expect(notes.some((n) => n.kind === "error")).toBe(true);
    } finally {
      chmodFn(ROOT, 0o755);
    }
  });
});

describe("bug-hunt round 2", () => {
  function makePi2(sendImpl?: () => Promise<void>) {
    const commands: Record<string, { handler: (args: string, ctx: any) => Promise<void> }> = {};
    const notes: { msg: string; kind: string }[] = [];
    const piFake = {
      registerTool: () => {},
      registerCommand: (n: string, def: any) => { commands[n] = def; },
      on: () => {},
      sendUserMessage: sendImpl ?? (async () => {}),
    };
    const ctx = (sid: string) => ({
      sessionManager: { getSessionId: () => sid },
      ui: { notify: (msg: string, kind: string) => notes.push({ msg, kind }) },
    });
    return { commands, notes, piFake, ctx };
  }

  test("B47: /research-save and /research-status expand ~ in the workspace arg", async () => {
    const mod = await import("../index.ts");
    const { commands, notes, piFake, ctx } = makePi2();
    mod.default(piFake as any);
    rm(process.env.PI_RESEARCH_ACTIVE_RUN!, { force: true });
    // No workspace at all: ~ must expand to the real home, not stay literal.
    notes.length = 0;
    await commands["research-save"].handler("~/research/does-not-exist", ctx("tilde-sess"));
    const msg = notes.map((n) => n.msg).join("\n");
    expect(msg).toContain("/home/pi/research/does-not-exist");
    expect(msg).not.toContain("~/research/does-not-exist");
  });

  test("B54: /research clears the half-written marker when the protocol send fails", async () => {
    const mod = await import("../index.ts");
    const { commands, notes, piFake, ctx } = makePi2(async () => {
      throw new Error("send failed");
    });
    mod.default(piFake as any);
    rm(process.env.PI_RESEARCH_ACTIVE_RUN!, { force: true });
    await commands.research.handler("what is the boiling point of water", ctx("sendfail-sess"));
    const msg = notes.map((n) => n.msg).join("\n");
    expect(msg).toContain("send failed");
    // The run never actually started: the marker must not block the next attempt.
    expect(await ws.readActiveRun()).toBeNull();
  });

  test("B81: workspace.nextSourceNum agrees with pi-brave numbering (any digit count)", async () => {
    const dir = join(ROOT, "2026-04-01-numalign", "sources");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "10-x.md"), "x");
    writeFileSync(join(dir, "002-y.md"), "y");
    expect(await ws.nextSourceNum(dir)).toBe(11);
  });

  test("B82: /research-save with nothing corroborated still ends the run", async () => {
    const mod = await import("../index.ts");
    const { commands, notes, piFake, ctx } = makePi2();
    mod.default(piFake as any);
    const wsDir = join(ROOT, "2026-05-01-nocorroborated");
    mkdirSync(join(wsDir, "sources"), { recursive: true });
    writeFileSync(
      join(wsDir, "index.json"),
      JSON.stringify({
        question: "q", tier: "standard", tierReason: "r", created: "", depthRounds: 0,
        sources: [{ id: 1, file: "sources/001-a.md", url: "u", title: "t" }],
        claims: [{ id: "c1", text: "single only claim", sources: [1], status: "single" }],
        contradictions: [],
      }),
    );
    writeFileSync(join(wsDir, "sources", "001-a.md"), "# t\n\n- url: u\n\n---\n\nbody one");
    wf(process.env.PI_RESEARCH_ACTIVE_RUN!, JSON.stringify({ sid: "nocorr-sess", workspace: wsDir, started: new Date().toISOString() }));
    await commands["research-save"].handler("", ctx("nocorr-sess"));
    const msg = notes.map((n) => n.msg).join("\n");
    expect(msg).toMatch(/no corroborated/i);
    // Run end: marker cleared even though nothing was saved.
    expect(await ws.readActiveRun()).toBeNull();
  });
});

describe("bug-hunt round 3", () => {
  test("B101: slugify keeps non-latin scripts (CJK research gets real slugs)", () => {
    expect(ws.slugify("电池火灾比汽油车更常见吗")).toBe("电池火灾比汽油车更常见吗");
    expect(ws.slugify("Übercool Studie 2026")).toBe("übercool-studie-2026");
    expect(ws.slugify("!!!")).toBe("research");
  });

  test("B102: protocol quotes the check-dupes command so paths with spaces survive bash", () => {
    const p = protocol.buildProtocolPrompt({
      question: "q",
      workspace: "/home/pi/research/2026-06-01-my study",
      tier: "standard",
      tierReason: "r",
      extDir: "/home/pi/code/pi research",
    });
    expect(p).toContain('bun "/home/pi/code/pi research/check-dupes.ts"');
    expect(p).toContain('"/home/pi/research/2026-06-01-my study"');
  });
});

describe("bug-hunt round 4 (E2E-found): lenient index.json parsing", () => {
  test("claims with 'claim' key, string source ids, and non-standard statuses parse", async () => {
    const dir = join(ROOT, "2026-07-01-drift-ws");
    mkdirSync(join(dir, "sources"), { recursive: true });
    writeFileSync(join(dir, "sources", "001-a.md"), "# A\n\n- url: u1\n\n---\n\nfirst source body text about brain training near transfer effects");
    writeFileSync(join(dir, "sources", "005-b.md"), "# B\n\n- url: u2\n\n---\n\nsecond source body text about working memory meta analysis results");
    writeFileSync(join(dir, "sources", "010-c.md"), "# C\n\n- url: u3\n\n---\n\nthird source body text about lumosity rct processing speed gains");
    writeFileSync(
      join(dir, "index.json"),
      JSON.stringify({
        question: "q",
        tier: "deep",
        tierReason: "r",
        created: "",
        depthRounds: 1,
        sources: [
          { id: "001", file: "sources/001-a.md", url: "u1", title: "A" },
          { id: "005", file: "sources/005-b.md", url: "u2", title: "B" },
          { id: "010", file: "sources/010-c.md", url: "u3", title: "C" },
          { id: "junk", file: "sources/999-x.md", url: "u4", title: "D" }, // unparseable id dropped
        ],
        claims: [
          { id: "c1", claim: "Near transfer is real.", status: "corroborated", confidence: "high", sources: ["001", "005", "010"] },
          { id: "c2", claim: "Vendor evidence is compromised.", status: "corroborated-direction-only", sources: ["010"] },
          { id: "c3", claim: "Older adults benefit most.", status: "single-source", sources: ["005"] },
          { id: "c4", claim: "Unknown territory.", status: "unknown", sources: [] },
        ],
        contradictions: [],
      }),
    );
    const res = await ws.readIndex(dir);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // String ids coerced, junk dropped.
    expect(res.index.sources.map((s) => s.id)).toEqual([1, 5, 10]);
    // 'claim' key accepted as text; statuses normalized.
    expect(res.index.claims).toHaveLength(4);
    expect(res.index.claims[0]!.text).toBe("Near transfer is real.");
    expect(res.index.claims[0]!.status).toBe("corroborated");
    expect(res.index.claims[1]!.status).toBe("single"); // corroborated-direction-only is a hedge
    expect(res.index.claims[2]!.status).toBe("single"); // single-source
    expect(res.index.claims[3]!.status).toBe("single"); // unknown -> conservative single
    // Corroborated claims with >=2 sources qualify for handoff.
    const corr = ws.corroboratedClaims(res.index);
    expect(corr.map((c) => c.id)).toEqual(["c1"]);
    expect(corr[0]!.sources).toEqual([1, 5, 10]);
  });

  test("/research-save hands off drifted-schema claims end to end", async () => {
    const mod = await import("../index.ts");
    const commands: Record<string, { handler: (args: string, ctx: any) => Promise<void> }> = {};
    const notes: { msg: string; kind: string }[] = [];
    const piFake = {
      registerTool: () => {},
      registerCommand: (n: string, def: any) => { commands[n] = def; },
      on: () => {},
      sendUserMessage: async () => {},
    };
    mod.default(piFake as any);
    const dir = join(ROOT, "2026-07-02-drift-save-ws");
    mkdirSync(join(dir, "sources"), { recursive: true });
    writeFileSync(join(dir, "sources", "001-a.md"), "# A\n\n- url: u1\n\n---\n\nalpha source distinct body about working memory training meta analytic evidence");
    writeFileSync(join(dir, "sources", "002-b.md"), "# B\n\n- url: u2\n\n---\n\nbeta source distinct body about lumosity rct processing speed and memory span gains");
    writeFileSync(
      join(dir, "index.json"),
      JSON.stringify({
        question: "q", tier: "deep", tierReason: "r", created: "", depthRounds: 1,
        sources: [
          { id: "001", file: "sources/001-a.md", url: "u1", title: "A" },
          { id: "002", file: "sources/002-b.md", url: "u2", title: "B" },
        ],
        claims: [{ id: "c1", claim: "Drifted-schema finding for the save test.", status: "corroborated", confidence: "high", sources: ["001", "002"],
          evidence: [
            { source: "001", quote: "body about working memory training" },
            { source: "002", quote: "processing speed and memory span gains" },
          ] }],
        contradictions: [],
      }),
    );
    wf(process.env.PI_RESEARCH_ACTIVE_RUN!, JSON.stringify({ sid: "drift-sess", workspace: dir, started: new Date().toISOString() }));
    const ctx = {
      sessionManager: { getSessionId: () => "drift-sess" },
      ui: { notify: (msg: string, kind: string) => notes.push({ msg, kind }) },
    };
    await commands["research-save"].handler("", ctx);
    const msg = notes.map((n) => n.msg).join("\n");
    expect(msg).toContain("SAVED c1");
    expect(msg).toContain("conf=high");
    // The finding landed in the mnemos store with provenance.
    const mem = readFileSync(join(ROOT, "mnemos-store", "MEMORY.md"), "utf8");
    expect(mem).toContain("Drifted-schema finding for the save test.");
    expect(mem).toContain(`ref=${dir}`);
    expect(mem).toContain("kind=finding");
  });
});

describe("auto-trigger: research prose starts a run without /research", () => {
  test("parseResearchTrigger matches the lead verb and strips --deep", () => {
    expect(ws.parseResearchTrigger("research why exactly do heat pumps lose output in the cold")).toEqual({
      question: "why exactly do heat pumps lose output in the cold",
      deep: false,
    });
    expect(ws.parseResearchTrigger("Research: do batteries degrade in heat? --deep")).toEqual({
      question: "do batteries degrade in heat?",
      deep: true,
    });
    expect(ws.parseResearchTrigger("do web research on solid state batteries")).not.toBeNull();
    expect(ws.parseResearchTrigger("please run research on grid collapse risks")).not.toBeNull();
    expect(ws.parseResearchTrigger("can you research why the grid failed?")?.question).toBe("why the grid failed?");
    expect(ws.parseResearchTrigger("hey, could you please research heat pumps")?.question).toBe("heat pumps");
    expect(ws.parseResearchTrigger("I want you to do some research on heat pumps vs gas")?.question).toBe("heat pumps vs gas");
    expect(ws.parseResearchTrigger("RESEARCH why power grids fail")).not.toBeNull();
  });

  test("parseResearchTrigger rejects non-triggers and bare prompts", () => {
    expect(ws.parseResearchTrigger("research")).toBeNull();
    expect(ws.parseResearchTrigger("research this")).toBeNull(); // nothing to research
    expect(ws.parseResearchTrigger("research that some more")).toBeNull();
    expect(ws.parseResearchTrigger("research folder cleanup please")).toBeNull();
    expect(ws.parseResearchTrigger("research-save didn't work for me")).toBeNull();
    // About code far more often than the web.
    expect(ws.parseResearchTrigger("look into why the tests are failing")).toBeNull();
    expect(ws.parseResearchTrigger("investigate this bug in index.ts")).toBeNull();
    expect(ws.parseResearchTrigger("the research on heat pumps was decent")).toBeNull(); // not at the start
    expect(ws.parseResearchTrigger("why do heat pumps ice up")).toBeNull();
    expect(ws.parseResearchTrigger("# Research run: auto prompt")).toBeNull(); // protocol prompt itself
    expect(ws.parseResearchTrigger("")).toBeNull();
  });

  test("before_agent_start auto-starts a run from prose: workspace, marker, fence, protocol message", async () => {
    const handlers: Record<string, Function> = {};
    const notes: { msg: string; kind: string }[] = [];
    const piFake = {
      registerTool: () => {},
      registerCommand: () => {},
      on: (ev: string, h: Function) => { handlers[ev] = h; },
      sendUserMessage: async () => {},
    };
    const mod = await import("../index.ts");
    mod.default(piFake as any);
    rm(process.env.PI_RESEARCH_ACTIVE_RUN!, { force: true });
    const ctx = {
      sessionManager: { getSessionId: () => "autostart-sid" },
      ui: { notify: (msg: string, kind: string) => notes.push({ msg, kind }) },
    };
    const event = {
      messageType: "user",
      prompt: "research why exactly do heat pumps ice up",
      systemPromptOptions: { sections: {} },
    };
    const ret = await handlers.before_agent_start(event, ctx);
    // Protocol prompt injected as a display message.
    expect(ret?.message?.customType).toBe("pi-research-autostart");
    expect(ret?.message?.content).toContain("Research run: why exactly do heat pumps ice up");
    // Marker + workspace scaffolding exist.
    const run = await ws.readActiveRun();
    expect(run?.sid).toBe("autostart-sid");
    expect(existsSync(join(run!.workspace, "question.md"))).toBe(true);
    expect(existsSync(join(run!.workspace, "index.json"))).toBe(true);
    expect(existsSync(join(run!.workspace, "notes"))).toBe(true);
    expect(notes.some((n) => n.msg.includes("Research run started"))).toBe(true);
    // Fence section set for this turn.
    expect(event.systemPromptOptions.sections["pi-research"]).toContain(run!.workspace);
    // Second turn mid-run: no re-trigger (ours), fence stays.
    const event2 = { messageType: "user", prompt: "search for more on the defrost cycle", systemPromptOptions: { sections: {} } };
    const ret2 = await handlers.before_agent_start(event2, ctx);
    expect(ret2).toBeUndefined();
    expect(event2.systemPromptOptions.sections["pi-research"]).toContain(run!.workspace);
  });

  test("auto-trigger stays out of the way when another session holds a live run", async () => {
    const handlers: Record<string, Function> = {};
    const piFake = {
      registerTool: () => {},
      registerCommand: () => {},
      on: (ev: string, h: Function) => { handlers[ev] = h; },
      sendUserMessage: async () => {},
    };
    const mod = await import("../index.ts");
    mod.default(piFake as any);
    wf(process.env.PI_RESEARCH_ACTIVE_RUN!, JSON.stringify({ sid: "holder-sid", workspace: "/somewhere", started: new Date().toISOString() }));
    const ctx = { sessionManager: { getSessionId: () => "other-sid" }, ui: { notify: () => {} } };
    const event = { messageType: "user", prompt: "research why power grids fail now", systemPromptOptions: { sections: {} } };
    const ret = await handlers.before_agent_start(event, ctx);
    expect(ret).toBeUndefined(); // blocked like /research
    expect((await ws.readActiveRun())?.sid).toBe("holder-sid"); // marker untouched
  });
});

describe("claims are checked against their sources", () => {
  const verify = import("../verify.ts");
  const PAGE_A = "Officials said the bridge would close in March for repairs.\nThe council \u201chas not approved\u201d any new toll \u2013 yet.";
  const PAGE_B = "A separate report from the engineers found the bridge needs new cables before spring traffic returns.";

  function harness() {
    const commands: Record<string, { handler: (args: string, ctx: any) => Promise<void> }> = {};
    const handlers: Record<string, Function> = {};
    const notes: string[] = [];
    const sent: string[] = [];
    const pi = {
      registerCommand: (n: string, def: any) => { commands[n] = def; },
      on: (ev: string, h: Function) => { handlers[ev] = h; },
      sendUserMessage: async () => {},
      sendMessage: (m: any) => { sent.push(m.content); },
    };
    const ctx = (sid: string) => ({ sessionManager: { getSessionId: () => sid }, ui: { notify: (m: string) => notes.push(m) } });
    return { commands, handlers, notes, sent, pi, ctx };
  }

  function workspace(name: string, claims: unknown[], pages: Record<string, string> = { "001-a": PAGE_A, "002-b": PAGE_B }, flag = "") {
    const dir = join(ROOT, name);
    mkdirSync(join(dir, "sources"), { recursive: true });
    for (const [n, body] of Object.entries(pages)) writeFileSync(join(dir, "sources", n + ".md"), `# t\n\n- url: https://x.example/${n}\n${flag}\n---\n\n${body}\n`);
    writeFileSync(join(dir, "index.json"), JSON.stringify({ question: "q", tier: "quick", sources: [{ id: 1, file: "sources/001-a.md" }, { id: 2, file: "sources/002-b.md" }], claims }));
    return dir;
  }
  const claim = (over: object = {}) => ({
    id: "c1", text: "The bridge needs repairs.", sources: [1, 2], status: "corroborated", confidence: "high",
    evidence: [{ source: 1, quote: "the bridge would close in March for repairs" }, { source: 2, quote: "the bridge needs new cables" }],
    ...over,
  });
  async function check(dir: string) {
    const { checkClaims, loadCaptures } = await verify;
    const res = await ws.readIndex(dir);
    if (!res.ok) throw new Error(res.error);
    return checkClaims(ws.corroboratedClaims(res.index), await loadCaptures(dir, res.index))[0]!;
  }

  test("quotes match through curly quotes, dashes, line breaks and skipped words", async () => {
    const { quoteFound } = await verify;
    expect(quoteFound('for repairs. The council "has not approved" any new toll - yet', PAGE_A)).toBe(true);
    expect(quoteFound("Officials said the bridge ... any new toll", PAGE_A)).toBe(true);
    expect(quoteFound("any new toll ... Officials said the bridge", PAGE_A)).toBe(false); // wrong order
    expect(quoteFound("the council has approved a new toll", PAGE_A)).toBe(false);
    expect(quoteFound("the bridge", PAGE_A)).toBe(false); // too short to mean anything
    expect(quoteFound("...", PAGE_A)).toBe(false);
    expect(quoteFound("电池火灾比汽油车少见", "研究说电池火灾比汽油车少见得多")).toBe(true);
  });

  test("a claim needs real quotes from two sources that aren't copies", async () => {
    expect((await check(workspace("v-good", [claim()]))).ok).toBe(true);
    expect((await check(workspace("v-none", [claim({ evidence: undefined })]))).ok).toBe(false);
    const madeUp = claim({ evidence: [claim().evidence[0], { source: 2, quote: "the bridge was declared fully safe" }] });
    expect((await check(workspace("v-madeup", [madeUp]))).ok).toBe(false);
    const twice = claim({ evidence: [claim().evidence[0], { source: 1, quote: "Officials said the bridge would close" }] });
    expect((await check(workspace("v-twice", [twice]))).ok).toBe(false);
    const copies = claim({ evidence: [claim().evidence[0], { source: 2, quote: "the bridge would close in March for repairs" }] });
    expect((await check(workspace("v-copies", [copies], { "001-a": PAGE_A, "002-b": PAGE_A }))).reason).toContain("copies");
    expect((await check(workspace("v-wall", [claim()], undefined, "- flag: [BLOCKED: cloudflare challenge]\n"))).ok).toBe(false);
  });

  test("a status with a not or a hedge isn't corroborated", () => {
    for (const s of ["uncorroborated", "not corroborated", "partially corroborated", "corroborated-direction-only", "uncontested"]) {
      expect(ws.normalizeClaimStatus(s)).toBe("single");
    }
    expect(ws.normalizeClaimStatus(" Corroborated ")).toBe("corroborated");
    expect(ws.normalizeClaimStatus("disputed")).toBe("contested");
  });

  test("copies in any script count as one origin", () => {
    for (const text of ["Электромобили горят реже чем бензиновые машины на миллиард миль пробега", "电池火灾比汽油车少见得多这是研究的结论"]) {
      expect(dedup.findDuplicateOrigins([{ name: "a", text }, { name: "b", text }]).independentOrigins).toBe(1);
    }
    expect(dedup.findDuplicateOrigins([{ name: "a", text: "电池火灾比汽油车少见" }, { name: "b", text: "今天的天气非常好我们去公园" }]).independentOrigins).toBe(2);
  });

  test("/research-save sends claims without quotes back once, then saves only what checks out", async () => {
    const h = harness();
    (await import("../index.ts")).default(h.pi as any);
    rm(process.env.PI_RESEARCH_ACTIVE_RUN!, { force: true });
    const unquoted = { ...claim({ id: "c2", text: "The unquoted toll was approved." }), evidence: undefined };
    const dir = workspace("2026-08-01-verify", [claim({ text: "The quoted bridge needs repairs." }), unquoted]);
    await h.commands["research-save"]!.handler(dir, h.ctx("v-sess"));
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toContain("check-claims.ts");
    expect(h.notes.join("\n")).not.toContain("SAVED");
    expect((await ws.readActiveRun())?.workspace).toBe(dir); // still open
    await h.commands["research-save"]!.handler(dir, h.ctx("v-sess"));
    expect(h.sent).toHaveLength(1);
    const out = h.notes.join("\n");
    expect(out).toContain("SAVED c1");
    expect(out).toContain("skipped c2");
    expect(await ws.readActiveRun()).toBeNull();
    const mem = readFileSync(join(ROOT, "mnemos-store", "MEMORY.md"), "utf8");
    expect(mem).toContain("The quoted bridge needs repairs.");
    expect(mem).not.toContain("The unquoted toll was approved.");
  });

  test("a run whose pi is gone doesn't block a new one, a live one does and says so", async () => {
    const h = harness();
    (await import("../index.ts")).default(h.pi as any);
    const gone = Bun.spawn(["true"]);
    await gone.exited;
    const start = (sid: string) => h.handlers.before_agent_start!({ messageType: "user", prompt: "research how bridges fail", systemPromptOptions: { sections: {} } }, h.ctx(sid));
    await ws.writeActiveRun({ sid: "dead", workspace: "/somewhere", started: new Date().toISOString(), pid: gone.pid });
    expect((await start("fresh"))?.message.customType).toBe("pi-research-autostart");
    // Another session, while that one is live.
    expect(await start("other")).toBeUndefined();
    expect(h.notes.at(-1)).toContain("Another session");
    // The same session before it has claims, then after.
    const first = (await ws.readActiveRun())!.workspace;
    expect(await start("fresh")).toBeUndefined();
    expect(h.notes.at(-1)).toContain("isn't finished");
    writeFileSync(join(first, "index.json"), JSON.stringify({ claims: [claim()] }));
    expect((await start("fresh"))?.message.customType).toBe("pi-research-autostart");
    expect((await ws.readActiveRun())!.workspace).not.toBe(first);
    rm(process.env.PI_RESEARCH_ACTIVE_RUN!, { force: true });
  });
});
