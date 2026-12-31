// pi-plan: a plan is written, checked and approved before pi can write anything.
// Ground → Draft → Verify → Hunt (optional) → Gate (the user) → Execute.
//
// Plans live in ~/.pi/agent/mnemos/pi-plan/<slug>.json with a readable copy at
// ~/PLAN-<slug>.md. Which plan is active belongs to the session, so another
// session isn't held up by it. This extension runs every check itself, and what
// pi only says it checked is labelled that way.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { emptyPlan, SLUG_RE, type Plan, type PlanStep } from "./schema.ts";
import { deletePlan, listPlans, loadPlan, rebaseAndAppend, renderPlanMarkdown, savePlan } from "./store.ts";
import { buildPlanSnapshot, SNAPSHOT_CUSTOM_TYPE } from "./injection.ts";
import { genVerificationQuestions, lintGrounding, resolvePath } from "./grounding.ts";
import { extractProbeCommands, runCommands, type DynamicPassResult } from "./probe.ts";
import { appendLesson, renderLessonsForPrompt } from "./lessons.ts";
import {
	HUNT_ENV,
	HUNT_MAX_ROUNDS,
	HUNT_QUOTA_DEFAULT,
	cleanupHuntSystemPrompt,
	postGateHuntPrompt,
	preGateHuntPrompt,
	spawnHuntInstance,
	writeHuntSystemPrompt,
} from "./hunt.ts";
import { PI_STATUSES, approve, gateBlockers, isWriteBlocked, planHash, reject, renderGateReport, revoke } from "./gate.ts";
import { bashProblem, toolProblem } from "./guard.ts";

const ACTIVE_ENTRY = "pi-plan-active";
const STEP_CHECK_TIMEOUT_MS = 300_000;

const PLAN_TOOL_PARAMS = Type.Object({
	action: StringEnum(["new", "update", "check", "verify", "lesson", "status", "replan", "done", "hunt"] as const),
	slug: Type.Optional(Type.String({ description: "Name for action=new. Everything else works on the active plan." })),
	goal: Type.Optional(Type.String()),
	cwd: Type.Optional(Type.String({ description: "Folder that relative paths and checks use. Defaults to the session's." })),
	constraints: Type.Optional(Type.Array(Type.String())),
	openQuestions: Type.Optional(Type.Array(Type.String())),
	probes: Type.Optional(
		Type.Array(Type.String(), {
			description: "Shell commands that pass right now and prove what the plan assumes. Replaces the list.",
		}),
	),
	steps: Type.Optional(
		Type.Array(
			Type.Object({
				description: Type.String(),
				filesTouched: Type.Optional(
					Type.Array(Type.String({ description: "A path, or new:path for a file the step creates" })),
				),
				acceptanceCriteria: Type.Optional(Type.Array(Type.String())),
				verifyMethod: Type.String({
					description: "How to prove it once built, with the command in backticks, like `bun test`",
				}),
				evidence: Type.Optional(Type.Array(Type.String({ description: "What you read, like src/a.ts:12" }))),
			}),
		),
	),
	step: Type.Optional(Type.Number({ description: "The step number, for action=done." })),
	status: Type.Optional(StringEnum(["draft", "verifying", "gated"] as const)),
	phase: Type.Optional(Type.String({ description: "For action=verify: ground|static|dynamic|independent|hunt|revise" })),
	method: Type.Optional(Type.String()),
	result: Type.Optional(Type.String()),
	finding: Type.Optional(Type.String()),
	fix: Type.Optional(Type.String()),
	kind: Type.Optional(StringEnum(["found", "fixed", "rejected"] as const)),
	text: Type.Optional(Type.String()),
	round: Type.Optional(Type.Number()),
	quota: Type.Optional(Type.Number({ description: "How many issues a hunt looks for (default 5)." })),
	reason: Type.Optional(Type.String({ description: "For action=replan, why." })),
});

interface EntryLike {
	type: string;
	id?: string;
	customType?: string;
	data?: unknown;
	details?: unknown;
	targetId?: string;
}

export default function piPlanExtension(pi: ExtensionAPI): void {
	// A hunt's own pi works on one plan and can only read it and add to its log.
	const huntSlug = process.env[HUNT_ENV] || null;
	let activeSlug: string | null = huntSlug;
	let lastInjectedHash: string | null = null;
	let huntAllowedAnyway = false;
	let pruneAfterCompact = false;
	const shutdown = new AbortController();

	function setActive(slug: string | null): void {
		activeSlug = slug;
		lastInjectedHash = null;
		pi.appendEntry(ACTIVE_ENTRY, { slug });
	}

	// Null when there's no active plan. Throws when there is one that can't be read.
	async function activePlan(): Promise<Plan | null> {
		return activeSlug ? await loadPlan(activeSlug) : null;
	}

	// One change at a time, since tool calls in a turn run together and each one
	// loads, changes and saves the whole plan.
	let queue: Promise<unknown> = Promise.resolve();
	function locked<T>(fn: () => Promise<T>): Promise<T> {
		const run = queue.then(fn, fn);
		queue = run.catch(() => {});
		return run;
	}

	/** Loads the plan fresh, changes it and saves it. */
	function change(slug: string, fn: (plan: Plan) => void): Promise<Plan> {
		return locked(() =>
			rebaseAndAppend(slug, undefined, (p) => {
				fn(p);
				p.updatedAt = Date.now();
			}),
		);
	}

	// ---------- the session's plan, and showing it to the model ----------

	function restore(ctx: ExtensionContext): void {
		if (huntSlug) return;
		activeSlug = null;
		lastInjectedHash = null;
		for (const entry of ctx.sessionManager.getBranch() as EntryLike[]) {
			if (entry.type === "custom" && entry.customType === ACTIVE_ENTRY) {
				const slug = (entry.data as { slug?: unknown } | undefined)?.slug;
				activeSlug = typeof slug === "string" && SLUG_RE.test(slug) ? slug : null;
			} else if (entry.type === "custom_message" && entry.customType === SNAPSHOT_CUSTOM_TYPE) {
				lastInjectedHash = (entry.details as { hash?: string } | undefined)?.hash ?? null;
			}
		}
	}
	pi.on("session_start", async (_event, ctx) => restore(ctx));
	pi.on("session_tree", async (_event, ctx) => restore(ctx));
	pi.on("session_shutdown", async () => shutdown.abort());

	async function snapshotMessage() {
		if (huntSlug) return;
		const plan = await activePlan().catch(() => null);
		if (!plan) return;
		const snap = buildPlanSnapshot(plan);
		if (snap.hash === lastInjectedHash) return;
		lastInjectedHash = snap.hash;
		return {
			customType: SNAPSHOT_CUSTOM_TYPE,
			content: snap.content,
			display: false,
			details: { hash: snap.hash, ts: new Date().toISOString() },
		};
	}

	pi.on("before_agent_start", async (event) => {
		// Runs started by custom messages would loop the injection; gate on user.
		if (event.messageType !== "user") return;
		const message = await snapshotMessage();
		return message && { message };
	});

	// The summary may have dropped the plan, and a long run can compact halfway.
	pi.on("session_compact", async () => {
		lastInjectedHash = null;
		pruneAfterCompact = true;
		const message = await snapshotMessage();
		if (message) pi.sendMessage(message, { triggerTurn: false });
	});

	// Stale snapshot copies are only pruned right after a compaction, when the
	// prompt cache is gone anyway. context_edit rewrites the context near its
	// start, so pruning at any other settle makes the next message reread the
	// whole chat (2026-12-31: 98,950 tokens, 74 seconds). Older snapshots stay
	// in context meanwhile; each new snapshot says it replaces them.
	pi.on("agent_before_settle", async (event, ctx) => {
		if (!pruneAfterCompact) return;
		pruneAfterCompact = false;
		const branch = ctx.sessionManager.getBranch() as EntryLike[];
		const snapshots = branch.filter(
			(e) => e.type === "custom_message" && e.customType === SNAPSHOT_CUSTOM_TYPE && e.id,
		);
		const alreadyEdited = new Set(
			branch.filter((e) => e.type === "context_edit" && e.targetId).map((e) => e.targetId),
		);
		const stale = snapshots.slice(0, -1).filter((e) => !alreadyEdited.has(e.id));
		if (stale.length === 0) return;
		return {
			entries: [
				...event.entries,
				...stale.map((e) => ({
					type: "context_edit" as const,
					targetId: e.id as string,
					replacement: null,
				})),
			],
		};
	});

	// ---------- nothing but reading until it's approved ----------

	pi.on("tool_call", async (event) => {
		// A plan that can't be read blocks too, or a broken file would open the gate.
		const plan = await activePlan().catch(() => "unreadable" as const);
		if (plan !== "unreadable" && !isWriteBlocked(plan)) return;
		const problem = toolProblem(event.toolName, event.input as Record<string, unknown>);
		if (!problem) return;
		return {
			block: true,
			reason:
				plan === "unreadable"
					? `pi-plan: ${problem}, and the active plan "${activeSlug}" is missing or corrupt. Ask the user to run /plan-use, which leaves it.`
					: `pi-plan: ${problem}. Only reading works until the user approves the plan with /plan-gate (status: ${plan!.status}).`,
		};
	});

	// ---------- the plan tool ----------

	pi.registerTool({
		name: "plan",
		label: "Plan",
		description:
			"Write a plan, get it approved and work through it. Nothing can be written until the user approves it. " +
			"Actions: new (start one), update (goal/cwd/constraints/openQuestions/probes/steps/status, lists are replaced), " +
			"check (lint the plan and run its read-only probes), verify (log something you checked by reading: phase+method+result), " +
			"lesson (kind+text), status (show it), done (step: run that step's check and mark it done if it passes), " +
			"replan (reason: it turned out wrong, so go back for a new approval), " +
			"hunt (a fresh pi looks for mistakes in the plan, or in the code once it's approved).",
		promptSnippet: "Write a plan, get it approved, and work through its steps.",
		promptGuidelines: [
			"Every plan step needs acceptanceCriteria, evidence citing files you actually read, and a verifyMethod with a command in backticks.",
			"Changing an approved plan takes its approval away, so only do it when the plan is wrong.",
		],
		parameters: PLAN_TOOL_PARAMS,

		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			try {
				return { content: [{ type: "text", text: await runAction(params, ctx, signal ?? undefined) }], details: {} };
			} catch (error) {
				return {
					content: [{ type: "text", text: `plan tool error: ${error instanceof Error ? error.message : String(error)}` }],
					details: { error: true },
				};
			}
		},
	});

	async function createPlan(slug: string, goal: string, cwd: string): Promise<string | null> {
		return locked(async () => {
			if (!SLUG_RE.test(slug)) return `"${slug}" isn't a valid name, it must match ${SLUG_RE}`;
			if ((await listPlans()).includes(slug)) return `Plan "${slug}" already exists, so pick another name`;
			await savePlan(emptyPlan(slug, goal.trim() || `Plan for ${slug}`, Date.now(), cwd));
			setActive(slug);
			return null;
		});
	}

	async function runAction(params: Record<string, any>, ctx: ExtensionContext, signal?: AbortSignal): Promise<string> {
		const action = params.action as string;
		if (huntSlug && !["verify", "lesson", "status"].includes(action))
			return `action=${action} isn't for a hunt. Report what you find and log it with verify and lesson.`;

		if (action === "new") {
			const slug = String(params.slug ?? "");
			const problem = await createPlan(slug, String(params.goal ?? ""), resolvePath(params.cwd ?? ".", ctx.cwd));
			return problem ?? buildPlanSnapshot(await loadPlan(slug)).content;
		}

		const slug = activeSlug;
		if (!slug) return "There's no active plan. Start one with action=new.";

		switch (action) {
			case "status":
				return buildPlanSnapshot(await loadPlan(slug)).content;

			case "update": {
				let revoked = false;
				const plan = await change(slug, (p) => {
					const before = planHash(p);
					const wasApproved = !isWriteBlocked(p);
					for (const key of ["goal", "constraints", "openQuestions", "probes"] as const) {
						if (params[key] !== undefined) Object.assign(p, { [key]: params[key] });
					}
					if (params.cwd !== undefined) p.cwd = resolvePath(params.cwd, ctx.cwd);
					if (params.steps !== undefined) p.steps = mergeSteps(p.steps, params.steps);
					if (params.status !== undefined && !PI_STATUSES.includes(params.status))
						throw new Error(`status ${params.status} can't be set, it comes from /plan-gate or from passing checks`);
					if (params.status !== undefined) revoke(p, params.status);
					else if (planHash(p) !== before && p.status !== "verifying") revoke(p, "draft");
					revoked = wasApproved && isWriteBlocked(p);
				});
				const lint = await lintGrounding(plan);
				return [
					`Updated "${slug}" (${plan.status}, ${plan.steps.length} steps, ${plan.probes.length} probes).`,
					...(revoked ? ["That took its approval away, so writes are blocked until the user runs /plan-gate again."] : []),
					lint.length > 0 ? `The lint found ${lint.length}:\n${lint.map((l) => `- ${l}`).join("\n")}` : "The lint is clean.",
				].join("\n");
			}

			case "check": {
				const plan = await loadPlan(slug);
				const lint = await lintGrounding(plan);
				const later = plan.probes.filter((p) => bashProblem(p) !== null);
				const now = plan.probes.filter((p) => bashProblem(p) === null);
				const run = await runCommands(now, { cwd: plan.cwd, signal });
				const findings = [...lint, ...run.findings];
				if (plan.steps.length === 0) findings.push("it has no steps");
				if (plan.probes.length === 0) findings.push("it has no probes, so nothing about it has been tested");
				await change(slug, (p) => {
					p.verification.push({
						ts: Date.now(),
						by: "code",
						phase: "check",
						method: `lint and ${now.length} of ${plan.probes.length} probes`,
						result: findings.length === 0 ? "clean" : `${findings.length} findings`,
						...(findings.length > 0 ? { finding: findings.join("; ") } : {}),
					});
				});
				return [
					findings.length > 0 ? `Found ${findings.length}:\n${findings.map((f) => `- ${f}`).join("\n")}` : "Clean.",
					...now.map((c, i) => `${run.results[i]!.exitCode === 0 ? "pass" : "FAIL"}  ${c}`),
					...later.map((c) => `waits for /plan-gate, since it isn't read-only  ${c}`),
					"",
					"Ask yourself, and answer from the files and not from the plan:",
					...genVerificationQuestions(plan).map((q) => `- ${q}`),
				].join("\n");
			}

			case "verify": {
				const plan = await change(slug, (p) => {
					p.verification.push({
						ts: Date.now(),
						by: "pi",
						phase: String(params.phase ?? "verify"),
						method: String(params.method ?? "unspecified"),
						result: String(params.result ?? "no result recorded"),
						...(params.finding ? { finding: String(params.finding) } : {}),
						...(params.fix ? { fix: String(params.fix) } : {}),
					});
				});
				return `Logged (${plan.verification.length} total).`;
			}

			case "lesson": {
				const plan = await change(slug, (p) => {
					appendLesson(p, {
						ts: Date.now(),
						...(params.round !== undefined ? { round: Number(params.round) } : {}),
						kind: params.kind ?? "found",
						text: String(params.text ?? ""),
					});
				});
				return `Lesson recorded (${plan.lessons.length} kept).`;
			}

			case "replan": {
				const reason = String(params.reason ?? "it turned out to be more complex");
				await change(slug, (p) => {
					revoke(p, "verifying");
					p.verification.push({ ts: Date.now(), by: "pi", phase: "revise", method: "replan", result: reason });
				});
				return "Back to verifying, and writes are blocked. Fix the plan, run action=check, then ask the user to run /plan-gate.";
			}

			case "done":
				return await finishStep(slug, Number(params.step), signal);

			case "hunt":
				return await runHunt(slug, Number(params.quota) || HUNT_QUOTA_DEFAULT, signal);

			default:
				return `unknown action: ${action}`;
		}
	}

	/** Runs a step's own check, and only a pass marks it done. */
	async function finishStep(slug: string, id: number, signal?: AbortSignal): Promise<string> {
		const plan = await loadPlan(slug);
		if (plan.status !== "approved" && plan.status !== "executing") return `The plan is ${plan.status}, so there's no step to finish.`;
		if (isWriteBlocked(plan)) return "The plan changed since it was approved, so the user has to run /plan-gate again.";
		const step = plan.steps.find((s) => s.id === id);
		if (!step) return `There's no step ${id}. It has ${plan.steps.length}.`;

		const commands = extractProbeCommands({ steps: [step] }).map((c) => c.command);
		const run = await runCommands(commands, { cwd: plan.cwd, timeoutMs: STEP_CHECK_TIMEOUT_MS, signal });
		const passed = commands.length > 0 && run.findings.length === 0;
		const after = await change(slug, (p) => {
			p.verification.push({
				ts: Date.now(),
				by: "code",
				phase: "done",
				method: `step ${id}: ${commands.join("; ")}`,
				result: passed ? "passed" : "failed",
				...(passed ? {} : { finding: run.findings.join("; ").slice(0, 500) }),
			});
			// The plan could have changed or lost its approval while the check ran.
			if (!passed || p.approvedHash !== plan.approvedHash || isWriteBlocked(p)) return;
			p.steps.find((s) => s.id === id)!.status = "done";
			p.status = p.steps.every((s) => s.status === "done") ? "done" : "executing";
		});
		if (!passed) return `Step ${id} isn't done, its check didn't pass:\n${run.findings.join("\n")}`;
		if (after.steps.find((s) => s.id === id)?.status !== "done") return `Step ${id} passed, but the plan changed meanwhile, so it isn't marked.`;
		const left = after.steps.filter((s) => s.status !== "done").length;
		return `Step ${id} passed its check and is done. ${left === 0 ? "That's the whole plan." : `${left} left.`}`;
	}

	// ---------- hunt ----------

	async function runHunt(slug: string, quota: number, signal?: AbortSignal): Promise<string> {
		const anyway = huntAllowedAnyway;
		huntAllowedAnyway = false;
		let full = false;
		const plan = await change(slug, (p) => {
			full = p.huntRounds >= HUNT_MAX_ROUNDS && !anyway;
			if (!full) p.huntRounds++;
		});
		if (full) return `This plan has had its ${HUNT_MAX_ROUNDS} hunt rounds. The user can run another with /plan-hunt.`;

		const preGate = isWriteBlocked(plan);
		const lessons = renderLessonsForPrompt(plan);
		const prompt = preGate
			? preGateHuntPrompt({ planMarkdown: renderPlanMarkdown(plan), lessons, quota })
			: postGateHuntPrompt({
					target: `the code built for this plan, in ${plan.cwd}\n\n${renderPlanMarkdown(plan)}\n`,
					lessons,
					quota,
				});
		const sys = await writeHuntSystemPrompt(
			"You are a fresh adversarial reviewer for the pi-plan pipeline. You have no prior context; " +
				"the lessons list in your prompt is your only history. Be mechanical: a finding is substantive " +
				"only if you can show a check that fails before the fix and passes after.",
		);
		try {
			const run = await spawnHuntInstance(prompt, {
				cwd: plan.cwd,
				slug,
				systemPromptFile: sys.filePath,
				signal: AbortSignal.any([shutdown.signal, ...(signal ? [signal] : [])]),
			});
			const result = run.stopped
				? "stopped by the user"
				: run.timedOut
					? "timed out, so it's incomplete"
					: run.exitCode === 0
						? "finished"
						: `exited ${run.exitCode ?? "without starting"}`;
			await change(slug, (p) => {
				p.verification.push({
					ts: Date.now(),
					by: "code",
					phase: "hunt",
					method: `${preGate ? "plan" : "code"} hunt, round ${plan.huntRounds}`,
					result,
					...(run.exitCode !== 0 && run.stderr ? { finding: run.stderr.slice(-500) } : {}),
				});
			});
			return `Hunt round ${plan.huntRounds} ${result}.\n\n${run.report || "(it reported nothing)"}`;
		} finally {
			await cleanupHuntSystemPrompt(sys.dir);
		}
	}

	// ---------- commands ----------

	pi.registerCommand("plan-new", {
		description: "Start a plan: /plan-new <name> [goal]",
		handler: async (args, ctx) => {
			const [slug = "", ...goal] = args.trim().split(/\s+/);
			const problem = await createPlan(slug, goal.join(" "), ctx.cwd);
			ctx.ui.notify(problem ?? `Plan "${slug}" started. Read it at ~/PLAN-${slug}.md`, problem ? "error" : "info");
		},
	});

	pi.registerCommand("plan-use", {
		description: "Switch this session to a plan: /plan-use <name>, or no name to leave the current one",
		handler: async (args, ctx) => {
			const slug = args.trim();
			if (!slug) {
				ctx.ui.notify(activeSlug ? `Left "${activeSlug}". It's still saved.` : "This session has no plan.", "info");
				if (activeSlug) setActive(null);
				return;
			}
			try {
				const plan = await loadPlan(slug);
				setActive(slug);
				ctx.ui.notify(`Now on "${slug}" (${plan.status}).`, "info");
			} catch (error) {
				ctx.ui.notify(`Can't use "${slug}": ${(error as Error).message}`, "error");
			}
		},
	});

	pi.registerCommand("plan-list", {
		description: "List every plan",
		handler: async (_args, ctx) => {
			const lines: string[] = [];
			for (const s of await listPlans()) {
				const plan = await loadPlan(s).catch(() => null);
				const done = plan?.steps.filter((st) => st.status === "done").length;
				lines.push(`${s === activeSlug ? "*" : " "} ${s}, ${plan ? `${plan.status} (${done}/${plan.steps.length} steps)` : "unreadable"}`);
			}
			ctx.ui.notify(lines.join("\n") || "No plans yet. /plan-new <name> to start one.", "info");
		},
	});

	pi.registerCommand("plan-gate", {
		description: "Check the active plan and approve, reject or discard it",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("The gate needs pi's normal screen.", "error");
				return;
			}
			try {
				await gate(ctx);
			} catch (error) {
				ctx.ui.notify(`The gate failed, so nothing was approved: ${(error as Error).message}`, "error");
			}
		},
	});

	async function gate(ctx: ExtensionContext): Promise<void> {
		const plan = await activePlan();
		if (!plan) {
			ctx.ui.notify("This session has no plan.", "error");
			return;
		}
		const slug = plan.slug;
		const shown = planHash(plan);

		// Probes that can do more than read only run once the user has seen them.
		const risky = plan.probes.filter((p) => bashProblem(p) !== null);
		let probes: DynamicPassResult | null = null;
		if (
			risky.length === 0 ||
			(await ctx.ui.confirm("Run these to check the plan?", `In ${plan.cwd}:\n${risky.join("\n")}`))
		) {
			ctx.ui.notify(`Running ${plan.probes.length} probes...`, "info");
			probes = await runCommands(plan.probes, { cwd: plan.cwd, signal: shutdown.signal });
		}
		const blockers = gateBlockers(plan, await lintGrounding(plan), probes);
		const report = renderGateReport(plan, blockers, probes);

		const answer = await ctx.ui.custom<"approve" | "reject" | "discard" | null>((tui, theme, keybindings, done) => {
			let top = 0;
			let page = 10;
			let last = 0;
			const move = (by: number) => {
				top = Math.max(0, Math.min(last, top + by));
				tui.requestRender();
			};
			return {
				render(width: number): string[] {
					const lines = report.flatMap((l) => (l === "" ? [""] : wrapTextWithAnsi(l.replace(/[\x00-\x1f\x7f-\x9f]/g, " "), width)));
					page = Math.max(5, tui.terminal.rows - 8);
					last = Math.max(0, lines.length - page);
					top = Math.min(top, last);
					const keys = `${blockers.length === 0 ? "a approve, " : ""}r reject with notes, d discard, esc leave it`;
					const more = last > 0 ? `, up/down and space scroll (${Math.min(top + page, lines.length)}/${lines.length})` : "";
					return [...lines.slice(top, top + page), "", ...wrapTextWithAnsi(theme.fg("accent", keys + more), width)];
				},
				handleInput(data: string): void {
					if (data === "a" && blockers.length === 0) done("approve");
					else if (data === "r") done("reject");
					else if (data === "d") done("discard");
					else if (data === "k" || keybindings.matches(data, "tui.select.up")) move(-1);
					else if (data === "j" || keybindings.matches(data, "tui.select.down")) move(1);
					else if (data === " " || keybindings.matches(data, "tui.select.pageDown")) move(page);
					else if (data === "b" || keybindings.matches(data, "tui.select.pageUp")) move(-page);
					else if (data === "q" || keybindings.matches(data, "tui.select.cancel")) done(null);
				},
				invalidate(): void {},
			};
		});

		if (!answer) return;
		if (answer === "discard") {
			if (!(await ctx.ui.confirm("Discard the plan?", `This deletes "${slug}" and its log.`))) return;
			await locked(() => deletePlan(slug));
			setActive(null);
			ctx.ui.notify(`Discarded "${slug}".`, "info");
			return;
		}
		if (answer === "reject") {
			const notes = await ctx.ui.input("What should change?", "");
			await change(slug, (p) => reject(p, notes?.trim() || undefined));
			ctx.ui.notify(`"${slug}" is back to a draft.`, "info");
			return;
		}
		let changed = false;
		await change(slug, (p) => {
			changed = planHash(p) !== shown;
			if (!changed) approve(p, `${plan.probes.length} probes passed`);
		});
		if (changed) ctx.ui.notify("The plan changed while you were reading, so it wasn't approved. Run /plan-gate again.", "error");
		else ctx.ui.notify(`Approved "${slug}", so pi can write now.`, "info");
	}

	pi.registerCommand("plan-hunt", {
		description: "Have a fresh pi look for mistakes, even past the round limit",
		handler: async (_args, ctx) => {
			if (!activeSlug || !ctx.isIdle()) {
				ctx.ui.notify(activeSlug ? "Wait for pi to finish first." : "This session has no plan.", "error");
				return;
			}
			// Goes through the tool so Escape stops it and pi sees the report.
			huntAllowedAnyway = true;
			pi.sendUserMessage("Run one hunt round now with the plan tool, action=hunt, then tell me what it found.");
		},
	});
}

/** New steps from the tool. One that's the same as before keeps its progress. */
function mergeSteps(old: PlanStep[], raw: Record<string, any>[]): PlanStep[] {
	return raw.map((s, i) => {
		const step: PlanStep = {
			id: i + 1,
			description: String(s.description ?? ""),
			filesTouched: s.filesTouched ?? [],
			acceptanceCriteria: s.acceptanceCriteria ?? [],
			verifyMethod: String(s.verifyMethod ?? ""),
			status: "pending",
			evidence: s.evidence ?? [],
		};
		const same = old.find((o) => JSON.stringify({ ...o, id: 0, status: "" }) === JSON.stringify({ ...step, id: 0, status: "" }));
		return same ? { ...step, status: same.status } : step;
	});
}
