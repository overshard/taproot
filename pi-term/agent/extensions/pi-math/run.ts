// Runs sums in their own process, so one that never ends or eats all the memory
// gets stopped and pi carries on.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { failed, type BatchEntry } from "./calc.ts";

// import.meta.dir is wrong when pi loads this, and the url isn't.
const WORKER = fileURLToPath(new URL("./worker.ts", import.meta.url));
const SUM_MS = 5_000;
const BATCH_MS = 20_000;
const MAX_MEMORY = 1024 ** 3;

async function memoryOf(pid: number): Promise<number> {
	const statm = await readFile(`/proc/${pid}/statm`, "utf8").catch(() => "0 0");
	return Number(statm.split(" ")[1]) * 4096;
}

/** Results in order, one for each expression. */
export async function calculate(
	expressions: string[],
	opts: { signal?: AbortSignal; sumMs?: number; batchMs?: number } = {},
): Promise<BatchEntry[]> {
	const sumMs = opts.sumMs ?? SUM_MS;
	const end = Date.now() + (opts.batchMs ?? BATCH_MS);
	const results: BatchEntry[] = [];

	// A sum that gets stopped takes its process with it, so the rest get a new one.
	while (results.length < expressions.length) {
		if (opts.signal?.aborted) throw new Error("calc: stopped");
		if (Date.now() >= end) {
			results.push(failed(expressions[results.length]!, "calc: the batch ran out of time before this one. Send it again."));
			continue;
		}
		const proc = Bun.spawn([process.execPath, WORKER], {
			stdin: new Blob([JSON.stringify(expressions.slice(results.length))]),
			stdout: "pipe",
			stderr: "pipe",
		});
		let why = "";
		let since = Date.now();
		const stop = (reason: string) => {
			why ||= reason;
			proc.kill("SIGKILL");
		};
		const onAbort = () => stop("stopped");
		opts.signal?.addEventListener("abort", onAbort, { once: true });
		const watch = setInterval(async () => {
			if (Date.now() - since > sumMs || Date.now() > end) stop("it took too long");
			else if ((await memoryOf(proc.pid)) > MAX_MEMORY) stop("it needed too much memory");
		}, 50);
		const stderr = new Response(proc.stderr).text();
		try {
			let buffer = "";
			const decoder = new TextDecoder();
			for await (const chunk of proc.stdout) {
				buffer += decoder.decode(chunk, { stream: true });
				const lines = buffer.split("\n");
				buffer = lines.pop()!;
				for (const line of lines) results.push(JSON.parse(line));
				if (lines.length > 0) since = Date.now();
			}
			await proc.exited;
		} finally {
			clearInterval(watch);
			opts.signal?.removeEventListener("abort", onAbort);
			proc.kill("SIGKILL");
		}
		if (opts.signal?.aborted) throw new Error("calc: stopped");
		if (results.length < expressions.length) {
			const reason = why ? `stopped, since ${why}` : `the calculator crashed: ${(await stderr).trim().slice(-300)}`;
			results.push(failed(expressions[results.length]!, `calc: ${reason}`));
		}
	}
	return results;
}
