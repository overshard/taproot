// Lessons: Reflexion-style notes, per-plan, capped at 20 (F5).
// On overflow the oldest entry compresses into one rolling summary line, so
// fresh hunt rounds keep the history without unbounded growth.
import type { LessonEntry, Plan } from "./schema.ts";

export const LESSON_CAP = 20;

/** Append a lesson to the plan (mutates + returns the plan). Overflow folds
 *  the oldest entries into lessonsSummary until the list is back at the cap. */
export function appendLesson(plan: Plan, entry: LessonEntry): Plan {
	plan.lessons.push(entry);
	while (plan.lessons.length > LESSON_CAP) {
		const oldest = plan.lessons.shift()!;
		plan.lessonsSummary = plan.lessonsSummary
			? `${plan.lessonsSummary} | ${oldest.text}`
			: oldest.text;
	}
	plan.updatedAt = Date.now();
	return plan;
}

/** Lessons rendered for a hunt prompt: the rolling summary first (so a fresh
 *  instance doesn't re-report compressed-but-fixed issues), then the kept entries. */
export function renderLessonsForPrompt(plan: Plan): string {
	const parts: string[] = [];
	if (plan.lessonsSummary) {
		parts.push(`Compressed older lessons: ${plan.lessonsSummary}`);
	}
	for (const l of plan.lessons) {
		parts.push(`- [${l.kind}${l.round != null ? ` round ${l.round}` : ""}] ${l.text}`);
	}
	return parts.length > 0 ? parts.join("\n") : "(no lessons yet)";
}