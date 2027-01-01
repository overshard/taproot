// Hash-gated plan injection (pi-mnemos pattern, plan F1/F6):
// before_agent_start injects a custom_message snapshot (display:false) of the
// active plan; an unchanged plan (same content hash) injects nothing, so
// recitation is cache-friendly. The model sees the plan through this — not
// appendEntry, which is context-invisible.
import { createHash } from "node:crypto";
import { saidBy, type Plan } from "./schema.ts";
import { isWriteBlocked } from "./gate.ts";

export const SNAPSHOT_CUSTOM_TYPE = "pi-plan-snapshot";

const VERIFICATION_TAIL = 5;
const LESSONS_TAIL = 5;

function nextPhaseGuidance(plan: Plan): string {
	switch (plan.status) {
		case "draft":
			return [
				"NEXT PHASE: Draft. Fill in the plan with the plan tool (action=update).",
				"Every step needs acceptanceCriteria[], evidence[] citing files you actually read, and a",
				"verifyMethod with the command in backticks that proves the step once it's built.",
				"Write a file the step creates as new:path in filesTouched.",
				"probes[] are commands that pass right now and prove what the plan assumes, like",
				"`rg -q 'export function parse' src/parser.ts` or `bun test`. Then set status=verifying.",
			].join("\n");
		case "verifying":
			return [
				"NEXT PHASE: Verify, then revise. action=check runs the lint and the read-only probes,",
				"and the rest run when the user opens /plan-gate. Re-read the files you cite.",
				"Log what you found by reading with action=verify. A plan hunt is optional.",
				"When action=check is clean, set status=gated and tell the user to run /plan-gate.",
			].join("\n");
		case "gated":
			return [
				"NEXT PHASE: Gate. Only the user can approve, with /plan-gate.",
				"Until then only reading and notes work.",
			].join("\n");
		case "approved":
		case "executing":
			return [
				"NEXT PHASE: Execute. Work the steps in order. When one is built, call action=done with",
				"its step number, which runs its check and marks it done only if that passes.",
				"Changing the plan takes its approval away. If it turns out to be wrong, use action=replan.",
			].join("\n");
		case "done":
			return "Plan complete. All steps done.";
		case "discarded":
			return "Plan discarded.";
	}
}

/** Build the injection snapshot. Pure: same plan → same content → same hash. */
export function buildPlanSnapshot(plan: Plan): { content: string; hash: string; bytes: number } {
	const lines: string[] = [];
	lines.push(`[PI-PLAN ACTIVE] ${plan.slug} — status: ${plan.status}`);
	lines.push("This snapshot replaces any earlier pi-plan snapshot in this chat; use it alone.");
	lines.push(`Goal: ${plan.goal || "(not set)"}`);
	lines.push(`Relative paths and checks are in: ${plan.cwd}`);
	if (plan.constraints.length > 0) {
		lines.push(`Constraints: ${plan.constraints.join("; ")}`);
	}
	if (plan.openQuestions.length > 0) {
		lines.push(`Open questions: ${plan.openQuestions.join("; ")}`);
	}
	lines.push("");
	if (plan.probes.length > 0) lines.push(`Probes: ${plan.probes.join("; ")}`);
	lines.push(`Steps (${plan.steps.filter((s) => s.status === "done").length}/${plan.steps.length} done):`);
	for (const s of plan.steps) {
		const mark = s.status === "done" ? "x" : s.status === "blocked" ? "!" : " ";
		lines.push(`${s.id}. [${mark}] ${s.description}`);
		if (s.acceptanceCriteria.length > 0) lines.push(`   Accept: ${s.acceptanceCriteria.join("; ")}`);
		lines.push(`   Verify: ${s.verifyMethod}`);
	}
	if (plan.verification.length > 0) {
		lines.push("");
		lines.push(`Verification (last ${VERIFICATION_TAIL} of ${plan.verification.length}):`);
		for (const v of plan.verification.slice(-VERIFICATION_TAIL)) {
			lines.push(`- ${v.phase} (${v.method}, ${saidBy(v)}): ${v.result}${v.finding ? ` — finding: ${v.finding}` : ""}${v.fix ? ` — fix: ${v.fix}` : ""}`);
		}
	}
	const recentLessons = plan.lessons.slice(-LESSONS_TAIL);
	if (plan.lessonsSummary || recentLessons.length > 0) {
		lines.push("");
		lines.push(`Lessons (rolling summary + last ${LESSONS_TAIL}):`);
		if (plan.lessonsSummary) lines.push(`Summary: ${plan.lessonsSummary}`);
		for (const l of recentLessons) lines.push(`- [${l.kind}] ${l.text}`);
	}
	lines.push("");
	lines.push(nextPhaseGuidance(plan));
	lines.push("");
	lines.push(
		isWriteBlocked(plan)
			? "Writes to project files are blocked until the plan is approved (gate)."
			: "Writes are unblocked (gate passed); keep to the steps in order.",
	);
	lines.push(`The user can read it at ~/PLAN-${plan.slug}.md.`);

	const content = lines.join("\n");
	const hash = createHash("sha256").update(content).digest("hex").slice(0, 12);
	return { content, hash, bytes: Buffer.byteLength(content) };
}
