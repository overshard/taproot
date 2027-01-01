import { describe, expect, test } from "bun:test";
import { bashProblem, parseCommands, toolProblem } from "./guard.ts";

const allowed = [
	"ls -la",
	"ls 2>/dev/null",
	"rg foo 2>&1 | head -20",
	"cd src && ls",
	"cat code/main.ts",
	"cat ~/code/x/package.json | jq .name",
	"grep -rn 'rm ' src",
	"rg '=>' src",
	"rg 'a|b;c' src",
	'rg "say \\"hi\\"" src',
	"test -f a.ts && echo yes || echo no",
	"sed -n '1,10p' a.ts",
	"sed -n 5p a.ts",
	"sort -rn a | wc -l",
	"sort -t , -k2 a",
	"find . -name '*.ts' -type f",
	"fd -e ts",
	"git status",
	"git -C ~/code/x log --oneline -5",
	"git diff HEAD~1 -- a.ts",
	"git branch -a",
	"git remote -v",
	"bun --version",
	'ls "$HOME/code"',
	"echo ok &>/dev/null",
	"",
];

const refused = [
	// writes
	"echo hi > a",
	"echo hi >> a",
	"echo hi 1<>a",
	"ls >/dev/null.txt",
	"ls >/dev/nullx",
	"touch a",
	"rm -rf a",
	"tee a",
	"uniq a b",
	"tree -o a",
	"sort -o a b",
	"sort -no a b",
	"sort --output=a b",
	"sort --outp a b",
	"sort --compress-program=./x b",
	"find . -delete",
	"find . -fprint a",
	"find . -fls a",
	"file -C -m a",
	"sed -i s/a/b/ f",
	"sed -n -i 1p f",
	"sed -n '1w out' f",
	"sed -n 1wout f",
	"sed -n 1p f -i",
	"git commit -m x",
	"git branch new",
	"git branch -D x",
	"git remote add a b",
	"git diff --output=a",
	"git diff --outp=a",
	"git -c core.pager=./x log",
	"curl -X POST https://x.com",
	"bun test",
	"npm install x",
	// other programs
	"python3 x.py",
	"./x.sh",
	"env python3 x.py",
	"A=1 python3 x.py",
	"find . -exec sh x ;",
	"fd . -x python3 x.py",
	"fd . -Hx python3 x.py",
	"fd . --exec-batch python3 x.py",
	"rg --pre ./x.sh foo",
	"git grep -O./x.sh foo",
	"git diff --ext-diff",
	"awk 'BEGIN{\"python3 x.py\"|getline}'",
	"ls && python3 x.py",
	"ls\npython3 x.py",
	"ls | xargs rm",
	"ls & rm a",
	"ls |& rm a",
	// ways to hide one of those
	"cat <(python3 x.py)",
	"echo $(python3 x.py)",
	"echo $(echo $(python3 x.py))",
	'echo "$(python3 x.py)"',
	"echo `python3 x.py`",
	"echo \"`python3 x.py`\"",
	"(rm a)",
	"echo # ' \nrm a # '",
	"find . -del\\\nete",
	'find . "-del\\\nete"',
	"find . -de'let'e",
	"find . -\\delete",
	"find . -{delete,print}",
	"printf -v X -- -delete; find . $X",
	"find . $'-delete'",
	"cat 'open",
	'cat "open',
	"constructor",
];

describe("bash before approval", () => {
	for (const c of allowed) test(`allows ${JSON.stringify(c)}`, () => expect(bashProblem(c)).toBeNull());
	for (const c of refused) test(`refuses ${JSON.stringify(c)}`, () => expect(bashProblem(c)).not.toBeNull());

	test("words come out the way bash reads them", () => {
		expect(parseCommands(`rg 'a b'"c d"\\ e | wc -l; ls ""`)).toEqual([["rg", "a bc d e"], ["wc", "-l"], ["ls", ""]]);
	});
});

describe("tools before approval", () => {
	test("reading and notes are fine, writing and unknown tools aren't", () => {
		for (const t of ["read", "grep", "plan", "memory_search", "peek"]) expect(toolProblem(t, {})).toBeNull();
		for (const t of ["edit", "write", "some_new_tool"]) expect(toolProblem(t, {})).not.toBeNull();
	});
	test("the browser can look but not save", () => {
		expect(toolProblem("browser", { action: "open" })).toBeNull();
		expect(toolProblem("browser", { action: "capture" })).not.toBeNull();
	});
});
