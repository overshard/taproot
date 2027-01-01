// What pi may do while a plan waits for approval. Everything is refused unless
// it's on a list here, so a new tool or an odd flag is blocked and not missed.
//
// This stops a model that forgot it was planning. It isn't a security wall, the
// locks on the pi user are.

/** Tools that only read, search or keep notes. */
const TOOLS = new Set([
	"read",
	"grep",
	"find",
	"ls",
	"plan",
	"calc",
	"peek",
	"memory_save",
	"memory_search",
	"memory_read",
]);

type Check = (args: string[]) => boolean;

const any: Check = () => true;
const none =
	(bad: RegExp): Check =>
	(args) =>
		!args.some((a) => bad.test(a));
const flagsOnly =
	(good: RegExp): Check =>
	(args) =>
		args.every((a) => !a.startsWith("-") || good.test(a));

const GIT = new Set(["status", "log", "diff", "show", "blame", "ls-files", "grep", "rev-parse"]);
const git: Check = (args) => {
	const rest = args[0] === "-C" ? args.slice(2) : args;
	const [sub, ...flags] = rest;
	if (sub === "branch") return flags.every((f) => /^(-a|-r|-v|-vv|--list|--show-current)$/.test(f));
	if (sub === "remote") return flags.every((f) => f === "-v");
	// Git takes shortened long flags, so --outp is --output. These write a file or run a program.
	return GIT.has(sub ?? "") && none(/^--(ou|ext|textc|op)|^-[a-zA-Z]*O/)(flags);
};

const fd = none(/^-[a-zA-Z]*[xX]|^--exec/);

/** Commands that can't write a file or start another program, given these flags. */
const COMMANDS: Record<string, Check> = {
	basename: any,
	cat: any,
	cd: any,
	cmp: any,
	comm: any,
	cut: any,
	date: any,
	df: any,
	diff: any,
	dirname: any,
	du: any,
	echo: any,
	false: any,
	file: flagsOnly(/^-[biLk]+$/),
	fd,
	fdfind: fd,
	find: none(/^-(exec|ok|delete|fprint|fls)/),
	git,
	grep: any,
	head: any,
	id: any,
	jq: any,
	ls: any,
	md5sum: any,
	nl: any,
	pwd: any,
	readlink: any,
	realpath: any,
	rg: none(/^--(pre|hostname-bin)/),
	// Only printing lines, since other sed scripts can write files and run commands.
	sed: (args) =>
		args[0] === "-n" &&
		/^(\d+|\$)(,(\d+|\$))?p$/.test(args[1] ?? "") &&
		args.slice(2).every((a) => !a.startsWith("-")),
	sha256sum: any,
	sort: flagsOnly(/^-([bdfghinrsuVz]+|[kt].*)$/),
	stat: any,
	tail: any,
	test: any,
	tr: any,
	true: any,
	type: any,
	uname: any,
	wc: any,
	which: any,
	whoami: any,
};
const VERSION_ONLY = new Set(["bun", "node", "python3", "tsc", "uv"]);

const QUIET = /^(?:&>[ \t]*\/dev\/null|[12]?>{1,2}[ \t]*\/dev\/null|[12]?>&[12])(?=[ \t\n;|&]|$)/;

/** Splits a command line into simple commands, each a list of words the way bash
 *  would see them. Throws at anything it doesn't know how to read. */
export function parseCommands(line: string): string[][] {
	const commands: string[][] = [];
	let words: string[] = [];
	let word: string | null = null;
	const endWord = () => {
		if (word !== null) words.push(word);
		word = null;
	};
	const endCommand = () => {
		endWord();
		if (words.length > 0) commands.push(words);
		words = [];
	};
	const variable = (at: number): string => {
		const name = /^\$(HOME|PWD)(?![A-Za-z0-9_])/.exec(line.slice(at));
		if (!name) throw new Error("no $ other than $HOME and $PWD");
		return name[0];
	};

	for (let i = 0; i < line.length; i++) {
		const ch = line[i]!;
		if (ch === "'") {
			const end = line.indexOf("'", i + 1);
			if (end < 0) throw new Error("a quote isn't closed");
			word = (word ?? "") + line.slice(i + 1, end);
			i = end;
		} else if (ch === '"') {
			word ??= "";
			for (i++; ; i++) {
				if (i >= line.length) throw new Error("a quote isn't closed");
				const c = line[i]!;
				if (c === '"') break;
				if (c === "`") throw new Error("no command substitution");
				if (c === "$") {
					const name = variable(i);
					word += name;
					i += name.length - 1;
				} else if (c === "\\" && /[$`"\\\n]/.test(line[i + 1] ?? "")) {
					i++;
					if (line[i] === "\n") throw new Error("no line continuations");
					word += line[i];
				} else word += c;
			}
		} else if (ch === "\\") {
			i++;
			if (i >= line.length || line[i] === "\n") throw new Error("no line continuations");
			word = (word ?? "") + line[i];
		} else if (ch === " " || ch === "\t") {
			endWord();
		} else if (ch === "\n" || ch === ";") {
			endCommand();
		} else {
			const quiet = word === null ? QUIET.exec(line.slice(i)) : null;
			if (quiet) {
				i += quiet[0].length - 1;
			} else if (ch === "|" || ch === "&") {
				if (line[i + 1] === ch) i++;
				else if (ch === "&") throw new Error("no background commands");
				if (line[i + 1] === "&") throw new Error("no |&");
				endCommand();
			} else if (ch === "$") {
				const name = variable(i);
				word = (word ?? "") + name;
				i += name.length - 1;
			} else if ("<>".includes(ch)) {
				throw new Error("no redirects other than to /dev/null");
			} else if ("`(){}".includes(ch)) {
				throw new Error("no substitution, subshells or unquoted braces");
			} else if (ch === "#" && word === null) {
				throw new Error("no comments");
			} else word = (word ?? "") + ch;
		}
	}
	endCommand();
	return commands;
}

/** Why a bash command can't run before approval, or null when it can. */
export function bashProblem(line: string): string | null {
	let commands: string[][];
	try {
		commands = parseCommands(line);
	} catch (error) {
		return (error as Error).message;
	}
	for (const [name = "", ...args] of commands) {
		if (VERSION_ONLY.has(name) && args.length === 1 && args[0] === "--version") continue;
		if (!Object.hasOwn(COMMANDS, name)) return `${name} isn't on the read-only list`;
		if (!COMMANDS[name]!(args)) return `${name} can't be used with those arguments`;
	}
	return null;
}

/** Why a tool call can't run before approval, or null when it can. */
export function toolProblem(tool: string, input: Record<string, unknown>): string | null {
	if (tool === "bash") return bashProblem(String(input.command ?? ""));
	if (tool === "browser") return input.action === "capture" ? "browser capture saves files" : null;
	return TOOLS.has(tool) ? null : `the ${tool} tool isn't on the read-only list`;
}
