// Reads a JSON list of expressions and prints one JSON result per line.
import { tryEvaluate } from "./calc.ts";

for (const expression of JSON.parse(await Bun.stdin.text()) as string[]) {
	await Bun.write(Bun.stdout, JSON.stringify(tryEvaluate(expression)) + "\n");
}
