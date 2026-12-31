import { describe, expect, test } from "bun:test";
import { emptyPlan, type Plan } from "./schema.ts";
import { buildPlanSnapshot, SNAPSHOT_CUSTOM_TYPE } from "./injection.ts";
import { approve } from "./gate.ts";

function plan(): Plan {
	return emptyPlan("inj", "Build the widget");
}

describe("hash-gated injection (F1/F6)", () => {
	test("custom type matches the pi-mnemos pattern name", () => {
		expect(SNAPSHOT_CUSTOM_TYPE).toBe("pi-plan-snapshot");
	});

	test("snapshot carries goal, steps, and next-phase guidance", () => {
		const p = plan();
		p.steps = [
			{
				id: 1,
				description: "Write parser",
				filesTouched: [],
				acceptanceCriteria: ["parses"],
				verifyMethod: "`bun test`",
				status: "pending",
				evidence: [],
			},
		];
		const snap = buildPlanSnapshot(p);
		expect(snap.content).toContain("[PI-PLAN ACTIVE] inj");
		expect(snap.content).toContain("replaces any earlier pi-plan snapshot");
		expect(snap.content).toContain("Build the widget");
		expect(snap.content).toContain("Write parser");
		expect(snap.content).toContain("NEXT PHASE: Draft");
		expect(snap.bytes).toBe(Buffer.byteLength(snap.content));
	});

	test("unchanged plan → identical hash (injects nothing new)", () => {
		const p = plan();
		expect(buildPlanSnapshot(p).hash).toBe(buildPlanSnapshot(p).hash);
	});

	test("changed plan → different hash (re-injection fires)", () => {
		const p = plan();
		const h1 = buildPlanSnapshot(p).hash;
		p.goal = "Build the gizmo";
		expect(buildPlanSnapshot(p).hash).not.toBe(h1);
	});

	test("status change alters guidance (draft → verifying)", () => {
		const p = plan();
		expect(buildPlanSnapshot(p).content).toContain("NEXT PHASE: Draft");
		p.status = "verifying";
		expect(buildPlanSnapshot(p).content).toContain("NEXT PHASE: Verify");
	});

	test("execution guidance mentions action=done and replan", () => {
		const p = plan();
		p.status = "executing";
		const c = buildPlanSnapshot(p).content;
		expect(c).toContain("action=done");
		expect(c).toContain("replan");
	});

	test("write-block notice matches the actual gate state", () => {
		const p = plan();
		expect(buildPlanSnapshot(p).content).toContain("blocked until the plan is approved");
		approve(p, "test");
		p.status = "approved";
		const approved = buildPlanSnapshot(p).content;
		expect(approved).not.toContain("blocked until the plan is approved");
		expect(approved).toContain("Writes are unblocked");
		p.status = "done";
		expect(buildPlanSnapshot(p).content).not.toContain("blocked until the plan is approved");
	});

	test("verification tail and lessons appear", () => {
		const p = plan();
		p.verification.push({ ts: 1, phase: "static", method: "lint", result: "clean" });
		p.lessons.push({ ts: 2, kind: "fixed", text: "fixed the thing" });
		const c = buildPlanSnapshot(p).content;
		expect(c).toContain("static (lint, pi's word): clean");
		expect(c).toContain("fixed the thing");
	});
});