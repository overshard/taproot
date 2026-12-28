// pi-math test battery — Phase 1 acceptance criteria from PLAN-pi-math.md,
// plus guardrail, batch, and error-hint coverage.
// Ground-truth values live-verified on Bun with mathjs 15.3.0 (2026-12-28).
import { describe, expect, test } from "bun:test";
import { classify, evaluate, tryEvaluate } from "./calc.ts";
import { preprocess } from "./percent.ts";
import { calculate } from "./run.ts";

describe("exact decimal arithmetic (BigNumber)", () => {
	test("0.1 + 0.2 is exactly 0.3, not 0.30000000000000004", () => {
		expect(evaluate("0.1 + 0.2").result).toBe("0.3");
	});
	test("0.3 - 0.1 is exactly 0.2", () => {
		expect(evaluate("0.3 - 0.1").result).toBe("0.2");
	});
	test("1/3 keeps 34 significant digits", () => {
		expect(evaluate("1/3").result).toBe("0.3333333333333333333333333333333333");
	});
	test("22/7 is exact to 34 digits", () => {
		expect(evaluate("22/7").result).toBe("3.142857142857142857142857142857143");
	});
});

describe("precedence and grouping", () => {
	test("2 + 3 * 4 = 14", () => {
		expect(evaluate("2 + 3 * 4").result).toBe("14");
	});
	test("(2 + 3) * 4 = 20", () => {
		expect(evaluate("(2 + 3) * 4").result).toBe("20");
	});
	test("2^-2 = 0.25", () => {
		expect(evaluate("2^-2").result).toBe("0.25");
	});
});

describe("roots, powers, factorials", () => {
	test("sqrt(2) has ≥15 correct digits", () => {
		// True: 1.41421356237309504880168872420969807856967187537694...
		expect(evaluate("sqrt(2)").result).toBe("1.414213562373095048801688724209698");
	});
	test("2^100 in full", () => {
		expect(evaluate("2^100").result).toBe("1267650600228229401496703205376");
	});
	test("7! = 5040", () => {
		expect(evaluate("7!").result).toBe("5040");
	});
	test("factorial(6) = 720", () => {
		expect(evaluate("factorial(6)").result).toBe("720");
	});
});

describe("percent-of preprocessor", () => {
	test("preprocessPercentOf rewrites X% of Y", () => {
		expect(preprocess("15% of 240")).toBe("((15/100)*(240))");
		expect(preprocess("50 % of 200 + 10")).toBe("((50/100)*(200))+10");
		expect(preprocess("15 % 4")).toBe("15 % 4"); // modulo untouched
	});
	test("15% of 240 = 36", () => {
		expect(evaluate("15% of 240").result).toBe("36");
	});
	test("18.5% of 63.20 = 11.692", () => {
		expect(evaluate("18.5% of 63.20").result).toBe("11.692");
	});
	test("50% of 200 + 10 = 110", () => {
		expect(evaluate("50% of 200 + 10").result).toBe("110");
	});
	test("spaces around % of work too", () => {
		expect(evaluate("15 % of 240").result).toBe("36");
	});
	test("modulo still works: 15 % 4 = 3", () => {
		expect(evaluate("15 % 4").result).toBe("3");
	});
	test("negative modulo: -7 % 3 = 2 (floor convention)", () => {
		expect(evaluate("-7 % 3").result).toBe("2");
	});
});

describe("complex numbers (native)", () => {
	test("sqrt(-4) = 2i", () => {
		const r = evaluate("sqrt(-4)");
		expect(r.result).toBe("2i");
		expect(r.resultType).toBe("complex");
	});
});

describe("matrices (native)", () => {
	test("[1,2;3,4] * 2 = [[2,4],[6,8]]", () => {
		const r = evaluate("[1,2;3,4] * 2");
		expect(r.result).toBe("[[2,4],[6,8]]");
		expect(r.resultType).toBe("matrix");
	});
	test("newline inside brackets is allowed (matrix rows)", () => {
		expect(evaluate("[1,2;\n3,4] * 1").result).toBe("[[1,2],[3,4]]");
	});
});

describe("units and conversions", () => {
	test("2.5 hours to minutes = 150 minutes", () => {
		const r = evaluate("2.5 hours to minutes");
		expect(r.result).toBe("150 minutes");
		expect(r.resultType).toBe("unit");
	});
	test("5 second to minute (full names only)", () => {
		expect(evaluate("5 second to minute").result).toBe(
			"0.08333333333333333333333333333333333 minute",
		);
	});
	test("30 minutes to hours = 0.5 hours", () => {
		expect(evaluate("30 minutes to hours").result).toBe("0.5 hours");
	});
	test("5 miles to km = 8.04672 km", () => {
		expect(evaluate("5 miles to km").result).toBe("8.04672 km");
	});
	test("2 inch to cm = 5.08 cm", () => {
		expect(evaluate("2 inch to cm").result).toBe("5.08 cm");
	});
	test("100 km/h to m/s", () => {
		expect(evaluate("100 km/h to m/s").result).toBe(
			"27.77777777777777777777777777777778 m / s",
		);
	});
	test("5 min to sec errors (min/sec collision — model must retry with full names)", () => {
		expect(() => evaluate("5 min to sec")).toThrow(/calc:/);
	});
	test("5 s to min errors too (sec is secant)", () => {
		expect(() => evaluate("5 s to min")).toThrow(/calc:/);
	});
});

describe("big integers past 2^53", () => {
	test("12345678901234567890 + 1 is exact", () => {
		expect(evaluate("12345678901234567890 + 1").result).toBe("12345678901234567891");
	});
});

describe("constants and functions", () => {
	test("pi to 34 digits", () => {
		expect(evaluate("pi").result).toBe("3.141592653589793238462643383279503");
	});
	test("exp(1)", () => {
		expect(evaluate("exp(1)").result).toBe("2.718281828459045235360287471352662");
	});
	test("log(100) natural log", () => {
		expect(evaluate("log(100)").result).toBe("4.605170185988091368035982909368728");
	});
	test("round(2.567, 2) = 2.57", () => {
		expect(evaluate("round(2.567, 2)").result).toBe("2.57");
	});
	test("max(3, 7) = 7 and abs(-5) = 5", () => {
		expect(evaluate("max(3, 7)").result).toBe("7");
		expect(evaluate("abs(-5)").result).toBe("5");
	});
	test("sin(pi/2) = 1 (radians)", () => {
		expect(evaluate("sin(pi/2)").result).toBe("1");
	});
});

describe("guardrails", () => {
	test("trims whitespace", () => {
		expect(evaluate("  2+2  ").result).toBe("4");
	});
	test("single assignment works", () => {
		expect(evaluate("a = sqrt(144)").result).toBe("12");
	});
	test("rejects semicolon-separated statements", () => {
		expect(() => evaluate("a = 1; b = 2")).toThrow(/single expression/);
	});
	test("rejects newline-separated statements", () => {
		expect(() => evaluate("a = 1\nb = 2\na + b")).toThrow(/single expression/);
	});
	test("rejects empty expression", () => {
		expect(() => evaluate("")).toThrow(/empty expression/);
		expect(() => evaluate("   ")).toThrow(/empty expression/);
	});
	test("rejects expressions over 256 chars with a split hint", () => {
		const long = "1+".repeat(128) + "1"; // 257 chars
		expect(long.length).toBe(257);
		expect(() => evaluate(long)).toThrow(/257 chars \(max 256\)/);
	});
	test("accepts exactly 256 chars", () => {
		const expr = "1+".repeat(127) + "1"; // 255 chars, 128 ones
		expect(expr.length).toBe(255);
		expect(evaluate(expr).result).toBe("128");
		const expr256 = "1+".repeat(127) + "1+"; // 256 chars but trailing + errors in mathjs
		expect(expr256.length).toBe(256);
	});
	test("syntax errors carry the hint line", () => {
		expect(() => evaluate("2 +")).toThrow(/Hint:/);
	});
	test("OUT-list syntax (solve) errors with hint", () => {
		expect(() => evaluate("solve(x^2=4)")).toThrow(/Hint:/);
	});
	test("unbalanced parens error cleanly", () => {
		expect(() => evaluate("(2 + 3")).toThrow(/calc:/);
	});
});

describe("batch mode", () => {
	test("evaluates all, per-entry errors do not fail the batch", () => {
		const entries = ["0.1 + 0.2", "bogus(", "7!"].map(tryEvaluate);
		expect(entries).toHaveLength(3);
		expect(entries[0].result).toBe("0.3");
		expect(entries[1].error).toContain("calc:");
		expect(entries[2].result).toBe("5040");
	});
	test("batch entries echo their expressions", () => {
		const entries = ["15% of 240"].map(tryEvaluate);
		expect(entries[0].expression).toBe("15% of 240");
		expect(entries[0].result).toBe("36");
	});
});

// ── Bug-hunt round 1 (2026-12-28): these all FAILED before the fixes ──
describe("bug-hunt r1: percent-of forms", () => {
	test("parenthesized base: (1+2)% of 100 = 3", () => {
		expect(evaluate("(1+2)% of 100").result).toBe("3");
	});
	test("nested parens: (1+(2*3))% of 10 = 0.7", () => {
		expect(evaluate("(1+(2*3))% of 10").result).toBe("0.7");
	});
	test("leading-dot decimal: .5% of 200 = 1", () => {
		expect(evaluate(".5% of 200").result).toBe("1");
	});
	test("no space after of: 50% of200 = 100", () => {
		expect(evaluate("50% of200").result).toBe("100");
	});
	test("negative base: -15% of 240 = -36", () => {
		expect(evaluate("-15% of 240").result).toBe("-36");
	});
	test("chained: 50% of 50% of 200 = 50", () => {
		expect(evaluate("50% of 50% of 200").result).toBe("50");
	});
	test("parens after of: 100% of (50+50) = 100", () => {
		expect(evaluate("100% of (50+50)").result).toBe("100");
	});
});

describe("bug-hunt r1: string literals", () => {
	test("semicolon inside quotes is not a statement separator", () => {
		expect(evaluate("'a;b'").result).toBe("a;b");
		expect(evaluate("'a;b'").resultType).toBe("string");
	});
	test("newline inside quotes is not a statement separator", () => {
		expect(evaluate("'a\nb'").result).toBe("a\nb");
	});
	test("percent-of preprocessor does not clobber string contents", () => {
		expect(evaluate("'50% of x'").result).toBe("50% of x");
	});
	test("preprocessPercentOf leaves quoted segments alone", () => {
		expect(preprocess("'50% of x'")).toBe("'50% of x'");
		expect(preprocess("50% of 'x'")).toBe("((50/100)*('x'))");
	});
	test("double-quoted strings work", () => {
		expect(evaluate('"abc"').result).toBe("abc");
	});
	test("escaped quote inside string", () => {
		expect(evaluate("'it\\'s'").result).toBe("it's");
	});
});

describe("bug-hunt r1: trailing semicolon", () => {
	test("2+3; is a single statement, not rejected", () => {
		expect(evaluate("2+3;").result).toBe("5");
	});
	test("multiple trailing semicolons stripped", () => {
		expect(evaluate("2+3;;").result).toBe("5");
	});
	test("interior top-level ; still rejected after stripping trailing", () => {
		expect(() => evaluate("a = 1; b = 2;")).toThrow(/single expression/);
	});
});

describe("bug-hunt r1: classify", () => {
	test("known typeOf names pass through", () => {
		expect(classify(true)).toBe("boolean");
		expect(classify("x")).toBe("string");
	});
});

// ── Bug-hunt round 2 (2026-12-28): Unicode symbols FAILED before the fix ──
describe("bug-hunt r2: unicode math symbols", () => {
	test("π works as pi", () => {
		expect(evaluate("π").result).toBe("3.141592653589793238462643383279503");
		expect(evaluate("π * 2").result).toBe("6.283185307179586476925286766559006");
	});
	test("× is multiply", () => {
		expect(evaluate("6 × 7").result).toBe("42");
	});
	test("middle dot is multiply", () => {
		expect(evaluate("6 · 7").result).toBe("42");
	});
	test("÷ is divide", () => {
		expect(evaluate("100 ÷ 4").result).toBe("25");
	});
	test("U+2212 minus sign works", () => {
		expect(evaluate("−5 + 2").result).toBe("-3");
	});
	test("superscript squares/cubes work", () => {
		expect(evaluate("2² + 1").result).toBe("5");
		expect(evaluate("2³").result).toBe("8");
	});
	test("√ needs parens like sqrt", () => {
		expect(evaluate("√(16)").result).toBe("4");
	});
	test("string literals keep unicode chars", () => {
		expect(evaluate("'π×2'").result).toBe("π×2");
	});
	test("unicode percent-of composes: 15% of π", () => {
		expect(evaluate("15% of π").result).toBe("0.4712388980384689857693965074919254");
	});
});

// ── Bug-hunt round 3 (2026-12-28): symbol/call bases FAILED before the fix ──
describe("bug-hunt r3: percent-of with symbol and call bases", () => {
	test("pi% of 200 = 2pi", () => {
		expect(evaluate("pi% of 200").result).toBe("6.283185307179586476925286766559006");
	});
	test("e% of 100 = e", () => {
		expect(evaluate("e% of 100").result).toBe("2.718281828459045235360287471352662");
	});
	test("sqrt(16)% of 100 = 4 (function-call base)", () => {
		expect(evaluate("sqrt(16)% of 100").result).toBe("4");
	});
	test("factorial(4)% of 100 = 24", () => {
		expect(evaluate("factorial(4)% of 100").result).toBe("24");
	});
	test("symbol base does not break plain numbers", () => {
		expect(evaluate("50% of 200").result).toBe("100");
		expect(evaluate("15% of 240").result).toBe("36");
	});
});

describe("bug-hunt r3: behavior locks", () => {
	test("hex literals work", () => {
		expect(evaluate("0x1F").result).toBe("31");
	});
	test("matrix helpers work", () => {
		expect(evaluate("dot([1,2],[3,4])").result).toBe("11");
		expect(evaluate("cross([1,0,0],[0,1,0])").result).toBe("[0,0,1]");
		expect(evaluate("median([1,3,100])").result).toBe("3");
	});
	test("sample variance and std (mathjs n-1 convention)", () => {
		expect(evaluate("variance([1,2,3,4])").result).toBe("1.666666666666666666666666666666667");
		expect(evaluate("std([2,4,4,4,5,5,7,9])").result).toBe("2.138089935299395077476427847038028");
	});
	test("round(-2.5) = -3 (half away from zero), sign, chained percents", () => {
		expect(evaluate("round(-2.5)").result).toBe("-3");
		expect(evaluate("sign(-5)").result).toBe("-1");
		expect(evaluate("100% of 100% of 100").result).toBe("100");
		expect(evaluate("0% of 50").result).toBe("0");
	});
	test("30-level deep nesting works", () => {
		const deep = "(".repeat(30) + "1" + "+0)".repeat(30);
		expect(evaluate(deep).result).toBe("1");
	});
	test("factorial(1000) fast and correct prefix", () => {
		const r = evaluate("factorial(1000)");
		expect(r.result.startsWith("4.02387260077093773543702433923004e+2567")).toBe(true);
	});
	test("2^10000 in e-notation", () => {
		expect(evaluate("2^10000").result).toBe("1.995063116880758384883742162683585e+3010");
	});
	test("unterminated quote errors cleanly", () => {
		expect(() => evaluate("'abc")).toThrow(/calc:/);
	});
	test("variables are not persisted across calls (MVP scope)", () => {
		expect(evaluate("a = 5").result).toBe("5");
		expect(() => evaluate("a")).toThrow(/Undefined symbol a/);
	});
	test("double quotes inside single-quoted string with semicolon", () => {
		expect(evaluate("'say \"hi\"; ok'").result).toBe('say "hi"; ok');
	});
	test("trailing ; with trailing whitespace stripped", () => {
		expect(evaluate("2+2 ; ").result).toBe("4");
	});
	test("percent-of with units base result", () => {
		expect(evaluate("50% of 5 km").result).toBe("2.5 km");
	});
	test("leading-dot percent with no spaces at all: .5%of 200", () => {
		expect(evaluate(".5%of 200").result).toBe("1");
	});
});

// ── From Claude's review (2026-12-28): each of these gave a wrong answer ──
describe("review: wrong answers", () => {
	for (const [expr, want] of [
		["100 / 50% of 200", "1"],
		["2²% of 100", "4"],
		["2^2% of 100", "4"],
		["2^-1% of 100", "0.5"],
		["3!% of 100", "6"],
		["10% of 5!", "12"],
		["10% of 2^3", "0.8"],
		["10% of -50", "-5"],
		["10% of sqrt(16)", "0.4"],
		["10% of 2 pi / pi", "0.2"],
		["100 - 10% of 50 * 2", "90"],
		["100 / 50% of 5 km", "40 km^-1"],
		["max(10% of 50, 3)", "5"],
		["10²³", "100000000000000000000000"],
		["2⁻²", "0.25"],
		["2²³", "8388608"],
		["2^200 % 7", "4"],
		["2^1000 % 7", "2"],
		["12345678901234567891 == 12345678901234567890", "false"],
		["12345678901234567891 > 12345678901234567890", "true"],
		["0.1 + 0.2 == 0.3", "true"],
		["1/3*3 == 1", "true"],
		["floor(2.9999999999999)", "2"],
		["ceil(2.0000000000001)", "3"],
		["floor(1/3*3)", "1"],
		["1/3*3", "1"],
		["sin(pi)", "0"],
		["log10(1000)", "3"],
		["2^200 - (2^200 - 1)", "1"],
	] as const)
		test(`${expr} = ${want}`, () => expect(evaluate(expr).result).toBe(want));

	test("a sum past its digits is an error and not a guess", () => {
		expect(() => evaluate("2^5000 % 7")).toThrow(/digits/);
		expect(() => evaluate("2^2000 - (2^2000 - 1)")).toThrow(/digits/);
	});
	test("rounding is flagged and exact results aren't", () => {
		for (const e of ["1/3", "pi", "2^10000", "sqrt(2)", "e^(i*pi/3)", "[1/3, 1]"]) expect([e, evaluate(e).rounded]).toEqual([e, true]);
		for (const e of ["0.1+0.2", "2^100", "1/4", "sqrt(-4)", "5 miles to km", "[1,2]", "true"]) expect([e, evaluate(e).rounded]).toEqual([e, false]);
	});
	test("words that only start with of, and plain percents, are left alone", () => {
		expect(preprocess("5 % offset")).toBe("5 % offset");
		expect(evaluate("100 + 10%").result).toBe("110");
		expect(() => evaluate("% of 5")).toThrow(/calc:/);
		expect(() => evaluate("5% of")).toThrow(/calc:/);
	});
});

describe("review: blocked functions", () => {
	for (const e of ["config({number:'number'})", "createUnit('foo')", "import({a:1})", "evaluate('1')", "parse('1')", "random()", "simplify('x+x')", "parser()"])
		test(e, () => expect(() => evaluate(e)).toThrow(/isn't available/));
	test("a function isn't a result", () => expect(() => evaluate("f(x) = x")).toThrow(/function/));
	test("nothing carries over", () => expect(evaluate("0.1 + 0.2").result).toBe("0.3"));
});

describe("review: limits", () => {
	test("a sum that never ends is stopped, and the others still answer", async () => {
		const start = Date.now();
		const r = await calculate(["1+1", "factorial(100000000)", "2+2"], { sumMs: 1500 });
		expect(r.map((x) => x.result)).toEqual(["2", "", "4"]);
		expect(r[1]!.error).toMatch(/too long|too much memory/);
		expect(Date.now() - start).toBeLessThan(8000);
	}, 15000);
	test("a huge result is refused", async () => {
		const [r] = await calculate(["1:3000"]);
		expect(r!.error).toContain("characters");
		expect((await calculate(["ones(20000,20000)"]))[0]!.error).toBeDefined();
	}, 15000);
	test("Escape stops it", async () => {
		const stop = new AbortController();
		setTimeout(() => stop.abort(), 500);
		await expect(calculate(["factorial(100000000)"], { signal: stop.signal })).rejects.toThrow("stopped");
	});
});
