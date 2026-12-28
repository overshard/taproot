// Dynamic verification pass: runnable probes with per-probe timeout (F4).
// Probes run serially (16 threads shared with Windows); a hung probe is
// killed and logged as a substantive finding.
export interface ProbeResult {
	command: string;
	exitCode: number | null;
	timedOut: boolean;
	stdoutTail: string;
	stderrTail: string;
	durationMs: number;
}

export const DEFAULT_PROBE_TIMEOUT_MS = 60_000;
const TAIL_BYTES = 4000;

function tail(s: string): string {
	return s.length > TAIL_BYTES ? s.slice(-TAIL_BYTES) : s;
}

/** Run one shell probe serially with a hard timeout. Never throws. */
export async function runProbe(
	command: string,
	opts: { cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ProbeResult> {
	const timeoutMs = opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
	const start = Date.now();
	const proc = Bun.spawn(["bash", "-c", command], {
		cwd: opts.cwd,
		stdio: ["ignore", "pipe", "pipe"],
		detached: true, // own process group: background children can be reaped with it
	});

	// Kill the whole process group, not just bash: an orphaned background child
	// (`sleep 30 &`) keeps the stdout/stderr pipes open and would stall the read
	// forever even after the timer fires or the main process exits.
	const killTree = () => {
		try {
			process.kill(-proc.pid, "SIGKILL");
		} catch {
			// group already gone
		}
		try {
			proc.kill("SIGKILL");
		} catch {
			// process already gone
		}
	};

	let timedOut = false;
	const killTimer = setTimeout(() => {
		timedOut = true;
		killTree();
	}, timeoutMs);

	const abortHandler = () => {
		killTree();
	};
	if (opts.signal?.aborted) killTree();
	opts.signal?.addEventListener("abort", abortHandler, { once: true });

	const outP = new Response(proc.stdout).text().catch(() => "");
	const errP = new Response(proc.stderr).text().catch(() => "");
	// Bun leaves exitCode null until `exited` resolves; stdout EOF can precede it.
	await proc.exited;
	// Reap leftover orphans so the pipes close and the reads resolve promptly.
	killTree();
	const [stdout, stderr] = await Promise.all([outP, errP]);
	clearTimeout(killTimer);
	opts.signal?.removeEventListener("abort", abortHandler);

	const exitCode = proc.exitCode;
	return {
		command,
		exitCode: timedOut ? null : exitCode,
		timedOut,
		stdoutTail: tail(stdout),
		stderrTail: tail(stderr),
		durationMs: Date.now() - start,
	};
}

/** Run probes serially, in order. */
export async function runProbesSerially(
	commands: string[],
	opts: { cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ProbeResult[]> {
	const results: ProbeResult[] = [];
	for (const cmd of commands) {
		if (opts.signal?.aborted) throw new Error("stopped");
		results.push(await runProbe(cmd, opts));
	}
	return results;
}

/** Extract probe commands from a plan's verifyMethod fields:
 *  backticked spans are commands; anything else is prose. */
export function extractProbeCommands(plan: { steps: { id: number; verifyMethod: string }[] }): {
	stepId: number;
	command: string;
}[] {
	const out: { stepId: number; command: string }[] = [];
	for (const s of plan.steps) {
		for (const m of s.verifyMethod.matchAll(/`([^`]+)`/g)) {
			const cmd = m[1].trim();
			if (cmd) out.push({ stepId: s.id, command: cmd });
		}
	}
	return out;
}

export interface DynamicPassResult {
	results: ProbeResult[];
	findings: string[];
}

/** Runs commands in order. One that exits nonzero or hangs is a finding. */
export async function runCommands(
	commands: string[],
	opts: { cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<DynamicPassResult> {
	const results = await runProbesSerially(commands, opts);
	if (opts.signal?.aborted) throw new Error("stopped");
	const findings = results.flatMap((r) => {
		if (r.timedOut) return [`hung and was stopped: ${r.command}`];
		if (r.exitCode === 0) return [];
		return [`failed (exit ${r.exitCode}): ${r.command}\n${(r.stderrTail || r.stdoutTail).trim()}`.trim()];
	});
	return { results, findings };
}
