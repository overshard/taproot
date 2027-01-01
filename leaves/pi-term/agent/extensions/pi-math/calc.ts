// The maths itself, with no pi in it. Nothing here limits time or memory, so
// pi goes through run.ts, which does this in a process it can stop.
//
// Every sum is done twice, with 400 and 500 digits. When the two disagree in the
// 34 digits that get shown, the answer can't be trusted and it's an error.
import { create, all } from "mathjs";
import { preprocess, wordsIn } from "./percent.ts";

export const MAX_EXPRESSION_LENGTH = 256;
export const MAX_BATCH_SIZE = 32;
export const MAX_RESULT_LENGTH = 2000;
const SHOWN_DIGITS = 34;
/** Whole numbers are shown in full up to this many digits. */
const FULL_INTEGER_DIGITS = 100;

export interface CalcResult {
	/** The expression as given, without spaces around it or a ; at the end. */
	expression: string;
	result: string;
	/** "number" | "complex" | "unit" | "matrix" | "boolean" | "string" | ... */
	resultType: string;
	/** Whether the result was rounded to be shown. */
	rounded: boolean;
}

export interface BatchEntry extends CalcResult {
	/** Set when this entry failed; the batch itself still succeeds. */
	error?: string;
}

// These change how later sums come out, run text as code, or give a new answer every time.
const BLOCKED = new Set([
	"config", "import", "createUnit", "splitUnit", "parser", "parse", "compile", "evaluate", "chain",
	"reviver", "replacer", "help", "simplify", "simplifyCore", "simplifyConstant", "derivative", "rationalize",
	"resolve", "symbolicEqual", "leafCount", "random", "randomInt", "pickRandom", "distribution",
]);

function engine(digits: number): any {
	const math: any = create(all!, {});
	// The defaults call numbers equal when they only differ after 12 digits.
	math.config({ number: "BigNumber", precision: digits, relTol: 1e-300, absTol: 1e-300 });

	// Whole numbers longer than the precision have lost their last digits. That's
	// fine to show rounded, but not to take a remainder or a small difference of.
	const tooBig = (x: any) => math.isBigNumber(x) && x.e >= digits && x.precision() >= digits - 5;
	const lost = () => new Error(`that has numbers over ${digits} digits long, so the answer would be wrong. Use python`);
	const { mod, add, subtract } = math;
	const careful =
		(fn: (...args: any[]) => any) =>
		(...args: any[]) => {
			const out = fn(...args);
			const big = args.find(tooBig);
			if (big && math.isBigNumber(out) && out.e < big.e - digits + 40) throw lost();
			return out;
		};
	math.import(
		{
			mod: (a: any, b: any) => {
				if (tooBig(a) || tooBig(b)) throw lost();
				return mod(a, b);
			},
			add: careful(add),
			subtract: careful(subtract),
		},
		{ override: true },
	);
	return math;
}
const math = engine(400);
const check = engine(500);

const SYNTAX_HINT =
	"Hint: rewrite using ^ for power, * for multiply, parentheses for grouping. " +
	"For time conversions use full unit names (second, minute, hour), never min/sec.";

// mathjs would run several statements and give back a list. A ; inside brackets
// is a matrix row and stays.
function rejectMultiStatement(expr: string): void {
	let depth = 0;
	let quote: string | null = null;
	let escaped = false;
	for (const ch of expr) {
		if (quote !== null) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === "(" || ch === "[" || ch === "{") depth++;
		else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
		else if (depth === 0 && (ch === ";" || ch === "\n" || ch === "\r")) {
			throw new Error(
				`calc takes a single expression, not multiple statements ` +
					`(${ch === ";" ? ";" : "newline"} found at top level). ` +
					`Combine into one expression using parentheses.`,
			);
		}
	}
}

const TYPE_MAP: Record<string, string> = {
	BigNumber: "number",
	Complex: "complex",
	Unit: "unit",
	DenseMatrix: "matrix",
	SparseMatrix: "matrix",
};

export function classify(result: unknown): string {
	const raw = math.typeOf(result) as string;
	return TYPE_MAP[raw] ?? raw.toLowerCase();
}

/** Below this it's what's left of a sum that should come to zero, like sin(pi). */
const isDust = (x: any) => math.isBigNumber(x) && !x.isZero() && x.e < -300;

function show(value: any, digits: number): string {
	if (typeof value === "string") return value;
	if (math.isBigNumber(value) && value.isInteger() && value.e < FULL_INTEGER_DIGITS) return value.toFixed();
	// Complex numbers and a few functions only have ordinary 15 digit precision.
	const ordinary = typeof value === "number" || math.isComplex(value);
	const text: string = math.format(value, { precision: ordinary ? Math.min(digits, 15) : digits, lowerExp: -7, upperExp: SHOWN_DIGITS });
	return math.isMatrix(value) ? text.replace(/,\s+/g, ",") : text;
}

export function evaluate(expression: string): CalcResult {
	let expr = expression.trim();
	// A ; at the end is still one statement.
	while (expr.endsWith(";")) expr = expr.slice(0, -1).trimEnd();
	if (!expr) throw new Error("calc: empty expression, so provide something to compute.");
	if (expr.length > MAX_EXPRESSION_LENGTH) {
		throw new Error(
			`calc: expression is ${expr.length} chars (max ${MAX_EXPRESSION_LENGTH}). ` +
				`Split it into smaller expressions, one per calc call, or pass them ` +
				`as a batch via the expressions parameter.`,
		);
	}
	rejectMultiStatement(expr);

	let a: any;
	let b: any;
	try {
		const blocked = wordsIn(expr).find((w) => BLOCKED.has(w));
		if (blocked) throw new Error(`${blocked} isn't available in calc`);
		const processed = preprocess(expr);
		a = math.evaluate(processed, {});
		b = check.evaluate(processed, {});
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(`calc: ${msg}\n${SYNTAX_HINT}`);
	}
	if (typeof a === "function") throw new Error("calc: that's a function and not a number, so write the sum out.");

	let rounded = false;
	const clean = (x: any): any => {
		if (math.isMatrix(x)) return math.map(x, (v: any) => clean(v));
		if (!isDust(x)) return x;
		rounded = true;
		return math.bignumber(0);
	};
	if (math.isMatrix(a) || (isDust(a) && isDust(b) && !a.eq(b.toString()))) {
		a = clean(a);
		b = clean(b);
	}

	const result = show(a, SHOWN_DIGITS);
	if (result !== show(b, SHOWN_DIGITS))
		throw new Error("calc: this needs more digits than calc has, so the answer would be wrong. Use python for it.");
	if (result.length > MAX_RESULT_LENGTH)
		throw new Error(`calc: the result is ${result.length} characters (max ${MAX_RESULT_LENGTH}). Ask for less of it.`);
	const ordinary = typeof a === "number" ? !Number.isInteger(a) : math.isComplex(a) && !(Number.isInteger(a.re) && Number.isInteger(a.im));
	return {
		expression: expr,
		result,
		resultType: classify(a),
		rounded: rounded || ordinary || result !== show(a, 300),
	};
}

/** One result, with a failure in it and not thrown. */
export function tryEvaluate(expression: string): BatchEntry {
	try {
		return evaluate(expression);
	} catch (err) {
		return failed(expression, err instanceof Error ? err.message : String(err));
	}
}

export function failed(expression: string, error: string): BatchEntry {
	return { expression: expression.trim(), result: "", resultType: "error", rounded: false, error };
}
