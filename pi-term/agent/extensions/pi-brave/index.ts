import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = process.env.PI_BRAVE_PROFILE_DIR || join(EXT_DIR, "profile");
const SHOT_DIR = join(EXT_DIR, "shots");

const BRAVE_CANDIDATES = [
	"/usr/bin/brave-browser",
	"/usr/bin/brave-browser-stable",
	"/usr/bin/brave-browser-beta",
	"/opt/brave.com/brave/brave-browser",
];

function findBrave(): string {
	for (const p of BRAVE_CANDIDATES) if (existsSync(p)) return p;
	throw new Error("Brave not found. Install: https://brave.com/linux/");
}

// Real Brave UA (no "HeadlessChrome" marker), major version matched to the installed binary.
function braveUserAgent(binary: string): string {
	let major = "159";
	try {
		const out = execFileSync(binary, ["--version"], { encoding: "utf8" });
		// Prefer the Chrome major from "... Chrome/133.y" output; "Brave Browser 159.x" builds
		// carry no Chrome token, so fall back to their own major. Never grab an arbitrary
		// leading number ("Brave/1.85.x" would otherwise yield Chrome/1).
		const m = out.match(/Chrome\/(\d+)/) ?? out.match(/Brave Browser (\d+)/) ?? out.match(/(\d+)\./);
		if (m) major = m[1];
	} catch {}
	return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

let context: BrowserContext | null = null;
let page: Page | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const IDLE_CLOSE_MS = 5 * 60_000; // close browser after 5 min of no tool calls

async function shutdownBrowser() {
	if (idleTimer) clearTimeout(idleTimer);
	idleTimer = null;
	const ctx = context;
	context = null;
	page = null;
	await ctx?.close().catch(() => {});
}

function resetIdleTimer() {
	if (idleTimer) clearTimeout(idleTimer);
	idleTimer = setTimeout(() => {
		shutdownBrowser().catch(() => {});
	}, IDLE_CLOSE_MS);
}

// The --user-agent flag leaves Sec-Ch-Ua client hints empty/mismatched,
// which is a fingerprinting red flag. Set full UA metadata via CDP instead.
async function applyUaOverride(ctx: BrowserContext, pg: Page) {
	const ua = braveUserAgent(findBrave());
	const major = (ua.match(/Chrome\/(\d+)/) || [, "159"])[1];
	const cdp = await ctx.newCDPSession(pg);
	await cdp.send("Network.setUserAgentOverride", {
		userAgent: ua,
		userAgentMetadata: {
			brands: [
				{ brand: "Chromium", version: major },
				{ brand: "Not?A_Brand", version: "24" },
				{ brand: "Brave", version: major },
			],
			fullVersionList: [
				{ brand: "Chromium", version: `${major}.0.0.0` },
				{ brand: "Not?A_Brand", version: "24.0.0.0" },
				{ brand: "Brave", version: `${major}.0.0.0` },
			],
			platform: "Linux",
			platformVersion: "13.0.0",
			architecture: "x86",
			bitness: "64",
			model: "",
			mobile: false,
		},
	});
}

async function ensurePage(): Promise<Page> {
	if (page && !page.isClosed()) return page;
	if (!context) {
		context = await chromium.launchPersistentContext(PROFILE_DIR, {
			executablePath: findBrave(),
			headless: true,
			chromiumSandbox: true, // Playwright turns Brave's own sandbox off by default
			args: [
				`--user-agent=${braveUserAgent(findBrave())}`,
				"--disable-blink-features=AutomationControlled",
				"--no-first-run",
				"--no-default-browser-check",
				"--disable-session-crashed-bubble",
				"--window-size=1366,900",
			],
			// --disable-component-update is a Playwright default; without removing it
			// Brave never downloads its filter list catalog/resources.
			ignoreDefaultArgs: ["--enable-automation", "--disable-component-update"],
			viewport: { width: 1366, height: 900 },
		});
		// If the context dies (crash, browser quit, external close), clear our
		// references so the next tool call relaunches instead of using dead handles.
		context.on("close", () => {
			context = null;
			page = null;
		});
	}
	// Brave restores the previous session's tabs on launch; always start from a
	// fresh page and close whatever else came back with the session.
	page = await context.newPage();
	for (const pg of context.pages()) {
		if (pg !== page && !pg.isClosed()) await pg.close().catch(() => {});
	}
	page.setDefaultTimeout(30_000);
	resetIdleTimer();
	await applyUaOverride(context, page);
	return page;
}

async function fullText(p: Page): Promise<string> {
	return p.evaluate(() => {
		// innerText on the live page: reflects rendered layout (skips hidden
		// elements); scripts/styles/noscript never contribute text.
		return (document.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n").trim();
	});
}

function capText(text: string, maxChars: number): string {
	return text.length > maxChars ? text.slice(0, maxChars) + `\n\n[truncated, ${text.length} chars total]` : text;
}

async function extractText(p: Page, maxChars: number): Promise<string> {
	return capText(await fullText(p), maxChars);
}

// Bot walls that render as ordinary page content. Without a marker the caller
// retries the same host forever (old.reddit login redirect, reddit .json block
// page, Cloudflare challenges).
const WALL_PATTERNS: {
	test: (url: string, title: string, text: string) => boolean;
	label: string;
	// Body-text patterns can fire on long articles that merely discuss the
	// phrase (captcha guides, CF docs); those only count on short pages.
	bodyOnly?: boolean;
}[] = [
	{
		test: (_u, t, _x) => t.includes("Just a moment"),
		label: "cloudflare challenge",
	},
	{
		test: (_u, _t, x) => x.includes("You've been blocked by network security"),
		label: "site network-security block",
		bodyOnly: true,
	},
	{
		test: (u) => {
			try {
				const url = new URL(u);
				// Exact domain or subdomain — endsWith("reddit.com") would also
				// match "notreddit.com" lookalikes.
				const host = url.hostname;
				return (host === "reddit.com" || host.endsWith(".reddit.com")) && url.pathname.startsWith("/login/");
			} catch {
				return false;
			}
		},
		label: "reddit login wall (use www.reddit.com instead)",
	},
	{
		test: (_u, _t, x) => x.includes("Verify you are human") || x.includes("Checking your browser"),
		label: "cloudflare challenge",
		bodyOnly: true,
	},
];

export function detectWall(url: string, title: string, text: string): string | null {
	const shortPage = text.length <= 3_000; // challenge/block pages are short
	for (const w of WALL_PATTERNS) {
		if (w.bodyOnly && !shortPage) continue;
		try {
			if (w.test(url, title, text)) return w.label;
		} catch {}
	}
	return null;
}

// Silent redirects (Steam's appreviews API 302s to the homepage when params are
// rejected) land the caller on a totally different page with no indication.
function redirectMarker(requested: string, finalUrl: string): string | null {
	if (!requested || requested === finalUrl) return null;
	const norm = (u: string) => {
		try {
			const x = new URL(u);
			x.hash = "";
			if (x.pathname.length > 1 && x.pathname.endsWith("/")) x.pathname = x.pathname.slice(0, -1);
			// Server-side param reordering/encoding is the same page, not a redirect.
			const params = [...x.searchParams.entries()].sort((a, b) =>
				`${a[0]}\u0000${a[1]}`.localeCompare(`${b[0]}\u0000${b[1]}`),
			);
			x.search = params.length ? "?" + new URLSearchParams(params).toString() : "";
			return x.href;
		} catch {
			return u;
		}
	};
	if (norm(requested) === norm(finalUrl)) return null; // trailing slash / fragment / param order noise
	return `[redirected: ${requested} -> ${finalUrl}]`;
}

// Virtualized/lazy feeds (reddit's shreddit UI, twitter) keep only rendered rows
// in the DOM, so innerText misses the bulk of the feed. Scroll to the bottom in
// viewport steps so everything renders before extraction. scrollBy via evaluate,
// not mouse.wheel: the wheel dispatches at the cursor position, and a fixed
// panel at (0,0) can swallow every step. Bounded at 40 steps (~36k px).
async function autoScrollRender(p: Page) {
	const first = await p.evaluate(() => ({ h: document.body.scrollHeight, vh: window.innerHeight }));
	if (first.h <= first.vh * 1.5) return; // page fits the viewport
	for (let i = 0; i < 40; i++) {
		const s = await p.evaluate(() => {
			window.scrollBy(0, window.innerHeight);
			return { y: window.scrollY, max: document.documentElement.scrollHeight - window.innerHeight };
		});
		if (s.y >= s.max - 2) break; // reached the bottom
		await p.waitForTimeout(100);
	}
}

// Capture helpers: NNN-<slug>.md numbering in a target dir (pi-research
// sources/) and slug-from-title. Pure, exported for tests.
export function captureSlug(title: string): string {
	// Unicode-aware: CJK/accented titles keep real slugs instead of "page".
	const s = title
		.toLowerCase()
		.normalize("NFC")
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48)
		.replace(/-+$/g, "");
	return s || "page";
}

export function nextCaptureNum(existing: string[]): number {
	let max = 0;
	for (const n of existing) {
		// Bounded to 1-3 digits: a date-named file ("2026-12-27-x.md") dropped
		// into the dir shouldn't jump numbering into the thousands.
		const m = n.match(/^(\d{1,3})-/);
		if (m) max = Math.max(max, parseInt(m[1], 10));
	}
	return max + 1;
}

// goto -> settle -> render-scroll, shared by open/text so both get the same
// treatment. Returns nothing; callers extract/flag from the settled page.
async function navigate(p: Page, url: string) {
	await p.goto(url, { waitUntil: "domcontentloaded" });
	await settlePage(p);
	await autoScrollRender(p);
}

// Flags (redirect + wall) computed once extraction is done, then restore the
// top so later scroll/click calls start from a known position.
async function navFlags(p: Page, requested: string, title: string, full: string): Promise<{ flag: string; wall: string | null }> {
	const wall = detectWall(p.url(), title, full);
	const flags = [redirectMarker(requested, p.url()), wall && `[BLOCKED: ${wall}]`].filter(Boolean);
	await p.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
	return { flag: flags.length ? flags.join(" ") + "\n\n" : "", wall };
}

// Client-rendered pages paint after domcontentloaded; give them a short window
// so open/text don't return empty bodies. Empty pages just eat the timeout.
async function settlePage(p: Page) {
	await p
		.waitForFunction(() => (document.body?.innerText ?? "").trim().length > 0, { timeout: 5_000 })
		.catch(() => {});
}

type SearchHit = { title: string; url: string; snippet: string };

// Cooldown: after DDG fails/challenges, skip it for a while so we don't get IP-banned.
let ddgCooldownUntil = 0;
const DDG_COOLDOWN_MS = 5 * 60_000;

function ddgAvailable(): boolean {
	return Date.now() >= ddgCooldownUntil;
}

function markDdgFailed() {
	ddgCooldownUntil = Date.now() + DDG_COOLDOWN_MS;
}

async function braveSearch(p: Page, query: string): Promise<SearchHit[]> {
	await p.goto(`https://search.brave.com/search?q=${encodeURIComponent(query)}`, { waitUntil: "domcontentloaded" });
	await p.waitForTimeout(2000);
	return p.evaluate(() => {
		const hits: { title: string; url: string; snippet: string }[] = [];
		const seen = new Set<string>();
		for (const a of document.querySelectorAll("a[href]")) {
			const url = (a as HTMLAnchorElement).href;
			if (!url.startsWith("http")) continue;
			try {
				// Skip Brave Search's own pages (hostname match, not substring:
				// "notbrave.com" is a legitimate result).
				const host = new URL(url).hostname;
				if (host === "brave.com" || host.endsWith(".brave.com")) continue;
			} catch {
				continue;
			}
			const title = a.innerText.trim().replace(/\s+/g, " ");
			if (title.length < 15 || seen.has(url)) continue;
			seen.add(url);
			hits.push({ title: title.slice(0, 120), url, snippet: "" });
			if (hits.length >= 10) break;
		}
		return hits;
	});
}

async function ddgSearch(p: Page, query: string): Promise<SearchHit[]> {
	// POST form endpoint avoids the lite.duckduckgo.com bot challenge.
	async function parseHtml(): Promise<SearchHit[]> {
		return p.evaluate(() => {
			const hits: { title: string; url: string; snippet: string }[] = [];
			for (const row of document.querySelectorAll("div.result, div.web-result")) {
				if (row.classList.contains("result--ad")) continue; // skip ad slots
				const a = row.querySelector("a.result__a") as HTMLAnchorElement | null;
				if (!a) continue;
				if (a.href.includes("duckduckgo.com/y.js")) continue; // ad redirect link
				let url = a.href;
				try {
					const u = new URL(url);
					if (u.hostname.includes("duckduckgo.com") && u.searchParams.has("uddg")) {
						url = u.searchParams.get("uddg")!;
					}
				} catch {}
				hits.push({
					title: a.innerText.trim(),
					url,
					snippet: (row.querySelector(".result__snippet") as HTMLElement | null)?.innerText.trim() ?? "",
				});
				if (hits.length >= 10) break;
			}
			return hits;
		});
	}

	// Direct GET with the query param — one navigation, no form dance or wait timeout.
	await p.goto(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, { waitUntil: "domcontentloaded" });

	const bodyText = await p.evaluate(() => document.body.innerText);
	const challenged = bodyText.includes("bots use DuckDuckGo") || bodyText.includes("anonymized error code");
	if (challenged) {
		// Fallback: lite endpoint sometimes slips through when html is challenged.
		await p.goto(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`, { waitUntil: "domcontentloaded" });
		const liteHits = await p.evaluate(() => {
			const hits: { title: string; url: string; snippet: string }[] = [];
			for (const a of document.querySelectorAll("a.result-link")) {
				let url = (a as HTMLAnchorElement).href;
				try {
					const u = new URL(url);
					if (u.hostname.includes("duckduckgo.com") && u.searchParams.has("uddg")) url = u.searchParams.get("uddg")!;
				} catch {}
				const snippet = a.closest("tr")?.querySelector("td.result-snippet") as HTMLElement | null;
				hits.push({ title: a.innerText.trim(), url, snippet: snippet?.innerText.trim() ?? "" });
				if (hits.length >= 10) break;
			}
			return hits;
		});
		if (liteHits.length) return liteHits;
		markDdgFailed(); // both endpoints challenged/blocked
		return [];
	}
	// Zero results are a legitimate answer, not a failure: don't poison the cooldown.
	return await parseHtml();
}

async function searchWeb(p: Page, query: string): Promise<{ hits: SearchHit[]; engine: string }> {
	if (ddgAvailable()) {
		try {
			const hits = await ddgSearch(p, query);
			if (hits.length) return { hits, engine: "duckduckgo" };
		} catch {
			// DDG unreachable (DNS/network/timeout): stop hammering it and fall through to Brave.
			markDdgFailed();
		}
	}
	const hits = await braveSearch(p, query);
	return { hits, engine: hits.length ? "brave" : "none" };
}

export const __test = { braveUserAgent, extractText, detectWall, redirectMarker, ddgAvailable, markDdgFailed };

export default function (pi: ExtensionAPI) {
	const BrowserParams = Type.Object({
		action: Type.Union(
			[
				Type.Literal("open"),
				Type.Literal("search"),
				Type.Literal("text"),
				Type.Literal("html"),
				Type.Literal("click"),
				Type.Literal("type"),
				Type.Literal("scroll"),
				Type.Literal("back"),
				Type.Literal("screenshot"),
				Type.Literal("capture"),
				Type.Literal("close"),
			],
			{ description: "Browser action to perform" },
		),
		url: Type.Optional(Type.String({ description: "URL to open (actions: open, text, html, capture)" })),
		dir: Type.Optional(Type.String({ description: "Target dir for capture action (e.g. <workspace>/sources; ~ expanded)" })),
		name: Type.Optional(Type.String({ description: "Filename slug for capture (default: slug of page title)" })),
		query: Type.Optional(Type.String({ description: "DuckDuckGo search query (action: search)" })),
		selector: Type.Optional(Type.String({ description: "CSS selector (actions: click, type, text)" })),
		text: Type.Optional(Type.String({ description: "Text to type into selector (action: type)" })),
		maxChars: Type.Optional(Type.Number({ description: "Max chars of page text to return (default 20000)" })),
	});

	pi.registerTool({
		name: "browser",
		label: "Brave Browser",
		executionMode: "sequential",
		description:
			"Drive a real headless Brave browser (CDP) with Brave's native filter lists. Actions: open (url), search (query; DuckDuckGo with Brave Search fallback), text (page text, optional selector), html (raw page html), click (selector), type (selector+text), scroll, back, screenshot (saves png, returns path), capture (url+dir: save full page text to dir/NNN-<name>.md with a url/fetched/title header, return title + ~2k preview, close page for the next source), close. Page state persists between calls.",
		parameters: BrowserParams,
		async execute(_toolCallId, params, signal) {
			const maxChars = params.maxChars ?? 20000;
			resetIdleTimer();
			try {
				if (params.action === "close") {
					await shutdownBrowser();
					return { content: [{ type: "text", text: "Browser closed." }], details: {} };
				}
				// Param errors for capture surface before the browser launches:
				// no reason to spin up Brave just to say "url required".
				if (params.action === "capture" && !params.url) {
					return { content: [{ type: "text", text: "Browser error: url required" }], details: {}, isError: true };
				}
				if (params.action === "capture" && !params.dir) {
					return { content: [{ type: "text", text: "Browser error: dir required (target dir for the capture file)" }], details: {}, isError: true };
				}

				let p = await ensurePage();
				if (signal) signal.addEventListener("abort", () => p.close().catch(() => {}), { once: true });

				switch (params.action) {
					case "open": {
						if (!params.url) throw new Error("url required");
						const requested = params.url;
						await navigate(p, requested);
						const title = await p.title();
						const full = await fullText(p); // extracted at the bottom, where virtualized rows are mounted
						const { flag, wall } = await navFlags(p, requested, title, full); // restores scroll to top
						return {
							content: [
								{
									type: "text",
									text: `${flag}URL: ${p.url()}\nTitle: ${title}\n\n${capText(full, maxChars)}`,
								},
							],
							details: { url: p.url(), title, wall: wall ?? null },
						};
					}
					case "search": {
						if (!params.query) throw new Error("query required");
						const { hits, engine } = await searchWeb(p, params.query);
						const body = hits.length
							? hits
										.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}${h.snippet ? `\n   ${h.snippet}` : ""}`)
										.join("\n")
							: "No results.";
						return { content: [{ type: "text", text: `${engine} results for "${params.query}":\n\n${body}` }], details: { hits, engine } };
					}
					case "text": {
						if (params.url) await navigate(p, params.url);
						let text: string;
						if (params.selector) {
							// Keep playwright's auto-wait (late-hydrating SPAs need it), but
							// turn the timeout into a clean one-liner instead of a dump.
							try {
								text = (await p.locator(params.selector).first().innerText({ timeout: 10_000 })).slice(
									0,
									maxChars,
								);
							} catch {
								throw new Error(`No element matches selector "${params.selector}" on ${p.url()} (waited 10s)`);
							}
						} else {
							text = await extractText(p, maxChars); // already capped, marker included
						}
						if (params.url) {
							// Same wall/redirect flags as open, so blocked pages aren't
							// returned as bare content through this action either.
							const title = await p.title();
							const full = await fullText(p);
							const { flag } = await navFlags(p, params.url, title, full);
							text = flag + text;
						}
						return { content: [{ type: "text", text }], details: {} };
					}
					case "html": {
						if (params.url) await navigate(p, params.url); // same render-scroll as open: virtualized rows live in the DOM only while on screen
						const html = await p.content();
						return { content: [{ type: "text", text: html.slice(0, maxChars * 3) }], details: {} };
					}
					case "click": {
						if (!params.selector) throw new Error("selector required");
						const old = p;
						const urlBefore = p.url();
						const beforePages = new Set(p.context().pages());
						// CDP tells us the instant the renderer decides to open a window,
						// even if the navigation itself takes seconds (Playwright's popup
						// event only fires after the new page responds).
						const cdp = await p.context().newCDPSession(p);
						try {
							let opening = false;
							cdp.on("Page.windowOpen", () => {
								opening = true;
							});
							await cdp.send("Page.enable");
							const popupPromise = p.waitForEvent("popup", { timeout: 15_000 }).catch(() => null);
							await p.locator(params.selector).first().click();
							await p.waitForTimeout(300);
							// Only block on the popup when the renderer actually opened one;
							// a normal click returns immediately.
							const popup = opening ? await popupPromise : null;
							const newTab = popup ?? p.context().pages().find((pg) => !beforePages.has(pg) && !pg.isClosed());
							if (newTab) {
								// The click opened a new tab: switch to it, close the old one,
								// and apply the same UA override (CDP sessions are per-page).
								await newTab.waitForLoadState("domcontentloaded").catch(() => {});
								await applyUaOverride(newTab.context(), newTab);
								await old.close().catch(() => {});
								p = newTab;
								page = newTab;
							} else {
								await p.waitForLoadState("domcontentloaded").catch(() => {});
							}
						} finally {
							await cdp.detach().catch(() => {});
						}
						const text = await extractText(p, maxChars);
						// A click that navigates elsewhere deserves the same redirect flag as open.
						const flag = redirectMarker(urlBefore, p.url());
						return {
							content: [
								{
									type: "text",
									text: `Clicked ${params.selector}${flag ? `\n${flag}` : ""}\nURL: ${p.url()}\nTitle: ${await p.title()}\n\n${text}`,
								},
							],
							details: { url: p.url() },
						};
					}
					case "type": {
						if (!params.selector) throw new Error("selector required");
						if (params.text === undefined) throw new Error("text required");
						await p.locator(params.selector).first().fill(params.text);
						return { content: [{ type: "text", text: `Typed into ${params.selector}.` }], details: {} };
					}
					case "scroll": {
						// Explicit amount wins even when falsy ("0" must mean 0, not the default).
						const amount = params.text !== undefined ? Number(params.text) : 900;
						await p.mouse.wheel(0, Number.isFinite(amount) ? amount : 900);
						return { content: [{ type: "text", text: "Scrolled." }], details: {} };
					}
					case "back": {
						await p.goBack({ waitUntil: "domcontentloaded" }).catch(() => p.goto("about:blank"));
						return { content: [{ type: "text", text: `URL: ${p.url()}\nTitle: ${await p.title()}` }], details: {} };
					}
					case "capture": {
						if (!params.url) throw new Error("url required");
						if (!params.dir) throw new Error("dir required (target dir for the capture file)");
						const dir = params.dir.startsWith("~") ? join(homedir(), params.dir.slice(1)) : params.dir;
						const requested = params.url;
						await navigate(p, requested);
						const finalUrl = p.url();
						const title = await p.title();
						const full = await fullText(p); // extracted at the bottom, after render-scroll
						const { flag, wall } = await navFlags(p, requested, title, full);
						const { readdirSync, mkdirSync, writeFileSync } = await import("node:fs");
						mkdirSync(dir, { recursive: true });
						let existing: string[] = [];
						try {
							existing = readdirSync(dir);
						} catch {
							// fresh dir: numbering starts at 001
						}
						const n = nextCaptureNum(existing);
						const slug = captureSlug(params.name || title);
						const file = join(dir, `${String(n).padStart(3, "0")}-${slug}.md`);
						const header =
							`# ${title || "(untitled)"}\n\n` +
							`- url: ${finalUrl}\n` +
							`- fetched: ${new Date().toISOString()}\n` +
							(finalUrl !== requested ? `- requested: ${requested}\n` : "") +
							(flag ? `- flag: ${flag.trim()}\n` : "") +
							`\n---\n\n`;
						writeFileSync(file, header + full + "\n", "utf8");
						// Fresh page per source: state can't leak between captures
						// (pi-research protocol). The browser context persists.
						await p.close().catch(() => {});
						page = null;
						return {
							content: [
								{
									type: "text",
									// Flags first (same as open): a redirect or wall is
									// decision-relevant before the preview is read.
									text: `${flag}Captured ${full.length} chars -> ${file}\nTitle: ${title}\nURL: ${finalUrl}\n\n${capText(full, 2000)}`,
								},
							],
							details: { file, url: finalUrl, title, chars: full.length, wall: wall ?? null },
						};
					}
					case "screenshot": {
						const buf = await p.screenshot({ fullPage: false });
						const file = join(SHOT_DIR, `shot-${Date.now()}.png`);
						const { mkdirSync, writeFileSync, readdirSync, rmSync } = await import("node:fs");
						mkdirSync(SHOT_DIR, { recursive: true });
						writeFileSync(file, buf);
						// keep only the 10 most recent screenshots
						const oldShots = readdirSync(SHOT_DIR).filter((f) => f.startsWith("shot-") && f.endsWith(".png")).sort();
						for (const f of oldShots.slice(0, -10)) rmSync(join(SHOT_DIR, f), { force: true });
						return { content: [{ type: "text", text: `Screenshot saved to ${file} (use read tool to view it).` }], details: { file } };
					}
				}
			} catch (err) {
				return {
					content: [{ type: "text", text: `Browser error: ${err instanceof Error ? err.message : String(err)}` }],
					details: {},
					isError: true,
				};
			}
		},
	});

	pi.on("session_shutdown", async () => {
		await shutdownBrowser();
	});
}