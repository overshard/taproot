import { describe, expect, test } from "bun:test";
import { emptyPlan, type LessonEntry, type Plan } from "./schema.ts";
import { LESSON_CAP, appendLesson, renderLessonsForPrompt } from "./lessons.ts";

function plan(): Plan {
	return emptyPlan("l", "Goal");
}

function lesson(n: number): LessonEntry {
	return { ts: n, kind: "found", text: `lesson ${n}` };
}

describe("lessons cap + rolling summary (F5)", () => {
	test("under cap: no summary, all kept", () => {
		const p = plan();
		for (let i = 1; i <= LESSON_CAP; i++) appendLesson(p, lesson(i));
		expect(p.lessons.length).toBe(LESSON_CAP);
		expect(p.lessonsSummary).toBe("");
	});

	test("overflow folds oldest into rolling summary", () => {
		const p = plan();
		for (let i = 1; i <= LESSON_CAP + 5; i++) appendLesson(p, lesson(i));
		expect(p.lessons.length).toBe(LESSON_CAP);
		// the 5 oldest folded in, in order
		expect(p.lessonsSummary).toContain("lesson 1");
		expect(p.lessonsSummary).toContain("lesson 5");
		expect(p.lessons[0].text).toBe("lesson 6");
		expect(p.lessons.at(-1)!.text).toBe(`lesson ${LESSON_CAP + 5}`);
	});

	test("summary keeps accumulating across overflows", () => {
		const p = plan();
		for (let i = 1; i <= LESSON_CAP + 25; i++) appendLesson(p, lesson(i));
		expect(p.lessons.length).toBe(LESSON_CAP);
		expect(p.lessonsSummary).toContain("lesson 1");
		expect(p.lessonsSummary).toContain("lesson 25");
		expect(p.lessons[0].text).toBe("lesson 26");
	});

	test("rendered prompt shows summary first, then kept lessons", () => {
		const p = plan();
		for (let i = 1; i <= LESSON_CAP + 2; i++) appendLesson(p, lesson(i));
		const rendered = renderLessonsForPrompt(p);
		expect(rendered.indexOf("Compressed older lessons")).toBeLessThan(rendered.indexOf("lesson 21"));
		expect(rendered).toContain("- [found] lesson 22");
	});

	test("empty plan renders placeholder", () => {
		expect(renderLessonsForPrompt(plan())).toBe("(no lessons yet)");
	});
});