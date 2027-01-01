// Grounding lint + static verification pass.
// Anti-hallucination rules made mechanical: every step must carry evidence,
// every file-like citation must exist, every evidence "file:line" must have
// that many lines. A step with no grounding is a hallucination candidate.
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import type { Plan } from "./schema.ts";
import { extractProbeCommands } from "./probe.ts";

/** Does this evidence/filesTouched string look like a filesystem path?
 *  Evidence may also be "doc section" or "probe output" prose — those are skipped. */
export function looksLikePath(s: string): boolean {
	const t = s.trim();
	if (t === "") return false;
	if (t.startsWith("~/") || t.startsWith("./") || t.startsWith("/") || t.startsWith("../")) return true;
	// relative path with an extension or directory shape, no spaces
	if (/^[\w.@-]+(\/[\w.@-]+)+$/.test(t)) return true;
	if (/^[\w-]+\.(ts|tsx|js|jsx|json|md|py|rs|go|toml|yaml|yml|sh|css|html)$/.test(t)) return true;
	return false;
}

export function resolvePath(p: string, base: string): string {
	if (p.startsWith("~/")) return resolve(homedir(), p.slice(2));
	return isAbsolute(p) ? p : resolve(base, p);
}

async function fileExists(p: string): Promise<boolean> {
	try {
		const st = await stat(p);
		return st.isFile();
	} catch {
		return false;
	}
}

/** Evidence strings that cite a line number: "path/to/file.ts:123". */
const LINE_CITE_RE = /^(.+?):(\d+)$/;

/** Lint one plan. Returns human-readable findings; empty = grounded. A file the
 *  plan will create is written `new:path`, and mustn't exist until its step is done. */
export async function lintGrounding(plan: Plan, base: string = plan.cwd): Promise<string[]> {
	const findings: string[] = [];
	for (const step of plan.steps) {
		const label = `step ${step.id}`;
		if (step.evidence.length === 0) {
			findings.push(`${label}: no evidence — hallucination candidate (Ground phase requires citations)`);
		}
		if (step.acceptanceCriteria.length === 0) findings.push(`${label}: no acceptance criteria`);
		if (extractProbeCommands({ steps: [step] }).length === 0)
			findings.push(`${label}: verifyMethod has no command in backticks, so nothing can check it`);
		for (const f of step.filesTouched) {
			if (!f.startsWith("new:") || step.status === "done") continue;
			if (await fileExists(resolvePath(f.slice(4).trim(), base)))
				findings.push(`${label}: ${f.slice(4).trim()} is marked new but already exists`);
		}
		const touched = step.filesTouched.filter((f) => !f.startsWith("new:"));
		const cites = new Set([...touched, ...step.evidence].map((c) => c.trim()));
		for (const c of cites) {
			const m = LINE_CITE_RE.exec(c);
			const pathPart = m ? m[1] : c;
			if (!looksLikePath(pathPart)) continue;
			const abs = resolvePath(pathPart, base);
			if (!(await fileExists(abs))) {
				findings.push(`${label}: cited path does not exist: ${pathPart}`);
				continue;
			}
			if (m) {
				const lineNo = Number(m[2]);
				const text = await readFile(abs, "utf8").catch(() => "");
				const parts = text.split("\n");
				// A trailing newline ends the last real line; it is not an extra line.
				const lineCount = parts.length > 1 && parts[parts.length - 1] === "" ? parts.length - 1 : parts.length;
				if (lineNo > lineCount) {
					findings.push(`${label}: ${pathPart} cites line ${lineNo} but file has ${lineCount} lines`);
				}
			}
		}
	}
	return findings;
}

/** CoVE-style verification questions, generated mechanically from the draft.
 *  Answered independently by the static/dynamic passes — never from the draft's claims. */
export function genVerificationQuestions(plan: Plan): string[] {
	const qs: string[] = [];
	qs.push(`Does the goal "${plan.goal}" match what the steps actually build?`);
	for (const s of plan.steps) {
		qs.push(`Step ${s.id}: does every cited file exist and contain what the step claims?`);
		qs.push(`Step ${s.id}: does "${s.verifyMethod}" actually prove acceptance is met?`);
		if (s.filesTouched.length > 0) {
			qs.push(`Step ${s.id}: do the files it touches conflict with any other step's files?`);
		}
	}
	qs.push("Are constraints respected by every step (nothing planned that violates them)?");
	return qs;
}
