import { describe, expect, test } from "bun:test";
import { emptyPlan, validatePlan, type Plan } from "./schema.ts";

function validPlan(): Plan {
	return emptyPlan("test-slug", "Build the thing", Date.now());
}

describe("schema validator", () => {
	test("empty scaffold with goal is valid", () => {
		const p = validPlan();
		p.steps = [
			{
				id: 1,
				description: "Do a thing",
				filesTouched: ["src/a.ts"],
				acceptanceCriteria: ["test passes"],
				verifyMethod: "`bun test`",
				status: "pending",
				evidence: ["src/a.ts:1"],
			},
		];
		expect(validatePlan(p)).toEqual([]);
	});

	test("rejects bad slug", () => {
		const p = validPlan();
		p.slug = "Bad Slug!";
		expect(validatePlan(p).some((e) => e.includes("slug"))).toBe(true);
	});

	test("rejects empty goal", () => {
		const p = validPlan();
		p.goal = "   ";
		expect(validatePlan(p).some((e) => e.includes("goal"))).toBe(true);
	});

	test("rejects step without verifyMethod", () => {
		const p = validPlan();
		p.steps = [
			{
				id: 1,
				description: "x",
				filesTouched: [],
				acceptanceCriteria: [],
				verifyMethod: "",
				status: "pending",
				evidence: [],
			},
		];
		expect(validatePlan(p).some((e) => e.includes("verifyMethod"))).toBe(true);
	});

	test("rejects bad status", () => {
		const p = validPlan();
		(p as unknown as { status: string }).status = "shipped";
		expect(validatePlan(p).some((e) => e.includes("status"))).toBe(true);
	});

	test("rejects non-object", () => {
		expect(validatePlan(null)).toEqual(["plan is not an object"]);
		expect(validatePlan("nope")).toEqual(["plan is not an object"]);
	});

	test("rejects bad lesson kind", () => {
		const p = validPlan();
		p.lessons = [{ ts: 1, kind: "vibes", text: "x" }];
		expect(validatePlan(p).some((e) => e.includes("lessons[0].kind"))).toBe(true);
	});
});