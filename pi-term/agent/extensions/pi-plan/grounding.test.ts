import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyPlan, type Plan } from "./schema.ts";
import { genVerificationQuestions, lintGrounding, looksLikePath } from "./grounding.ts";

const base = await mkdtemp(join(tmpdir(), "pi-plan-ground-"));
afterAll(async () => {
	await rm(base, { recursive: true, force: true });
});
await writeFile(join(base, "real.ts"), "line1\nline2\nline3\n", "utf8");

function planWith(steps: Plan["steps"]): Plan {
	const p = emptyPlan("g", "Goal", Date.now());
	p.steps = steps;
	return p;
}

describe("grounding lint", () => {
	test("looksLikePath distinguishes paths from prose", () => {
		expect(looksLikePath("~/code/x.ts")).toBe(true);
		expect(looksLikePath("src/a.ts")).toBe(true);
		expect(looksLikePath("a.ts")).toBe(true);
		expect(looksLikePath("doc section 3")).toBe(false);
		expect(looksLikePath("probe output: ok")).toBe(false);
	});

	test("grounded step passes", async () => {
		const p = planWith([
			{
				id: 1,
				description: "edit real.ts",
				filesTouched: ["real.ts"],
				acceptanceCriteria: ["done"],
				verifyMethod: "`bun test`",
				status: "pending",
				evidence: ["real.ts:2"],
			},
		]);
		expect(await lintGrounding(p, base)).toEqual([]);
	});

	test("hallucinated file is flagged", async () => {
		const p = planWith([
			{
				id: 1,
				description: "edit ghost.ts",
				filesTouched: ["ghost.ts"],
				acceptanceCriteria: ["done"],
				verifyMethod: "`bun test`",
				status: "pending",
				evidence: ["ghost.ts:1"],
			},
		]);
		const findings = await lintGrounding(p, base);
		expect(findings.some((f) => f.includes("ghost.ts") && f.includes("does not exist"))).toBe(true);
	});

	test("step with no evidence is flagged as hallucination candidate", async () => {
		const p = planWith([
			{
				id: 1,
				description: "magic",
				filesTouched: [],
				acceptanceCriteria: ["ok"],
				verifyMethod: "vibes",
				status: "pending",
				evidence: [],
			},
		]);
		const findings = await lintGrounding(p, base);
		expect(findings.some((f) => f.includes("no evidence"))).toBe(true);
	});

	test("line citation beyond EOF is flagged", async () => {
		const p = planWith([
			{
				id: 1,
				description: "x",
				filesTouched: [],
				acceptanceCriteria: ["ok"],
				verifyMethod: "`true`",
				status: "pending",
				evidence: ["real.ts:999"],
			},
		]);
		const findings = await lintGrounding(p, base);
		expect(findings.some((f) => f.includes("line 999"))).toBe(true);
	});

	test("trailing-newline files count exact lines (phantom last line flagged, real count reported)", async () => {
		// base/real.ts is "line1\nline2\nline3\n" — 3 real lines, not 4.
		const p = planWith([
			{
				id: 1,
				description: "x",
				filesTouched: [],
				acceptanceCriteria: ["ok"],
				verifyMethod: "`true`",
				status: "pending",
				evidence: ["real.ts:4"],
			},
		]);
		const findings = await lintGrounding(p, base);
		expect(findings.some((f) => f.includes("line 4") && f.includes("has 3 lines"))).toBe(true);
		// last real line still passes
		const p2 = planWith([
			{
				id: 1,
				description: "x",
				filesTouched: [],
				acceptanceCriteria: ["ok"],
				verifyMethod: "`true`",
				status: "pending",
				evidence: ["real.ts:3"],
			},
		]);
		expect(await lintGrounding(p2, base)).toEqual([]);
	});

	test("a step needs a command and acceptance criteria", async () => {
		const step = { id: 1, description: "x", filesTouched: [], acceptanceCriteria: [], verifyMethod: "look at it", status: "pending" as const, evidence: ["real.ts"] };
		const findings = await lintGrounding(planWith([step]), base);
		expect(findings.some((f) => f.includes("no command in backticks"))).toBe(true);
		expect(findings.some((f) => f.includes("no acceptance criteria"))).toBe(true);
	});

	test("new:path is fine until the file exists, and a path cited twice is reported once", async () => {
		const step = { id: 1, description: "x", filesTouched: ["new:made.ts"], acceptanceCriteria: ["ok"], verifyMethod: "`true`", status: "pending" as const, evidence: ["real.ts"] };
		expect(await lintGrounding(planWith([step]), base)).toEqual([]);
		expect((await lintGrounding(planWith([{ ...step, filesTouched: ["new:real.ts"] }]), base))[0]).toContain("already exists");
		expect((await lintGrounding(planWith([{ ...step, filesTouched: ["gone.ts"], evidence: ["gone.ts"] }]), base)).length).toBe(1);
	});

	test("verification questions cover every step + goal", () => {
		const p = planWith([
			{
				id: 1,
				description: "a",
				filesTouched: ["real.ts"],
				acceptanceCriteria: ["ok"],
				verifyMethod: "`true`",
				status: "pending",
				evidence: ["real.ts"],
			},
		]);
		const qs = genVerificationQuestions(p);
		expect(qs.some((q) => q.includes("Goal"))).toBe(true);
		expect(qs.some((q) => q.includes("Step 1"))).toBe(true);
	});
});