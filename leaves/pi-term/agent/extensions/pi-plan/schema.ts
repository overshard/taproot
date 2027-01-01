// pi-plan schema: strict typed plan + validator-first checks.
// A plan is only valid if every step carries acceptanceCriteria and a
// verifyMethod — the plan's own standard applied to itself.
import { homedir } from "node:os";

export const PLAN_STATUSES = [
	"draft",
	"verifying",
	"gated",
	"approved",
	"executing",
	"done",
	"discarded",
] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const STEP_STATUSES = ["pending", "done", "blocked"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export const LESSON_KINDS = ["found", "fixed", "rejected"] as const;
export type LessonKind = (typeof LESSON_KINDS)[number];

export interface PlanStep {
	id: number;
	description: string;
	filesTouched: string[];
	acceptanceCriteria: string[];
	verifyMethod: string;
	status: StepStatus;
	evidence: string[];
}

export interface VerificationEntry {
	ts: number;
	/** Who says so. "code" is a result this extension saw itself, anything else is pi's word. */
	by?: "code" | "pi" | "user";
	phase: string; // ground | static | dynamic | independent | hunt | gate
	method: string;
	result: string;
	finding?: string;
	fix?: string;
}

/** Who a log entry comes from, in words. */
export function saidBy(v: VerificationEntry): string {
	return v.by === "code" ? "run by pi-plan" : v.by === "user" ? "the user" : "pi's word";
}

export interface LessonEntry {
	ts: number;
	round?: number;
	kind: LessonKind;
	text: string;
}

export interface Plan {
	slug: string;
	goal: string;
	/** Where relative paths resolve and checks run. */
	cwd: string;
	/** Commands that have to pass before the plan can be approved. */
	probes: string[];
	/** Hunt rounds since the plan was last approved or rejected. */
	huntRounds: number;
	/** The hash of what was approved, see planHash. */
	approvedHash?: string;
	constraints: string[];
	openQuestions: string[];
	steps: PlanStep[];
	verification: VerificationEntry[];
	lessons: LessonEntry[];
	lessonsSummary: string;
	status: PlanStatus;
	createdAt: number;
	updatedAt: number;
}

export const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

function isStringArray(v: unknown): v is string[] {
	return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** Returns [] when valid, otherwise a list of human-readable errors. */
export function validatePlan(p: unknown): string[] {
	const errs: string[] = [];
	if (typeof p !== "object" || p === null) return ["plan is not an object"];
	const o = p as Record<string, unknown>;

	if (typeof o.slug !== "string" || !SLUG_RE.test(o.slug))
		errs.push(`slug must match ${SLUG_RE} (got ${JSON.stringify(o.slug)})`);
	if (typeof o.goal !== "string" || o.goal.trim() === "")
		errs.push("goal must be a non-empty string");
	if (typeof o.cwd !== "string" || o.cwd === "") errs.push("cwd must be a non-empty string");
	if (!isStringArray(o.probes)) errs.push("probes must be string[]");
	if (typeof o.huntRounds !== "number") errs.push("huntRounds must be a number");
	if (!isStringArray(o.constraints)) errs.push("constraints must be string[]");
	if (!isStringArray(o.openQuestions)) errs.push("openQuestions must be string[]");
	if (typeof o.lessonsSummary !== "string") errs.push("lessonsSummary must be a string");
	if (typeof o.status !== "string" || !PLAN_STATUSES.includes(o.status as PlanStatus))
		errs.push(`status must be one of ${PLAN_STATUSES.join("|")} (got ${JSON.stringify(o.status)})`);
	if (typeof o.createdAt !== "number") errs.push("createdAt must be a number");
	if (typeof o.updatedAt !== "number") errs.push("updatedAt must be a number");

	if (!Array.isArray(o.steps)) {
		errs.push("steps must be an array");
	} else {
		o.steps.forEach((s: unknown, i: number) => {
			if (typeof s !== "object" || s === null) {
				errs.push(`steps[${i}] is not an object`);
				return;
			}
			const st = s as Record<string, unknown>;
			if (typeof st.id !== "number") errs.push(`steps[${i}].id must be a number`);
			if (typeof st.description !== "string" || st.description.trim() === "")
				errs.push(`steps[${i}].description must be a non-empty string`);
			if (!isStringArray(st.filesTouched))
				errs.push(`steps[${i}].filesTouched must be string[]`);
			if (!isStringArray(st.acceptanceCriteria))
				errs.push(`steps[${i}].acceptanceCriteria must be string[]`);
			if (typeof st.verifyMethod !== "string" || st.verifyMethod.trim() === "")
				errs.push(`steps[${i}].verifyMethod must be a non-empty string`);
			if (typeof st.status !== "string" || !STEP_STATUSES.includes(st.status as StepStatus))
				errs.push(`steps[${i}].status must be one of ${STEP_STATUSES.join("|")}`);
			if (!isStringArray(st.evidence)) errs.push(`steps[${i}].evidence must be string[]`);
		});
	}

	if (!Array.isArray(o.verification)) {
		errs.push("verification must be an array");
	} else {
		o.verification.forEach((v: unknown, i: number) => {
			if (typeof v !== "object" || v === null) {
				errs.push(`verification[${i}] is not an object`);
				return;
			}
			const ve = v as Record<string, unknown>;
			if (typeof ve.ts !== "number") errs.push(`verification[${i}].ts must be a number`);
			if (typeof ve.phase !== "string") errs.push(`verification[${i}].phase must be a string`);
			if (typeof ve.method !== "string") errs.push(`verification[${i}].method must be a string`);
			if (typeof ve.result !== "string") errs.push(`verification[${i}].result must be a string`);
		});
	}

	if (!Array.isArray(o.lessons)) {
		errs.push("lessons must be an array");
	} else {
		o.lessons.forEach((l: unknown, i: number) => {
			if (typeof l !== "object" || l === null) {
				errs.push(`lessons[${i}] is not an object`);
				return;
			}
			const le = l as Record<string, unknown>;
			if (typeof le.ts !== "number") errs.push(`lessons[${i}].ts must be a number`);
			if (typeof le.kind !== "string" || !LESSON_KINDS.includes(le.kind as LessonKind))
				errs.push(`lessons[${i}].kind must be one of ${LESSON_KINDS.join("|")}`);
			if (typeof le.text !== "string" || le.text.trim() === "")
				errs.push(`lessons[${i}].text must be a non-empty string`);
		});
	}

	return errs;
}

/** Empty scaffold for /plan-new. Goal/steps get filled in the Draft phase. */
export function emptyPlan(slug: string, goal: string, now = Date.now(), cwd = homedir()): Plan {
	return {
		slug,
		goal,
		cwd,
		probes: [],
		huntRounds: 0,
		constraints: [],
		openQuestions: [],
		steps: [],
		verification: [],
		lessons: [],
		lessonsSummary: "",
		status: "draft",
		createdAt: now,
		updatedAt: now,
	};
}