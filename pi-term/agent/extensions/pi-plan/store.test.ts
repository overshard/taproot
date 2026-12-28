import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyPlan } from "./schema.ts";
import {
	deletePlan,
	listPlans,
	loadPlan,
	planDir,
	rebaseAndAppend,
	renderPath,
	savePlan,
} from "./store.ts";

const base = await mkdtemp(join(tmpdir(), "pi-plan-store-"));
afterAll(async () => {
	await rm(base, { recursive: true, force: true });
});

function plan(slug: string) {
	const p = emptyPlan(slug, `Goal for ${slug}`);
	p.steps = [
		{
			id: 1,
			description: "Step one",
			filesTouched: ["a.ts"],
			acceptanceCriteria: ["works"],
			verifyMethod: "`bun test`",
			status: "pending",
			evidence: ["a.ts"],
		},
	];
	return p;
}

describe("store", () => {
	test("save/load roundtrip validates and persists", async () => {
		const p = plan("roundtrip");
		await savePlan(p, base);
		const loaded = await loadPlan("roundtrip", base);
		expect(loaded.slug).toBe("roundtrip");
		expect(loaded.steps.length).toBe(1);
		expect(loaded.steps[0].verifyMethod).toBe("`bun test`");
	});

	test("savePlan rejects invalid plan", async () => {
		const p = plan("bad");
		p.goal = "";
		await expect(savePlan(p, base)).rejects.toThrow(/goal/);
	});

	test("rendered md is written next to home and reflects the plan", async () => {
		const p = plan("rendered");
		await savePlan(p, base);
		const md = await readFile(renderPath("rendered", base), "utf8");
		expect(md).toContain("# Plan: rendered");
		expect(md).toContain("Goal for rendered");
		expect(md).toContain("Step one");
	});

	test("listPlans lists the saved plans", async () => {
		await savePlan(plan("alpha"), base);
		await savePlan(plan("beta"), base);
		const list = await listPlans(base);
		expect(list).toContain("alpha");
		expect(list).toContain("beta");
	});

	test("deletePlan removes json and render", async () => {
		await savePlan(plan("gamma"), base);
		await deletePlan("gamma", base);
		expect(await listPlans(base)).not.toContain("gamma");
		await expect(readFile(renderPath("gamma", base), "utf8")).rejects.toThrow();
	});

	test("store lives under .pi/agent/mnemos/pi-plan (rebuild-safe)", () => {
		expect(planDir(base)).toContain(join(".pi", "agent", "mnemos", "pi-plan"));
	});

	test("concurrent savePlans to the same slug don't race on the tmp file", async () => {
		await savePlan(plan("racer"), base);
		// Parallel tool calls (same process, same pid) must each get a unique tmp path;
		// a shared tmp-<pid> name makes the loser's rename ENOENT.
		const results = await Promise.allSettled([
			savePlan(plan("racer"), base),
			savePlan(plan("racer"), base),
			savePlan(plan("racer"), base),
			savePlan(plan("racer"), base),
		]);
		for (const r of results) expect(r.status).toBe("fulfilled");
		const loaded = await loadPlan("racer", base);
		expect(loaded.slug).toBe("racer");
	});

	test("a plan saved before cwd, probes and huntRounds existed still loads", async () => {
		const { writeFile } = await import("node:fs/promises");
		const { cwd, probes, huntRounds, ...old } = plan("older");
		await writeFile(join(planDir(base), "older.json"), JSON.stringify(old), "utf8");
		const loaded = await loadPlan("older", base);
		expect([loaded.probes, loaded.huntRounds, loaded.cwd]).toEqual([[], 0, cwd]);
	});

	test("loadPlan rejects corrupt stored json", async () => {
		await savePlan(plan("corrupt"), base);
		const { writeFile } = await import("node:fs/promises");
		await writeFile(join(planDir(base), "corrupt.json"), '{"slug":"corrupt"}', "utf8");
		await expect(loadPlan("corrupt", base)).rejects.toThrow(/invalid/);
	});
});
describe("hunt clobber regression (stale parent save vs nested writes)", () => {
	test("naive stale save loses entries written during the hunt", async () => {
		await savePlan(plan("clobber-naive"), base);
		const stale = await loadPlan("clobber-naive", base); // parent holds this pre-hunt
		const mid = await loadPlan("clobber-naive", base); // nested hunt instance writes:
		mid.verification.push({ ts: 2, phase: "hunt", method: "nested", result: "found F1" });
		await savePlan(mid, base);
		stale.verification.push({ ts: 3, phase: "hunt", method: "parent", result: "round done" });
		await savePlan(stale, base); // the bug: parent's stale object wins
		const final = await loadPlan("clobber-naive", base);
		// Current buggy behavior: nested entry gone.
		expect(final.verification.map((v) => v.result)).toEqual(["round done"]);
	});

	test("rebaseAndAppend keeps nested writes + parent entry", async () => {
		await savePlan(plan("clobber-fixed"), base);
		const mid = await loadPlan("clobber-fixed", base);
		mid.verification.push({ ts: 2, phase: "hunt", method: "nested", result: "found F1" });
		await savePlan(mid, base);
		const final = await rebaseAndAppend("clobber-fixed", base, (p) => {
			p.verification.push({ ts: 3, phase: "hunt", method: "parent", result: "round done" });
		});
		expect(final.verification.map((v) => v.result)).toEqual(["found F1", "round done"]);
		const reloaded = await loadPlan("clobber-fixed", base);
		expect(reloaded.verification.length).toBe(2);
	});
});
