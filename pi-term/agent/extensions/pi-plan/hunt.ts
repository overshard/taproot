// Hunt rounds: adversarial fresh-instance bug hunting (codified from the
// pi-brave protocol). Fresh `pi --mode json -p --no-session` process per round;
// prior rounds enter only via the rendered lessons list, never via history.
//
// Spawn mechanics decision (plan open question): `pi -p` one-shot over the
// subagent example's spawn — the subagent machinery (agent discovery, parallel
// chains, streaming UI updates) is overkill here, and --no-session keeps the
// fresh-context guarantee exact: no session file, no prior turns, lessons flow
// through the prompt text only. Justified in the plan's verification log.
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const HUNT_QUOTA_DEFAULT = 5;
export const HUNT_MAX_ROUNDS = 3;
export const HUNT_TIMEOUT_MS = 600_000;
/** Set for a hunt's own pi, so it works on that plan and can only add to its log. */
export const HUNT_ENV = "PI_PLAN_HUNT";

export function preGateHuntPrompt(opts: {
	planMarkdown: string;
	lessons: string;
	quota: number;
}): string {
	return `Assume there are up to ${opts.quota} wrong or ungrounded steps in this plan.
Read the lessons list first so you don't re-report fixed issues.

## Lessons from prior rounds
${opts.lessons}

## The plan
${opts.planMarkdown}

For each issue:
1. Build a probe that fails because of it (file-exists check, grep for the claimed API,
   dependency check, dry-run). Confirm the probe fails.
2. State the fix to the plan step.
3. Confirm the probe now passes against the corrected step.
Report each issue: description, probe, fix — or why it isn't a real issue.
After reporting, log every substantive finding via the plan tool:
action=verify (phase=hunt, with probe output) AND action=lesson kind=fixed
(short text) — the next fresh round reads lessons so it doesn't re-report these.

You are pre-gate: writes go to the plan store ONLY (via the plan tool's verify/lesson
actions). Do not edit any project files. Only read-only bash works, like rg, find, cat,
test and git log, so build probes from those. Severity is mechanical: a finding is substantive
only if its probe genuinely fails before the fix and passes after.`;
}

export function postGateHuntPrompt(opts: {
	target: string;
	lessons: string;
	quota: number;
}): string {
	return `Assume there are up to ${opts.quota} issues with ${opts.target}.
Read the lessons list first so you don't re-report fixed issues.

## Lessons from prior rounds
${opts.lessons}

For each issue:
1. Write a test that fails because of it. Confirm it fails.
2. Fix the issue.
3. Confirm the test now passes and nothing else broke.
Report each issue: description, test, fix — or why it isn't a real issue.

Log every finding you fix with the plan tool (action=verify phase=hunt, action=lesson
kind=fixed). Severity is mechanical: substantive = a test that fails before the fix and
passes after; cosmetic = everything else (log it, don't chase it).`;
}

export interface HuntRunResult {
	exitCode: number | null;
	report: string;
	stderr: string;
	timedOut: boolean;
	stopped: boolean;
}

/** Spawn a fresh pi instance, feed it the prompt, collect its final assistant
 *  text. It and everything it started are killed on a timeout or when aborted. */
export async function spawnHuntInstance(
	prompt: string,
	opts: { cwd: string; slug: string; timeoutMs?: number; systemPromptFile?: string; signal?: AbortSignal },
): Promise<HuntRunResult> {
	const timeoutMs = opts.timeoutMs ?? HUNT_TIMEOUT_MS;
	const args = ["--mode", "json", "-p", "--no-session"];
	if (opts.systemPromptFile) args.push("--append-system-prompt", opts.systemPromptFile);
	args.push(prompt);

	return await new Promise<HuntRunResult>((resolve) => {
		let settled = false;
		let timedOut = false;
		let stdout = "";
		let stderr = "";
		let proc: ReturnType<typeof spawn> | undefined;
		const killTree = () => {
			const send = (signal: NodeJS.Signals) => {
				try {
					if (proc?.pid) process.kill(-proc.pid, signal);
				} catch {
					// already gone
				}
			};
			// pi gets a moment to stop its own commands, which run in groups of their own.
			send("SIGTERM");
			setTimeout(() => {
				if (!settled) send("SIGKILL");
			}, 3000);
		};
		const killTimer = setTimeout(() => {
			timedOut = true;
			killTree();
		}, timeoutMs);

		const finish = (exitCode: number | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(killTimer);
			opts.signal?.removeEventListener("abort", killTree);
			resolve({
				exitCode,
				report: extractFinalAssistantText(stdout),
				stderr: stderr.slice(-4000),
				timedOut,
				stopped: opts.signal?.aborted ?? false,
			});
		};

		try {
			proc = spawn("pi", args, {
				cwd: opts.cwd,
				env: { ...process.env, [HUNT_ENV]: opts.slug },
				detached: true, // its own process group, so killTree gets its children too
				shell: false,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (error) {
			clearTimeout(killTimer);
			resolve({
				exitCode: null,
				report: "",
				stderr: error instanceof Error ? error.message : String(error),
				timedOut: false,
				stopped: false,
			});
			return;
		}

		proc.stdout?.on("data", (d) => {
			stdout += d.toString();
		});
		proc.stderr?.on("data", (d) => {
			stderr += d.toString();
		});
		proc.on("error", (err) => {
			stderr += err.message;
			finish(null);
		});
		proc.on("close", (code) => finish(code));
		if (opts.signal?.aborted) killTree();
		opts.signal?.addEventListener("abort", killTree, { once: true });
	});
}

/** Parse pi's --mode json output (JSONL of session events); return the text of
 *  the LAST assistant message. Tolerates non-JSON lines and partial output. */
export function extractFinalAssistantText(jsonl: string): string {
	let last = "";
	for (const line of jsonl.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed.startsWith("{")) continue;
		let event: { type?: string; message?: { role?: string; content?: unknown } };
		try {
			event = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (event.type !== "message_end") continue;
		const msg = event.message;
		if (!msg || msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
		const text = msg.content
			.map((b: unknown) => {
				if (typeof b === "object" && b !== null && "type" in b) {
					const block = b as { type: string; text?: string; thinking?: string };
					if (block.type === "text") return block.text ?? "";
					if (block.type === "thinking") return block.thinking ?? "";
				}
				return "";
			})
			.join("\n")
			.trim();
		if (text) last = text;
	}
	return last;
}

/** Write a system prompt file for a hunt instance (subagent-example mechanic). */
export async function writeHuntSystemPrompt(text: string): Promise<{ dir: string; filePath: string }> {
	const dir = await mkdtemp(join(tmpdir(), "pi-plan-hunt-"));
	const filePath = join(dir, "system-prompt.md");
	await writeFile(filePath, text, "utf8");
	return { dir, filePath };
}

export async function cleanupHuntSystemPrompt(dir: string): Promise<void> {
	await rm(dir, { recursive: true, force: true }).catch(() => {});
}
