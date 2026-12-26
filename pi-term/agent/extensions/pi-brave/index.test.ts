// Regression tests for the 6 review bugs (+ UA-parse bonus). Run: bun test
// All tests drive the real tool against the real headless Brave.
import { test, expect, afterAll } from "bun:test";
import ext, { __test } from "./index.ts";
import * as pw from "playwright-core";
import { writeFileSync, chmodSync } from "node:fs";

// ---- CDP session instrumentation (B6) ----
let ctxRef: any = null;
let cdpDetached = 0;
const origLaunch = pw.chromium.launchPersistentContext.bind(pw.chromium);
(pw.chromium as any).launchPersistentContext = async (...args: any[]) => {
	const ctx = await origLaunch(...args);
	ctxRef = ctx;
	const origNew = ctx.newCDPSession.bind(ctx);
	ctx.newCDPSession = async (target: any) => {
		const s = await origNew(target);
		const origDetach = s.detach.bind(s);
		s.detach = async () => {
			cdpDetached++;
			return origDetach();
		};
		return s;
	};
	return ctx;
};

let tool: any = null;
ext({ registerTool: (t: any) => (tool = t), on() {} } as any);

async function call(params: any) {
	const r = await tool.execute("tc-" + Math.random().toString(36).slice(2), params, undefined);
	return { r, txt: (r.content?.[0]?.text ?? "") as string };
}

const dataUrl = (html: string) => "data:text/html," + encodeURIComponent(html);

test("B7: braveUserAgent parses Chrome major from both --version formats", async () => {
	writeFileSync("/tmp/fake-brave-chrome.sh", '#!/bin/sh\necho "Brave/1.85.108 Chrome/133.0.6943.142"\n');
	writeFileSync("/tmp/fake-brave-bb.sh", '#!/bin/sh\necho "Brave Browser 159.1.101.68"\n');
	chmodSync("/tmp/fake-brave-chrome.sh", 0o755);
	chmodSync("/tmp/fake-brave-bb.sh", 0o755);
	expect(__test.braveUserAgent("/tmp/fake-brave-chrome.sh")).toContain("Chrome/133");
	expect(__test.braveUserAgent("/tmp/fake-brave-bb.sh")).toContain("Chrome/159");
}, 30_000);

test("B2: zero-hit DDG query must not poison the cooldown", async () => {
	const zero = await call({ action: "search", query: "???" });
	expect(!!zero.r.isError).toBe(false);
	expect(zero.r.details.hits.length).toBe(0); // premise: DDG answered with 0 results
	expect(__test.ddgAvailable()).toBe(true); // empty results are not a failure -> no cooldown
	const healthy = await call({ action: "search", query: "python programming language" });
	expect(!!healthy.r.isError).toBe(false);
	expect(healthy.r.details.engine).toBe("duckduckgo");
}, 90_000);

test("B1: DDG unreachable -> Brave Search fallback, not a hard error", async () => {
	// Fail every duckduckgo.com request at the network layer on the current page.
	const page = ctxRef.pages()[ctxRef.pages().length - 1];
	const cdp = await ctxRef.newCDPSession(page);
	await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*://*.duckduckgo.com/*", requestStage: "Request" }] });
	cdp.on("Fetch.requestPaused", (e: any) => {
		cdp.send("Fetch.failRequest", { requestId: e.requestId, reason: "ConnectionRefused" }).catch(() => {});
	});
	const { r } = await call({ action: "search", query: "python programming language" });
	expect(!!r.isError).toBe(false);
	expect(["brave", "none"]).toContain(r.details.engine); // DDG failed, fallback ran
}, 90_000);

test("B3: text action keeps the truncation marker", async () => {
	const longUrl = dataUrl(`<body>${"word ".repeat(2000)}</body>`);
	const open = await call({ action: "open", url: longUrl, maxChars: 200 });
	expect(open.txt).toContain("[truncated");
	const text = await call({ action: "text", maxChars: 200 });
	expect(text.txt).toContain("[truncated"); // re-slicing to maxChars ate the marker
}, 60_000);

test("B4: open waits for client-rendered content", async () => {
	const spaUrl = dataUrl(
		"<title>spa</title><script>setTimeout(()=>{document.body.innerText='SPA CONTENT LOADED'},1500)</script>",
	);
	const { txt } = await call({ action: "open", url: spaUrl });
	expect(txt).toContain("SPA CONTENT LOADED");
}, 60_000);

test("B5: scroll honors explicit amount including 0", async () => {
	const scrollUrl = dataUrl(
		"<div id=t style='position:fixed;top:0;left:0;background:yellow;padding:4px'>tap</div><div style='height:6000px'></div><script>addEventListener('scroll',()=>{document.title='scrollY='+window.scrollY})</script>",
	);
	await call({ action: "open", url: scrollUrl });
	await call({ action: "scroll", text: "0" });
	const after0 = await call({ action: "click", selector: "#t" }); // click reports current title (scrollY)
	expect(after0.txt).not.toContain("scrollY=900"); // "0" must mean 0, not the default 900
	await call({ action: "scroll", text: "2000" });
	const after2000 = await call({ action: "click", selector: "#t" });
	expect(after2000.txt).toContain("scrollY=2000");
}, 60_000);

test("B6: failed click detaches its CDP session", async () => {
	const d0 = cdpDetached;
	const f1 = await call({ action: "click", selector: "#nope-1" });
	const f2 = await call({ action: "click", selector: "#nope-2" });
	expect(f1.r.isError).toBe(true);
	expect(f2.r.isError).toBe(true);
	expect(cdpDetached - d0).toBe(2); // one leaked session per failed click before the fix
}, 120_000);

afterAll(async () => {
	await call({ action: "close" });
});