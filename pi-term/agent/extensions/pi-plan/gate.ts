// The gate: what a plan needs before it can be approved, and what approval covers.
// The screen itself is in index.ts, the decisions here are pure.
import { createHash } from "node:crypto";
import { saidBy, type Plan, type PlanStatus } from "./schema.ts";
import { extractProbeCommands, type DynamicPassResult } from "./probe.ts";

/** The hash of everything the user approves. Progress and logs aren't part of it. */
export function planHash(plan: Plan): string {
	const approved = [
		plan.goal,
		plan.cwd,
		plan.constraints,
		plan.openQuestions,
		plan.probes,
		plan.steps.map((s) => [s.id, s.description, s.filesTouched, s.acceptanceCriteria, s.verifyMethod, s.evidence]),
	];
	return createHash("sha256").update(JSON.stringify(approved)).digest("hex");
}

/** Whether writes wait for approval. An approved plan that has changed since counts as not approved. */
export function isWriteBlocked(plan: Plan | null): boolean {
	if (!plan) return false;
	switch (plan.status) {
		case "done":
		case "discarded":
			return false;
		case "approved":
		case "executing":
			return plan.approvedHash !== planHash(plan);
		default:
			return true;
	}
}

/** The statuses pi can set itself. The rest come from the gate or from passing checks. */
export const PI_STATUSES: PlanStatus[] = ["draft", "verifying", "gated"];

/** Takes approval away, for when the plan changes. */
export function revoke(plan: Plan, status: PlanStatus): void {
	plan.status = status;
	delete plan.approvedHash;
}

/** What stands between a plan and approval. Empty means it can be approved. */
export function gateBlockers(plan: Plan, lint: string[], probes: DynamicPassResult | null): string[] {
	const blockers: string[] = [];
	if (plan.steps.length === 0) blockers.push("it has no steps");
	blockers.push(...lint);
	if (plan.probes.length === 0) blockers.push("it has no probes, so nothing about it has been tested");
	else if (!probes) blockers.push("its probes weren't run");
	else blockers.push(...probes.findings);
	return blockers;
}

export function approve(plan: Plan, note: string): void {
	plan.approvedHash = planHash(plan);
	plan.status = plan.steps.every((s) => s.status === "done") ? "done" : "approved";
	plan.huntRounds = 0;
	plan.verification.push({ ts: Date.now(), by: "user", phase: "gate", method: "/plan-gate", result: `approved, ${note}` });
	plan.updatedAt = Date.now();
}

export function reject(plan: Plan, notes?: string): void {
	revoke(plan, "draft");
	plan.huntRounds = 0;
	plan.verification.push({
		ts: Date.now(),
		by: "user",
		phase: "gate",
		method: "/plan-gate",
		result: "rejected",
		...(notes ? { finding: notes } : {}),
	});
	plan.updatedAt = Date.now();
}

/** Everything the user is approving, in full. The caller wraps it to the screen. */
export function renderGateReport(plan: Plan, blockers: string[], probes: DynamicPassResult | null): string[] {
	const lines = [`PLAN: ${plan.slug}, ${plan.status}`, `Goal: ${plan.goal}`, `In: ${plan.cwd}`];
	for (const c of plan.constraints) lines.push(`Constraint: ${c}`);
	for (const q of plan.openQuestions) lines.push(`Open question: ${q}`);

	lines.push("", `Steps (${plan.steps.length}):`);
	for (const s of plan.steps) {
		lines.push(`${s.id}. [${s.status}] ${s.description}`);
		if (s.filesTouched.length > 0) lines.push(`   Files: ${s.filesTouched.join(", ")}`);
		for (const a of s.acceptanceCriteria) lines.push(`   Accept: ${a}`);
		for (const c of extractProbeCommands({ steps: [s] })) lines.push(`   Check, run when it's built: ${c.command}`);
	}

	lines.push("", `Probes, run just now by pi-plan (${plan.probes.length}):`);
	plan.probes.forEach((p, i) => {
		const r = probes?.results[i];
		lines.push(`   ${!r ? "NOT RUN" : r.timedOut ? "HUNG" : r.exitCode === 0 ? "pass" : "FAIL"}  ${p}`);
	});

	const recent = plan.verification.slice(-8);
	lines.push("", `Log (last ${recent.length} of ${plan.verification.length}):`);
	for (const v of recent) {
		lines.push(`   ${v.phase}, ${v.method} (${saidBy(v)}): ${v.result}${v.finding ? `, finding: ${v.finding}` : ""}`);
	}

	lines.push("");
	if (blockers.length > 0) {
		lines.push("It can't be approved yet:");
		for (const b of blockers) lines.push(`   ${b}`);
	} else lines.push("Everything it needs is there and its probes passed.");
	return lines.flatMap((l) => l.split("\n"));
}
