import { describe, expect, test } from "bun:test";
import { emptyPlan } from "./schema.ts";
import {
	HUNT_MAX_ROUNDS,
	HUNT_QUOTA_DEFAULT,
	extractFinalAssistantText,
	postGateHuntPrompt,
	preGateHuntPrompt,
} from "./hunt.ts";

describe("hunt templates", () => {
	test("defaults: quota 5, max 3 rounds", () => {
		expect(HUNT_QUOTA_DEFAULT).toBe(5);
		expect(HUNT_MAX_ROUNDS).toBe(3);
	});

	test("pre-gate prompt: adversarial quota, lessons first, probe-only, no project writes", () => {
		const plan = emptyPlan("h", "Goal");
		plan.lessons.push({ ts: 1, kind: "fixed", text: "old bug fixed" });
		const p = preGateHuntPrompt({ planMarkdown: "# Plan: h", lessons: "- [fixed] old bug fixed", quota: 5 });
		expect(p).toContain("up to 5 wrong or ungrounded steps");
		expect(p).toContain("Read the lessons list first");
		expect(p).toContain("old bug fixed");
		expect(p).toContain("probe");
		expect(p).toContain("plan store ONLY");
		expect(p).toContain("substantive");
		expect(p).toContain("action=lesson kind=fixed"); // lessons carryover between rounds
	});

	test("post-gate prompt: test-first template", () => {
		const p = postGateHuntPrompt({ target: "the code for plan h", lessons: "(no lessons yet)", quota: 5 });
		expect(p).toContain("up to 5 issues with the code for plan h");
		expect(p).toContain("Write a test that fails because of it");
		expect(p).toContain("nothing else broke");
		expect(p).toContain("mechanical");
	});
});

describe("pi --mode json parsing", () => {
	const fixture = [
		'{"type":"session_start","sessionId":"x"}',
		'{"type":"message_end","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}',
		'{"type":"message_end","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"first report"}]}}',
		'{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"final report with findings"}]}}',
		"not json at all",
		'{"type":"message_end","message":{"role":"toolResult","content":[]}}',
	].join("\n");

	test("extracts the LAST assistant text, skipping junk lines", () => {
		expect(extractFinalAssistantText(fixture)).toBe("final report with findings");
	});

	test("empty input → empty string", () => {
		expect(extractFinalAssistantText("")).toBe("");
		expect(extractFinalAssistantText("garbage\nno json")).toBe("");
	});

	test("thinking-only assistant message still yields text", () => {
		const j = '{"type":"message_end","message":{"role":"assistant","content":[{"type":"thinking","thinking":"thought it over"}]}}';
		expect(extractFinalAssistantText(j)).toBe("thought it over");
	});
});