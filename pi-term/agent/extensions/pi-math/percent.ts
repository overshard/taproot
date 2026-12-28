// Turns what people type into what mathjs reads: "15% of 240", 10²³, × and π.
// Works on tokens, so an operand keeps its power, call or unit and the whole
// thing ends up in brackets.

const SYMBOLS: Record<string, string> = { "×": "*", "·": "*", "÷": "/", "−": "-", "π": "pi", "√": "sqrt" };
const SUPERSCRIPT = "⁰¹²³⁴⁵⁶⁷⁸⁹";

const TOKEN =
	/\s+|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'|0[xbo][0-9a-f]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[a-z_][a-z0-9_]*|[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+|\.[*/^]|./giuy;

interface Token {
	text: string;
	kind: "space" | "string" | "number" | "word" | "group" | "other";
}

function tokenize(expr: string): Token[] {
	const tokens: Token[] = [];
	TOKEN.lastIndex = 0;
	for (let m = TOKEN.exec(expr); m; m = TOKEN.exec(expr)) {
		const t = m[0];
		if (/^[⁺⁻⁰¹²³⁴⁵⁶⁷⁸⁹]/.test(t)) {
			const power = [...t].map((c) => (c === "⁻" ? "-" : c === "⁺" ? "" : SUPERSCRIPT.indexOf(c))).join("");
			tokens.push({ text: "^", kind: "other" }, { text: `(${power})`, kind: "group" });
		} else {
			const text = SYMBOLS[t] ?? t;
			const kind = /^\s/.test(t)
				? "space"
				: /^["']./s.test(t)
					? "string"
					: /^\.?\d/.test(text)
						? "number"
						: /^[a-z_]/i.test(text)
							? "word"
							: "other";
			tokens.push({ text, kind });
		}
	}
	return tokens;
}

const OPERATOR_WORDS = new Set(["to", "in", "mod", "and", "or", "xor", "not", "of"]);
const CLOSES: Record<string, string> = { ")": "(", "]": "[" };
const OPENS: Record<string, string> = { "(": ")", "[": "]" };

/** Percent-of over tokens without spaces. Right to left, so "50% of 50% of 200" nests. */
class Rewriter {
	t: Token[];
	constructor(tokens: Token[]) {
		this.t = tokens;
	}

	private is(i: number, ...texts: string[]): boolean {
		return this.t[i]?.kind === "other" && texts.includes(this.t[i]!.text);
	}
	private value(i: number): boolean {
		const t = this.t[i];
		return !!t && (t.kind === "number" || t.kind === "group" || (t.kind === "word" && !OPERATOR_WORDS.has(t.text)));
	}
	private match(i: number, step: 1 | -1): number {
		const pairs = step === 1 ? OPENS : CLOSES;
		const open = this.t[i]!.text;
		let depth = 0;
		for (let j = i; j >= 0 && j < this.t.length; j += step) {
			if (this.is(j, open)) depth++;
			else if (this.is(j, pairs[open]!) && --depth === 0) return j;
		}
		throw new Error("a bracket isn't closed");
	}

	/** Where the operand that ends at i starts. */
	private left(i: number): number {
		while (this.is(i, "!", "'")) i--;
		let start = i;
		if (this.is(i, ")", "]")) {
			start = this.match(i, -1);
			if (this.t[start - 1]?.kind === "word" && this.value(start - 1)) start--;
		} else if (!this.value(i)) throw new Error("there's no number before a % of");
		let before = start - 1;
		if (this.is(before, "-", "+") && this.is(before - 1, "^", ".^")) before--;
		return this.is(before, "^", ".^") ? this.left(before - 1) : start;
	}

	/** Where the operand that starts at i ends. */
	private right(i: number): number {
		while (this.is(i, "-", "+")) i++;
		let end = i;
		if (this.is(i, "(", "[")) end = this.match(i, 1);
		else if (!this.value(i)) {
			if (this.t[i]?.kind !== "string") throw new Error("there's nothing after a % of");
		} else if (this.t[i]!.kind === "word" && this.is(i + 1, "(")) end = this.match(i + 1, 1);
		while (this.is(end + 1, "!", "'")) end++;
		if (this.is(end + 1, "^", ".^")) end = this.right(end + 2);
		// A unit or a symbol straight after belongs to it, like 5 km or 2 pi.
		else if (this.t[end + 1]?.kind === "word" && this.value(end + 1)) end = this.right(end + 1);
		return end;
	}

	run(): Token[] {
		for (let i = this.t.length - 1; i > 0; i--) {
			if (!this.is(i - 1, "%") || this.t[i]?.kind !== "word" || this.t[i]!.text !== "of") continue;
			const from = this.left(i - 2);
			const to = this.right(i + 1);
			const text = (a: number, b: number) => join(this.t.slice(a, b));
			const group = `((${text(from, i - 1)}/100)*(${text(i + 1, to + 1)}))`;
			this.t.splice(from, to - from + 1, { text: group, kind: "group" });
			i = from + 1;
		}
		return this.t;
	}
}

/** Puts a space back where two tokens would otherwise become one. */
function join(tokens: Token[]): string {
	let out = "";
	for (const [i, t] of tokens.entries()) {
		const last = tokens[i - 1];
		const wordy = (x?: Token) => x?.kind === "word" || x?.kind === "number";
		// "2 (3)" and "2(3)" are the same, but "a (3)" isn't written as a call by us.
		out += (wordy(last) && wordy(t) ? " " : "") + t.text;
	}
	return out;
}

export function preprocess(expr: string): string {
	const tokens = tokenize(expr);
	// "50% of200", where the word runs into its number.
	const split = tokens.flatMap((t, i): Token[] => {
		const before = tokens.slice(0, i).findLast((x) => x.kind !== "space");
		const m = t.kind === "word" && before?.text === "%" ? /^of(\d+)$/.exec(t.text) : null;
		return m ? [{ text: "of", kind: "word" }, { text: m[1]!, kind: "number" }] : [t];
	});
	const words = split.filter((t) => t.kind !== "space");
	const hasPercentOf = words.some((t, i) => t.text === "of" && t.kind === "word" && words[i - 1]?.text === "%");
	if (!hasPercentOf) return split.map((t) => t.text).join("");
	return join(new Rewriter(words).run());
}

/** Every name in an expression, leaving out what's in quotes. */
export function wordsIn(expr: string): string[] {
	return tokenize(expr).flatMap((t) => (t.kind === "word" ? [t.text] : []));
}
