// pi-math core: exact arithmetic via mathjs BigNumber.
// Pure module (no pi imports) so it is unit-testable standalone,
// like pi-mnemos' store.ts/extract.ts split.
import { create, all } from "mathjs";

export const MAX_EXPRESSION_LENGTH = 256;
export const MAX_BATCH_SIZE = 32;

export interface CalcResult {
	/** The expression as given (trimmed), echoed back verbatim. */
	expression: string;
	/** Formatted result string (BigNumber formatting, no float artifacts). */
	result: string;
	/** "number" | "complex" | "unit" | "matrix" | "boolean" | "string" | ... */
	resultType: string;
}

export interface BatchEntry extends CalcResult {
	/** Set when this entry failed; the batch itself still succeeds. */
	error?: string;
}

// mathjs instance created once at module load. Note: plain
// `create({ number: "BigNumber" })` throws — must create(all) then .config().
const math = create(all);
math.config({ number: "BigNumber", precision: 34 });

const SYNTAX_HINT =
	"Hint: rewrite using ^ for power, * for multiply, parentheses for grouping. " +
	"For time conversions use full unit names (second, minute, hour), never min/sec.";

// mathjs has no `of` operator: `15% of 240` -> "Undefined symbol of".
// Rewrite `X% of Y` as `(X/100)*Y`. The base X may be:
// - a parenthesized group with one nesting level: `(1+2)`, `(1+(2*3))`
// - a function call or symbol: `sqrt(16)`, `factorial(4)`, `pi`, `e`
// - a decimal (`18.5`, `.5`) or integer (`15`)
// Modulo is untouched: `15 % 4` has no "of". Limitation: mixed bases like
// `2²% of 100` grab only the last token — wrap explicitly: `(2²)% of 100`.
const PERCENT_OF_RE = /(\((?:[^()]|\([^()]*\))*\)|[a-zA-Z_]\w*(?:\((?:[^()]|\([^()]*\))*\))?|\d+(?:\.\d+)?|\.\d+)\s*%\s*of\s*/g;

// Split an expression into alternating unquoted/quoted segments so string
// literals ('a;b', "50% of x") are neither statement separators nor
// percent-of rewrite targets. Tracks backslash escapes inside quotes.
interface Segment {
	text: string;
	quoted: boolean;
}

function splitSegments(expr: string): Segment[] {
	const segs: Segment[] = [];
	let buf = "";
	let quote: string | null = null;
	let escaped = false;
	for (const ch of expr) {
		if (quote !== null) {
			buf += ch;
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === quote) {
				quote = null;
				segs.push({ text: buf, quoted: true });
				buf = "";
			}
		} else if (ch === "'" || ch === '"') {
			if (buf) segs.push({ text: buf, quoted: false });
			buf = ch;
			quote = ch;
			escaped = false;
		} else {
			buf += ch;
		}
	}
	if (buf) segs.push({ text: buf, quoted: false });
	return segs;
}

export function preprocessPercentOf(expr: string): string {
	return splitSegments(expr)
		.map((seg) => (seg.quoted ? seg.text : seg.text.replace(PERCENT_OF_RE, "($1/100)*")))
		.join("");
}

// Unicode math symbols -> mathjs ASCII equivalents. Models and users type
// π, ×, ÷, −, √, ², ³, ·; mathjs only knows ASCII. Quote-aware: string
// literals keep their characters. Note `√9` -> `sqrt9` still needs parens
// (`√(9)`); the syntax hint covers that.
const UNICODE_MAP: [string, string][] = [
	["×", "*"], // multiplication sign
	["·", "*"], // middle dot
	["÷", "/"], // division sign
	["−", "-"], // minus sign (U+2212)
	["π", "pi"],
	["√", "sqrt"],
	["²", "^2"],
	["³", "^3"],
];

function normalizeUnicode(expr: string): string {
	return splitSegments(expr)
		.map((seg) => {
			if (seg.quoted) return seg.text;
			let out = seg.text;
			for (const [from, to] of UNICODE_MAP) out = out.split(from).join(to);
			return out;
		})
		.join("");
}

// mathjs evaluates multiple statements separated by `;` or newline
// (`a = 1; b = 2` -> [2], `a = 1\nb = 2\na + b` -> [1, 2, 3]). MVP keeps one
// expression: reject top-level separators. A `;` inside brackets is a matrix
// row separator (`[1,2;3,4] * 2`) and stays allowed; so are `;` and newlines
// inside string literals. A single trailing `;` (`2+3;`) is one statement in
// mathjs and is stripped by evaluate() before this check.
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

// math.typeOf on the created instance returns "BigNumber" | "Complex" |
// "Unit" | "DenseMatrix" | "boolean" | "string" | ... (math.type does not
// exist on created instances — verified live 2026-12-28).
const TYPE_MAP: Record<string, string> = {
	BigNumber: "number",
	// decimal.js constructor name fallback (used when typeOf is unavailable):
	Decimal: "number",
	Complex: "complex",
	Unit: "unit",
	DenseMatrix: "matrix",
	SparseMatrix: "matrix",
};

export function classify(result: unknown): string {
	let raw: string;
	try {
		raw = (math as { typeOf?: (x: unknown) => string }).typeOf?.(result) ?? "";
	} catch {
		raw = "";
	}
	if (!raw) raw = (result as { constructor?: { name?: string } })?.constructor?.name ?? typeof result;
	return TYPE_MAP[raw] ?? String(raw).toLowerCase();
}

export function evaluate(expression: string): CalcResult {
	let expr = expression.trim();
	// A trailing `;` is a single statement in mathjs (`2+3;` -> 5), not a
	// multi-statement marker; strip it (repeatedly) instead of rejecting.
	// Safe quote-wise: a `;` inside a string literal is followed by the
	// closing quote, so expr can only end in `;` if it is a real separator.
	while (expr.endsWith(";")) expr = expr.slice(0, -1).trimEnd();
	if (!expr) {
		throw new Error("calc: empty expression — provide something to compute.");
	}
	expr = normalizeUnicode(expr);
	if (expr.length > MAX_EXPRESSION_LENGTH) {
		throw new Error(
			`calc: expression is ${expr.length} chars (max ${MAX_EXPRESSION_LENGTH}). ` +
				`Split it into smaller expressions, one per calc call, or pass them ` +
				`as a batch via the expressions parameter.`,
		);
	}
	rejectMultiStatement(expr);
	const processed = preprocessPercentOf(expr);

	let raw: unknown;
	try {
		raw = math.evaluate(processed);
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new Error(`calc: ${msg}\n${SYNTAX_HINT}`);
	}

	const resultType = classify(raw);
	let text = String(raw);
	// Normalize matrix formatting "[[2, 4], [6, 8]]" -> "[[2,4],[6,8]]".
	// Only matrices get commas in their string form, so this is safe.
	if (resultType === "matrix") text = text.replace(/,\s+/g, ",");
	return { expression: expr, result: text, resultType };
}

// Batch mode (Phase 3): evaluate every expression, per-entry errors instead
// of failing the whole call, so the model can retry only the bad ones.
export function evaluateBatch(expressions: string[]): BatchEntry[] {
	return expressions.map((e) => {
		try {
			return evaluate(e);
		} catch (err) {
			return {
				expression: e.trim(),
				result: "",
				resultType: "error",
				error: err instanceof Error ? err.message : String(err),
			};
		}
	});
}