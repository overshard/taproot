import { describe, expect, test } from "bun:test";
import { extractProbeCommands, runProbe, runProbesSerially, runCommands } from "./probe.ts";

describe("probe runner", () => {
	test("passing probe: exit 0, output captured", async () => {
		const r = await runProbe("echo hello", { timeoutMs: 5000 });
		expect(r.exitCode).toBe(0);
		expect(r.timedOut).toBe(false);
		expect(r.stdoutTail).toContain("hello");
	});

	test("failing probe: nonzero exit + stderr", async () => {
		const r = await runProbe("echo oops >&2; exit 3", { timeoutMs: 5000 });
		expect(r.exitCode).toBe(3);
		expect(r.stderrTail).toContain("oops");
	});

	test("hung probe is killed at timeout (F4)", async () => {
		const start = Date.now();
		const r = await runProbe("sleep 30", { timeoutMs: 400 });
		expect(r.timedOut).toBe(true);
		expect(r.exitCode).toBeNull();
		expect(Date.now() - start).toBeLessThan(5000);
	}, 10000);

	test("probes run serially in order", async () => {
		const results = await runProbesSerially(["echo first", "echo second"], { timeoutMs: 5000 });
		expect(results.length).toBe(2);
		expect(results[0].stdoutTail).toContain("first");
		expect(results[1].stdoutTail).toContain("second");
	});
});

describe("dynamic pass", () => {
	test("extracts backticked commands from verifyMethod", () => {
		const probes = extractProbeCommands({
			steps: [
				{ id: 1, verifyMethod: "run `bun test` and `tsc --noEmit`" },
				{ id: 2, verifyMethod: "manual review only" },
			],
		});
		expect(probes).toEqual([
			{ stepId: 1, command: "bun test" },
			{ stepId: 1, command: "tsc --noEmit" },
		]);
	});

	test("failing and hung commands become findings", async () => {
		const res = await runCommands(["true", "exit 7", "sleep 30"], { timeoutMs: 400 });
		expect(res.results.map((r) => r.exitCode)).toEqual([0, 7, null]);
		expect(res.findings.length).toBe(2);
		expect(res.findings[0]).toContain("exit 7");
		expect(res.findings[1]).toContain("hung");
	}, 10000);

	test("aborting stops the command and the ones after it", async () => {
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 200);
		const start = Date.now();
		await expect(runCommands(["sleep 30", "true"], { signal: stop.signal })).rejects.toThrow("stopped");
		expect(Date.now() - start).toBeLessThan(3000);
	});

	test("orphaned background child doesn't stall the probe past the main process exit", async () => {
		// `sleep 30 &` exits bash immediately, but the orphan holds the stdout
		// pipe open: pre-fix the read blocked for the full 30s.
		const t0 = Date.now();
		const r = await runProbe("sleep 30 & echo done", { timeoutMs: 60_000 });
		const elapsed = Date.now() - t0;
		expect(elapsed).toBeLessThan(3000);
		expect(r.exitCode).toBe(0);
		expect(r.timedOut).toBe(false);
		expect(r.stdoutTail).toContain("done");
	}, 10000);
});