// pi-plan store: canonical JSON at ~/.pi/agent/mnemos/pi-plan/<slug>.json,
// ~/PLAN-<slug>.md rendered view (regenerated on every write).
// JSON is canonical; the .md is a view (plan F1). All functions take an optional
// base dir (defaults to homedir) so tests can run against a tmpdir.
import { mkdir, readFile, writeFile, readdir, unlink, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { SLUG_RE, saidBy, validatePlan, type Plan } from "./schema.ts";

/** Default store base: $PI_PLAN_STORE_HOME when set (tests sandbox here), else homedir. */
export function defaultBase(): string {
	return process.env.PI_PLAN_STORE_HOME || homedir();
}

export function planDir(base: string = defaultBase()): string {
	return join(base, ".pi", "agent", "mnemos", "pi-plan");
}

export function planPath(slug: string, base: string = defaultBase()): string {
	if (!SLUG_RE.test(slug)) throw new Error(`invalid slug: ${slug}`);
	return join(planDir(base), `${slug}.json`);
}

export function renderPath(slug: string, base: string = defaultBase()): string {
	return join(base, `PLAN-${slug}.md`);
}

export async function ensureStore(base: string = defaultBase()): Promise<void> {
	await mkdir(planDir(base), { recursive: true });
}

/** Write-then-rename so a crash mid-write can't leave a half plan.
 *  Tmp name is pid + a per-process counter: parallel saves to the same slug
 *  (e.g. concurrent plan tool calls) must not collide on one tmp path, or the
 *  loser's rename ENOENTs after the winner consumed it. */
let writeSeq = 0;
async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
	const tmp = `${path}.tmp-${process.pid}-${++writeSeq}`;
	await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
	await rename(tmp, path);
}

/** Validate + persist a plan. Throws with the validator errors if invalid. */
export async function savePlan(plan: Plan, base: string = defaultBase()): Promise<void> {
	const errs = validatePlan(plan);
	if (errs.length > 0) throw new Error(`invalid plan:\n${errs.map((e) => `- ${e}`).join("\n")}`);
	await ensureStore(base);
	await writeJsonAtomic(planPath(plan.slug, base), plan);
	await writeRender(plan, base);
}

export async function loadPlan(slug: string, base: string = defaultBase()): Promise<Plan> {
	const raw = await readFile(planPath(slug, base), "utf8");
	// Plans saved before these fields existed get the defaults.
	const stored = JSON.parse(raw);
	const plan = (
		stored && typeof stored === "object" ? { cwd: homedir(), probes: [], huntRounds: 0, ...stored } : stored
	) as Plan;
	const errs = validatePlan(plan);
	if (errs.length > 0) throw new Error(`stored plan ${slug} is invalid:\n${errs.map((e) => `- ${e}`).join("\n")}`);
	return plan;
}

/** All plan slugs in the store. */
export async function listPlans(base: string = defaultBase()): Promise<string[]> {
	let names: string[];
	try {
		names = await readdir(planDir(base));
	} catch {
		return [];
	}
	return names
		.filter((n) => n.endsWith(".json") && !n.includes(".tmp-"))
		.map((n) => n.slice(0, -".json".length))
		.sort();
}

export async function deletePlan(slug: string, base: string = defaultBase()): Promise<void> {
	await unlink(planPath(slug, base)).catch(() => {});
	await unlink(renderPath(slug, base)).catch(() => {});
}

/** Pure renderer: the human-readable view of a plan. */
export function renderPlanMarkdown(plan: Plan): string {
	const lines: string[] = [];
	lines.push(`# Plan: ${plan.slug}`, "");
	lines.push(`**Status:** ${plan.status}  ·  **Updated:** ${new Date(plan.updatedAt).toISOString()}  ·  **In:** ${plan.cwd}`);
	lines.push("", `## Goal`, "", plan.goal || "(not set)", "");
	if (plan.constraints.length > 0) {
		lines.push("## Constraints", "");
		for (const c of plan.constraints) lines.push(`- ${c}`);
		lines.push("");
	}
	if (plan.openQuestions.length > 0) {
		lines.push("## Open questions", "");
		for (const q of plan.openQuestions) lines.push(`- ${q}`);
		lines.push("");
	}
	if (plan.probes.length > 0) {
		lines.push("## Probes", "");
		for (const p of plan.probes) lines.push(`- \`${p}\``);
		lines.push("");
	}
	lines.push("## Steps", "");
	if (plan.steps.length === 0) {
		lines.push("(no steps yet)", "");
	}
	for (const s of plan.steps) {
		const mark = s.status === "done" ? "x" : " ";
		lines.push(`- [${mark}] **${s.id}.** ${s.description}`);
		if (s.filesTouched.length > 0) lines.push(`  - Files: ${s.filesTouched.join(", ")}`);
		for (const a of s.acceptanceCriteria) lines.push(`  - Accept: ${a}`);
		lines.push(`  - Verify: ${s.verifyMethod}`);
		for (const e of s.evidence) lines.push(`  - Evidence: ${e}`);
	}
	lines.push("", "## Verification log", "");
	if (plan.verification.length === 0) {
		lines.push("(nothing verified yet)", "");
	}
	for (const v of plan.verification) {
		lines.push(
			`- \`${new Date(v.ts).toISOString()}\` **${v.phase}** (${v.method}, ${saidBy(v)}): ${v.result}` +
				(v.finding ? ` — finding: ${v.finding}` : "") +
				(v.fix ? ` — fix: ${v.fix}` : ""),
		);
	}
	lines.push("", "## Lessons", "");
	if (plan.lessonsSummary) lines.push(`> ${plan.lessonsSummary}`, "");
	if (plan.lessons.length === 0) lines.push("(none yet)");
	for (const l of plan.lessons) {
		lines.push(`- ${l.kind === "found" ? "🔎" : l.kind === "fixed" ? "🔧" : "🚫"} ${l.text}`);
	}
	lines.push("");
	return lines.join("\n");
}

/** Reload the canonical plan from the store, mutate, save. Use when another
 *  process (e.g. a fresh hunt instance) may have written to the store while
 *  you held a stale in-memory copy — a naive save would clobber their writes. */
export async function rebaseAndAppend(
	slug: string,
	base: string | undefined,
	mutate: (plan: Plan) => void,
): Promise<Plan> {
	const plan = await loadPlan(slug, base);
	mutate(plan);
	await savePlan(plan, base);
	return plan;
}

/** Regenerate ~/PLAN-<slug>.md. Called on every save. */
export async function writeRender(plan: Plan, base: string = defaultBase()): Promise<void> {
	await writeFile(renderPath(plan.slug, base), renderPlanMarkdown(plan), "utf8");
}