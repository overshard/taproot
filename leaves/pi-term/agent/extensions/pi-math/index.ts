// pi-math: one `calc` tool on mathjs, so pi works numbers out and doesn't guess them.
// The result comes back next to the expression, with = when it's exact and ≈ when
// it was rounded.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Text } from "@earendil-works/pi-tui";

import { MAX_BATCH_SIZE, type BatchEntry } from "./calc.ts";
import { calculate } from "./run.ts";

const line = (r: BatchEntry) => `${r.expression} ${r.rounded ? "≈" : "="} ${r.result}`;

const CALC_PARAMS = Type.Object({
	expression: Type.Optional(
		Type.String({
			description:
				"One math expression, e.g. '0.1 + 0.2', '15% of 240', '5 miles to km', " +
				"'sqrt(-4)', '[1,2;3,4] * 2'. Max 256 chars. Use this OR expressions, not both.",
		}),
	),
	expressions: Type.Optional(
		Type.Array(Type.String(), {
			description: `Batch mode: up to ${MAX_BATCH_SIZE} expressions evaluated in one ` +
				`call, e.g. ["12*8", "144/12", "15% of 240"]. Use instead of expression ` +
				`for multi-step problems.`,
		}),
	),
});

const CALC_DESCRIPTION =
	"Evaluate math with up to 34 significant digits, and units. = means the result is exact and ≈ means it was rounded. " +
	"Supports: + - * / ^ % (modulo), percent-of ('15% of 240', worked out before * and /), parentheses, sqrt, " +
	"factorial (7!), min/max/round/abs, trig in radians, log(x) is the natural log and log10(x) or log(x, base) the others, exp, constants pi/e, " +
	"complex numbers ('sqrt(-4)' -> 2i), matrices ('[1,2;3,4] * 2'), unit arithmetic " +
	"and conversion ('5 miles to km', '2.5 hours to minutes'). " +
	"Time conversions need FULL unit names: '5 second to minute', never 'min'/'sec' " +
	"(they collide with the minute function and secant). " +
	"One expression per call via 'expression', or several via 'expressions' (batch). " +
	"NOT for equation solving, derivatives, integrals, statistics over datasets, random numbers, or " +
	"symbolic math — use bash with python for those. " +
	"The result is echoed with the expression; report it verbatim.";

const CALC_GUIDELINES = [
	"Use calc for any arithmetic, percentage, root, power, factorial, or unit conversion — never compute numbers mentally, even simple ones.",
	"Use calc's returned value verbatim in your answer; do not re-round, retype, or recompute it.",
	"If calc returns an error, fix the expression syntax and call calc again; do not guess the answer.",
];

export default function piMathExtension(pi: ExtensionAPI) {
	pi.registerTool({
		name: "calc",
		label: "Calc",
		description: CALC_DESCRIPTION,
		promptSnippet: "Work out math, percentages and unit conversions.",
		promptGuidelines: CALC_GUIDELINES,
		parameters: CALC_PARAMS,

		async execute(_toolCallId, params, signal) {
			const { expression, expressions } = params;
			const hasExpr = typeof expression === "string";
			const hasBatch = Array.isArray(expressions);
			if (hasExpr === hasBatch) {
				throw new Error(
					hasExpr
						? "calc: provide either expression or expressions, not both."
						: "calc: provide expression (one) or expressions (batch).",
				);
			}

			if (hasBatch) {
				if (expressions.length === 0) {
					throw new Error("calc: expressions must not be empty.");
				}
				if (expressions.length > MAX_BATCH_SIZE) {
					throw new Error(`calc: batch of ${expressions.length} expressions exceeds max ${MAX_BATCH_SIZE}.`);
				}
				const entries = await calculate(expressions, { signal });
				const lines = entries.map((e, i) =>
					e.error
						? `${i + 1}. ${e.expression} → ERROR: ${e.error}`
						: `${i + 1}. ${line(e)}`,
				);
				return {
					content: [{ type: "text", text: `calc (${entries.length} expressions):\n${lines.join("\n")}` }],
					details: { results: entries },
				};
			}

			const [r] = await calculate([expression as string], { signal });
			if (r!.error) throw new Error(r!.error);
			return {
				content: [{ type: "text", text: `calc: ${line(r!)}` }],
				details: { results: [r!] },
			};
		},

		renderCall(args, theme) {
			const expr = typeof args.expression === "string"
				? args.expression
				: Array.isArray(args.expressions)
					? `[${args.expressions.length} expressions]`
					: "";
			return new Text(theme.fg("toolTitle", theme.fg("accent", "calc")) + " " + expr, 0, 0);
		},

		renderResult(result, _options, theme) {
			const details = result.details as { results?: BatchEntry[] } | undefined;
			const results = details?.results;
			if (!results || results.length === 0) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "", 0, 0);
			}
			if (results.length === 1) {
				const r = results[0];
				if (r.error) return new Text(theme.fg("error", `calc: ${r.expression} → ${r.error}`), 0, 0);
				return new Text(
					theme.fg("success", `${r.rounded ? "≈" : "="} ${r.result}`) + theme.fg("dim", ` (${r.resultType})`),
					0,
					0,
				);
			}
			const lines = results.map((r, i) =>
				r.error
					? theme.fg("error", `${i + 1}. ${r.expression} → ${r.error.split("\n")[0]}`)
					: theme.fg("success", `${i + 1}. ${line(r)}`),
			);
			return new Text(lines.join("\n"), 0, 0);
		},
	});

	pi.registerCommand("calc-on", {
		description: "Activate the calc tool",
		handler: async (_args, ctx) => {
			const active = pi.getActiveTools();
			if (active.includes("calc")) {
				ctx.ui.notify("calc is already active", "info");
				return;
			}
			pi.setActiveTools([...active, "calc"]);
			ctx.ui.notify("calc tool activated", "info");
		},
	});

	pi.registerCommand("calc-off", {
		description: "Deactivate the calc tool",
		handler: async (_args, ctx) => {
			const active = pi.getActiveTools();
			if (!active.includes("calc")) {
				ctx.ui.notify("calc is not active", "info");
				return;
			}
			pi.setActiveTools(active.filter((t) => t !== "calc"));
			ctx.ui.notify("calc tool deactivated", "info");
		},
	});
}