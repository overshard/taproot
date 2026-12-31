// Drives the real extension the way pi does, with the store in a temp folder.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import piPlanExtension from "./index.ts";
import { deletePlan, loadPlan, planPath, savePlan } from "./store.ts";

const home = await mkdtemp(join(tmpdir(), "pi-plan-home-"));
const work = join(home, "work");
await mkdir(work);
await writeFile(join(work, "real.ts"), "one\ntwo\n");
process.env.PI_PLAN_STORE_HOME = home;
afterAll(async () => {
	delete process.env.PI_PLAN_STORE_HOME;
	await rm(home, { recursive: true, force: true });
});

type Keys = (screen: { render(w: number): string[]; handleInput(d: string): void }) => unknown;

function session(branch: any[] = []) {
	const on: Record<string, Function> = {};
	const commands: Record<string, Function> = {};
	const notes: string[] = [];
	const sent: any[] = [];
	const asked: string[] = [];
	let tool: any;
	piPlanExtension({
		on: (e: string, f: Function) => (on[e] = f),
		registerCommand: (n: string, c: any) => (commands[n] = c.handler),
		registerTool: (t: any) => (tool = t),
		appendEntry: (customType: string, data: unknown) => branch.push({ type: "custom", customType, data }),
		sendMessage: (...a: any[]) => sent.push(a),
		sendUserMessage: (...a: any[]) => sent.push(a),
	} as never);
	const ctx = {
		mode: "tui",
		cwd: work,
		isIdle: () => true,
		sessionManager: { getBranch: () => branch },
		ui: { notify: (m: string) => notes.push(m) } as any,
	};
	return {
		branch,
		notes,
		sent,
		asked,
		ctx,
		on,
		command: (n: string, args = "") => commands[n]!(args, ctx),
		plan: async (params: any, signal?: AbortSignal) => (await tool.execute("1", params, signal, () => {}, ctx)).content[0].text as string,
		blocked: async (toolName: string, input = {}) => !!(await on.tool_call!({ toolName, input }))?.block,
		inject: async () => (await on.before_agent_start!({ messageType: "user" }))?.message,
		/** Opens the gate, answers its questions with yes, and presses keys on it. */
		gate: async (keys: Keys, yes = true) => {
			ctx.ui.confirm = async (_t: string, m: string) => (asked.push(m), yes);
			ctx.ui.input = async () => "do it differently";
			ctx.ui.custom = (make: Function) =>
				new Promise((resolve, fail) => {
					const tui = { terminal: { rows: 24 }, requestRender() {} };
					const screen = make(tui, { fg: (_: string, s: string) => s }, { matches: () => false }, resolve);
					screen.render(60);
					Promise.resolve(keys(screen)).then(() => resolve(null), fail);
				});
			await commands["plan-gate"]!("", ctx);
		},
	};
}

const step = (over = {}) => ({
	description: "make a.ts",
	filesTouched: ["new:a.ts"],
	acceptanceCriteria: ["a.ts exists"],
	verifyMethod: "`test -f a.ts`",
	evidence: ["real.ts:2"],
	...over,
});
const good = { action: "update", goal: "Build a", probes: ["test -f real.ts"], steps: [step()] };
const approve: Keys = (s) => s.handleInput("a");

beforeEach(async () => {
	await deletePlan("p");
	await rm(join(work, "a.ts"), { force: true });
});

async function drafted(update: any = good) {
	const s = session();
	await s.plan({ action: "new", slug: "p" });
	await s.plan(update);
	return s;
}

describe("the gate", () => {
	test("a checked plan is approved, and only then can pi write", async () => {
		const s = await drafted();
		expect(await s.blocked("write")).toBe(true);
		expect(await s.blocked("bash", { command: "bun test" })).toBe(true);
		expect(await s.blocked("bash", { command: "ls 2>/dev/null" })).toBe(false);
		await s.gate(approve);
		expect((await loadPlan("p")).status).toBe("approved");
		expect(await s.blocked("write")).toBe(false);
		expect(s.asked).toEqual([]);
	});

	for (const [why, update] of [
		["is empty", { action: "update", goal: "x" }],
		["has no probes", { ...good, probes: [] }],
		["has a failing probe", { ...good, probes: ["test -f gone.ts"] }],
		["cites a file that isn't there", { ...good, steps: [step({ evidence: ["gone.ts"] })] }],
		["has a step nothing can check", { ...good, steps: [step({ verifyMethod: "look" })] }],
	] as const)
		test(`can't be approved when it ${why}`, async () => {
			const s = await drafted(update);
			await s.gate(approve);
			expect((await loadPlan("p")).status).toBe("draft");
			expect(await s.blocked("write")).toBe(true);
		});

	test("probes that do more than read wait for a yes", async () => {
		const s = await drafted({ ...good, probes: ["touch ran"] });
		expect(await s.plan({ action: "check" })).toContain("waits for /plan-gate");
		await s.gate(approve, false);
		expect(s.asked[0]).toContain("touch ran");
		expect((await loadPlan("p")).status).toBe("draft");
		expect(await readFile(join(work, "ran"), "utf8").catch(() => null)).toBeNull();
		await s.gate(approve);
		expect((await loadPlan("p")).status).toBe("approved");
	});

	test("a plan that changes while it's on screen isn't approved", async () => {
		const s = await drafted();
		await s.gate(async (screen) => {
			await s.plan({ action: "update", steps: [step({ description: "unseen" })] });
			screen.handleInput("a");
		});
		expect((await loadPlan("p")).status).toBe("draft");
		expect(s.notes.at(-1)).toContain("changed while you were reading");
	});

	test("something logged while it's on screen is kept", async () => {
		const s = await drafted();
		await s.gate(async (screen) => {
			await s.plan({ action: "verify", method: "meanwhile", result: "r" });
			screen.handleInput("a");
		});
		const p = await loadPlan("p");
		expect(p.status).toBe("approved");
		expect(p.verification.some((v) => v.method === "meanwhile")).toBe(true);
	});

	test("changing an approved plan takes its approval away", async () => {
		const s = await drafted();
		await s.gate(approve);
		await s.plan({ action: "update", steps: [step()] });
		expect((await loadPlan("p")).status).toBe("approved");
		expect(await s.plan({ action: "update", steps: [step({ description: "else" })] })).toContain("took its approval away");
		expect(await s.blocked("write")).toBe(true);
	});

	test("so does changing its file", async () => {
		const s = await drafted();
		await s.gate(approve);
		const p = await loadPlan("p");
		p.goal = "Something else";
		await savePlan(p);
		expect(await s.blocked("write")).toBe(true);
	});

	test("pi can't approve it", async () => {
		const s = await drafted();
		for (const status of ["approved", "executing", "done", "discarded"])
			expect(await s.plan({ action: "update", status })).toContain("can't be set");
		expect((await loadPlan("p")).status).toBe("draft");
	});

	test("reject keeps the notes and discard deletes it", async () => {
		const s = await drafted();
		await s.gate((x) => x.handleInput("r"));
		expect((await loadPlan("p")).verification.at(-1)!.finding).toBe("do it differently");
		await s.gate((x) => x.handleInput("d"));
		await expect(loadPlan("p")).rejects.toThrow();
		expect(await s.blocked("write")).toBe(false);
	});

	test("the screen shows everything and never runs past its width", async () => {
		const long = "✅ 漢字 ".repeat(40) + "the end";
		const s = await drafted({ ...good, steps: [step({ description: long, acceptanceCriteria: ["criterion\twith\ttabs"] })] });
		let seen = "";
		await s.gate((screen) => {
			for (let i = 0; i < 20; i++) {
				const lines = screen.render(40);
				expect(lines.length).toBeLessThanOrEqual(24);
				for (const l of lines) expect(visibleWidth(l)).toBeLessThanOrEqual(40);
				seen += lines.join("\n");
				screen.handleInput(" ");
			}
		});
		for (const text of ["the end", "criterion", "test -f a.ts", "pass"]) expect(seen.replace(/\s+/g, " ")).toContain(text);
	});
});

describe("finishing steps", () => {
	test("only a passing check marks a step done", async () => {
		const s = await drafted();
		expect(await s.plan({ action: "done", step: 1 })).toContain("no step to finish");
		await s.gate(approve);
		expect(await s.plan({ action: "done", step: 1 })).toContain("isn't done");
		expect((await loadPlan("p")).steps[0]!.status).toBe("pending");
		await writeFile(join(work, "a.ts"), "");
		expect(await s.plan({ action: "done", step: 1 })).toContain("whole plan");
		const p = await loadPlan("p");
		expect([p.status, p.verification.at(-1)!.by]).toEqual(["done", "code"]);
		expect(await s.plan({ action: "done", step: 9 })).toContain("no step to finish");
	});

	test("a step that didn't change keeps its progress in a new plan", async () => {
		const s = await drafted();
		await s.gate(approve);
		await writeFile(join(work, "a.ts"), "");
		await s.plan({ action: "done", step: 1 });
		await s.plan({ action: "update", steps: [step(), step({ description: "two", filesTouched: [] })] });
		expect((await loadPlan("p")).steps.map((x) => x.status)).toEqual(["done", "pending"]);
	});

	test("replan blocks writes again", async () => {
		const s = await drafted();
		await s.gate(approve);
		await s.plan({ action: "replan", reason: "wrong" });
		expect((await loadPlan("p")).status).toBe("verifying");
		expect(await s.blocked("edit")).toBe(true);
	});
});

describe("sessions", () => {
	test("a plan only holds up its own session, and comes back with it", async () => {
		const s = await drafted();
		expect(await session().blocked("write")).toBe(false);
		const again = session(s.branch);
		await again.on.session_start!({}, again.ctx);
		expect(await again.blocked("write")).toBe(true);
		await again.command("plan-use");
		expect(await again.blocked("write")).toBe(false);
		await again.command("plan-use", "p");
		expect(await again.blocked("write")).toBe(true);
	});

	test("a plan that can't be read blocks writes until it's left", async () => {
		const s = await drafted();
		await writeFile(planPath("p"), "{broken");
		expect(await s.blocked("write")).toBe(true);
		expect(await s.blocked("read")).toBe(false);
		await s.command("plan-use");
		expect(await s.blocked("write")).toBe(false);
	});

	test("it's shown once, then again when it changes or after a compaction", async () => {
		const s = await drafted();
		expect((await s.inject()).content).toContain("Build a");
		expect(await s.inject()).toBeUndefined();
		await s.plan({ action: "lesson", text: "l" });
		expect(await s.inject()).toBeDefined();
		await s.on.session_compact!({});
		expect(s.sent[0][0].content).toContain("Build a");
		expect(s.sent[0][1]).toEqual({ triggerTurn: false });
		expect(await s.inject()).toBeUndefined();
	});

	test("stale snapshots are only pruned after a compaction", async () => {
		const s = await drafted();
		const snap = (id: string) => ({ type: "custom_message", customType: "pi-plan-snapshot", id, details: {} });
		s.branch.push(snap("p1"), snap("p2"));
		// An ordinary settle must not touch the context: the edit would drop the
		// prompt cache and make the next message reread the whole chat.
		expect(await s.on.agent_before_settle!({ entries: [] }, s.ctx)).toBeUndefined();
		await s.on.session_compact!({});
		// The cache is gone anyway right after a compaction, so prune there.
		const pruned = await s.on.agent_before_settle!({ entries: [] }, s.ctx);
		expect(pruned.entries).toEqual([{ type: "context_edit", targetId: "p1", replacement: null }]);
		// And only once per compaction.
		expect(await s.on.agent_before_settle!({ entries: [] }, s.ctx)).toBeUndefined();
	});

	test("changes in the same turn don't lose each other", async () => {
		const s = await drafted();
		await Promise.all([1, 2, 3, 4].map((n) => s.plan({ action: "verify", method: `m${n}`, result: "r" })));
		expect((await loadPlan("p")).verification.length).toBe(4);
	});

	test("new won't overwrite a plan", async () => {
		const s = await drafted();
		expect(await s.plan({ action: "new", slug: "p" })).toContain("already exists");
		expect((await loadPlan("p")).goal).toBe("Build a");
	});
});

describe("hunts", () => {
	const bin = join(home, "bin");
	const fakePi = async (script: string) => {
		await mkdir(bin, { recursive: true });
		await writeFile(join(bin, "pi"), `#!/bin/sh\n${script}\n`);
		await chmod(join(bin, "pi"), 0o755);
	};
	const path = process.env.PATH;
	beforeEach(() => void (process.env.PATH = `${bin}:${path}`));
	afterAll(() => void (process.env.PATH = path));

	test("stop after 3 rounds unless the user asks", async () => {
		await fakePi(`echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"found in '$PI_PLAN_HUNT'"}]}}'`);
		const s = await drafted();
		for (let i = 1; i <= 3; i++) expect(await s.plan({ action: "hunt" })).toContain("found in p");
		expect(await s.plan({ action: "hunt" })).toContain("has had its 3");
		await s.command("plan-hunt");
		expect(await s.plan({ action: "hunt" })).toContain("found in p");
	});

	test("Escape stops one", async () => {
		await fakePi("sleep 30");
		const s = await drafted();
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 300);
		const start = Date.now();
		expect(await s.plan({ action: "hunt" }, stop.signal)).toContain("stopped by the user");
		expect(Date.now() - start).toBeLessThan(5000);
	});

	test("its own pi is on the plan, can log, and can't change it", async () => {
		await drafted();
		process.env.PI_PLAN_HUNT = "p";
		const h = session();
		delete process.env.PI_PLAN_HUNT;
		await h.on.session_start!({}, h.ctx);
		expect(await h.blocked("write")).toBe(true);
		for (const action of ["update", "hunt", "new", "done", "replan"]) expect(await h.plan({ action, goal: "x" })).toContain("isn't for a hunt");
		expect(await h.plan({ action: "lesson", text: "found it" })).toContain("recorded");
	});
});
