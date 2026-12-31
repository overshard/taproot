// Regression tests for the 6 review bugs (+ UA-parse bonus). Run: bun test
// All tests drive the real tool against the real Brave, so its window opens tabs.
import { test, expect, afterAll } from "bun:test";
import ext, { __test, captureSlug, nextCaptureNum } from "./index.ts";
import * as pw from "playwright-core";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ---- CDP session instrumentation (B6) ----
let ctxRef: any = null;
let cdpDetached = 0;
const origConnect = pw.chromium.connectOverCDP.bind(pw.chromium);
(pw.chromium as any).connectOverCDP = async (...args: any[]) => {
	const br = await (origConnect as any)(...args);
	const ctx = br.contexts()[0];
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
	return br;
};

let tool: any = null;
ext({ registerTool: (t: any) => (tool = t), on() {} } as any);

async function call(params: any) {
	const r = await tool.execute("tc-" + Math.random().toString(36).slice(2), params, undefined);
	return { r, txt: (r.content?.[0]?.text ?? "") as string };
}

const dataUrl = (html: string) => "data:text/html," + encodeURIComponent(html);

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
// ---- Proposed fixes R1-R4 (session 2026-12-27: Steam appreviews silent 302,
// ---- reddit login-wall/block pages returned as content, selector-miss playwright
// ---- dump, virtualized reddit feed missing from innerText) ----

test("R1: open flags silent redirects", async () => {
	const server = Bun.serve({
		port: 0,
		fetch(req) {
			const u = new URL(req.url);
			if (u.pathname === "/start") return new Response(null, { status: 302, headers: { location: "/landed" } });
			return new Response("<title>landed</title>LANDED PAGE");
		},
	});
	const { txt } = await call({ action: "open", url: `http://127.0.0.1:${server.port}/start` });
	expect(txt).toContain("[redirected:");
	expect(txt).toContain("/landed");
	// no false positive on a plain page
	const plain = await call({ action: "open", url: dataUrl("<title>t</title>plain page") });
	expect(plain.txt).not.toContain("[redirected:");
	server.stop();
}, 60_000);

test("R2: block/challenge pages are marked, normal pages are not", async () => {
	const blocked = await call({
		action: "open",
		url: dataUrl("<title>Escape From Tarkov</title>You've been blocked by network security."),
	});
	expect(blocked.txt).toContain("[BLOCKED:");
	const cf = await call({
		action: "open",
		url: dataUrl("<title>Just a moment...</title>Verify you are human by completing the action below."),
	});
	expect(cf.txt).toContain("[BLOCKED:");
	const clean = await call({ action: "open", url: dataUrl("<title>ok</title>hello world") });
	expect(clean.txt).not.toContain("[BLOCKED:");
	// unit: old.reddit login wall (what we hit twice this session)
	expect(__test.detectWall("https://old.reddit.com/login/?reason=lor2&dest=x", "Welcome to Reddit", "")).toContain("login wall");
}, 60_000);

test("R3: selector miss returns a clean message, not a playwright timeout dump", async () => {
	await call({ action: "open", url: dataUrl("<title>t</title><div id=real>hi</div>") });
	const miss = await call({ action: "text", selector: "#nope" });
	expect(miss.r.isError).toBe(true);
	expect(miss.txt).toContain("No element matches selector");
	expect(miss.txt).not.toContain("Timeout 30000ms");
	const hit = await call({ action: "text", selector: "#real" });
	expect(hit.txt).toContain("hi");
}, 60_000);

test("R4: open scrolls so off-screen lazy/virtualized content renders", async () => {
	const lazy = dataUrl(
		`<body><div style="height:4000px">top</div><script>addEventListener('scroll',()=>{if(window.scrollY>3000&&!document.getElementById('deep')){const d=document.createElement('div');d.id='deep';d.textContent='BOTTOM RENDERED';document.body.appendChild(d);}});</script></body>`,
	);
	const { txt } = await call({ action: "open", url: lazy });
	expect(txt).toContain("BOTTOM RENDERED");
}, 60_000);

// ---- Issues found in review of the R1-R4 patch (2026-12-27) ----

test("R5: open restores scroll position to top on tall pages", async () => {
	const tall = dataUrl(
		`<body style="margin:0"><div id=probe style="position:fixed;top:0;left:0">p</div><div style="height:8000px">x</div><script>addEventListener('scroll',()=>{document.title='sy='+Math.round(window.scrollY)})</script></body>`,
	);
	await call({ action: "open", url: tall });
	const probe = await call({ action: "click", selector: "#probe" });
	expect(probe.txt).toContain("sy=0"); // auto-scroll must not leave the page at the bottom
}, 60_000);

test("R6: selector action waits for late-hydrating elements instead of failing at 3s", async () => {
	const page = dataUrl(
		`<body><p>shell content here</p><script>setTimeout(()=>{const d=document.createElement('div');d.id='late';d.textContent='LATE ELEMENT';document.body.appendChild(d);},5000)</script></body>`,
	);
	await call({ action: "open", url: page });
	const t0 = Date.now();
	const r = await call({ action: "text", selector: "#late" });
	expect(r.txt).toContain("LATE ELEMENT");
	expect(Date.now() - t0).toBeLessThan(12_000);
}, 60_000);

test("R7: fixed overlay at top-left does not swallow page scrolling", async () => {
	const overlay = dataUrl(
		`<body style="margin:0"><div style="position:fixed;top:0;left:0;width:300px;height:3000px;overflow:auto;background:#eee"><div style="height:20000px">sidebar</div></div><div style="height:8000px"><div id=deep style="margin-top:1500px">DEEP CONTENT</div></div><script>addEventListener('scroll',()=>{if(window.scrollY>1000&&!window.__r){window.__r=1;const d=document.createElement('div');d.id='rc';d.textContent='RENDERED ON SCROLL';document.body.appendChild(d);}});</script></body>`,
	);
	const { txt } = await call({ action: "open", url: overlay });
	expect(txt).toContain("RENDERED ON SCROLL"); // mouse.wheel at (0,0) was consumed by the panel
}, 60_000);

test("R8: redirectMarker ignores benign query-param reordering", async () => {
	expect(__test.redirectMarker("https://ex.com/s?q=tarkov&sort=new", "https://ex.com/s?sort=new&q=tarkov")).toBe(null);
	expect(__test.redirectMarker("https://ex.com/s?q=tarkov", "https://ex.com/s?q=arena")).toContain("[redirected:");
}, 30_000);

test("R9: wall detection skips long pages, still catches short challenges", async () => {
	const longArticle = dataUrl(
		"<title>CAPTCHA guide</title>" + "<p>a security paragraph about human verification flows</p>".repeat(400) + "<p>Verify you are human by completing the action below is Cloudflare's challenge.</p>",
	);
	const long = await call({ action: "open", url: longArticle });
	expect(long.txt).not.toContain("[BLOCKED:"); // article mentioning the phrase is not a challenge
	const cf = await call({ action: "open", url: dataUrl("<title>Just a moment...</title>Verifying") });
	expect(cf.txt).toContain("[BLOCKED:");
}, 60_000);

test("R10: text with url flags blocked pages like open does", async () => {
	const { txt } = await call({
		action: "text",
		url: dataUrl("<title>Reddit</title>You've been blocked by network security."),
	});
	expect(txt).toContain("[BLOCKED:");
}, 30_000);

test("R11: auto-scroll reaches content far down a very long page", async () => {
	const deep = dataUrl(
		`<body style="margin:0"><div style="height:30000px">spacer</div><script>addEventListener('scroll',()=>{if(window.scrollY>25000&&!window.__d){window.__d=1;const d=document.createElement('div');d.id='d';d.textContent='FAR BOTTOM CONTENT';document.body.appendChild(d);}});</script></body>`,
	);
	const { txt } = await call({ action: "open", url: deep });
	expect(txt).toContain("FAR BOTTOM CONTENT"); // old 6-step cap only covered ~5.4k px
}, 120_000);

test("R12: click flags a redirect caused by the click", async () => {
	const server = Bun.serve({
		port: 0,
		fetch(req) {
			const u = new URL(req.url);
			if (u.pathname === "/page")
				return new Response(`<title>page</title><a href="/go">link</a>`, {
					headers: { "content-type": "text/html" },
				});
			if (u.pathname === "/go") return new Response(null, { status: 302, headers: { location: "/landed" } });
			return new Response("<title>landed</title>landed via click", { headers: { "content-type": "text/html" } });
		},
	});
	await call({ action: "open", url: `http://127.0.0.1:${server.port}/page` });
	const { txt } = await call({ action: "click", selector: "a" });
	expect(txt).toContain("[redirected:");
	expect(txt).toContain("/landed");
	server.stop();
}, 60_000);

test("R13: reddit wall pattern matches subdomains only, not lookalikes", async () => {
	expect(__test.detectWall("https://old.reddit.com/login/?reason=lor2", "Welcome to Reddit", "")).toContain("login wall");
	expect(__test.detectWall("https://www.reddit.com/login/", "Login", "")).toContain("login wall");
	expect(__test.detectWall("https://notreddit.com/login/", "Login", "")).toBe(null);
	expect(__test.detectWall("https://reddit.com.evil.co/login/", "Login", "")).toBe(null);
}, 30_000);

// ---- One Brave for every session, that Isaac can open ----

test("handoff keeps the page open and says where Isaac finds it", async () => {
	await call({ action: "open", url: dataUrl("<title>login</title>please sign in") });
	const missing = await call({ action: "handoff" });
	expect(missing.r.isError).toBe(true);
	const { txt } = await call({ action: "handoff", text: "sign in to example.org" });
	expect(txt).toContain("http://localhost:8501");
	expect(txt).toContain("sign in to example.org");
	expect((await call({ action: "text" })).txt).toContain("please sign in");
}, 60_000);

test("close only closes this session's tab", async () => {
	const other = await ctxRef.newPage();
	await other.goto(dataUrl("<title>other</title>somebody else's tab"));
	await call({ action: "open", url: dataUrl("<title>mine</title>my tab") });
	await call({ action: "close" });
	const again = await call({ action: "open", url: dataUrl("<title>back</title>back again") });
	expect(again.txt).toContain("back again");
	const titles = await Promise.all(ctxRef.pages().map((p: any) => p.title()));
	expect(titles).toContain("other");
	expect(titles).not.toContain("mine");
	await ctxRef.pages()[titles.indexOf("other")].close();
}, 60_000);

test("it looks like an ordinary Brave", async () => {
	const seen = dataUrl("<body><script>document.body.innerText=navigator.webdriver+' '+navigator.userAgent</script></body>");
	const { txt } = await call({ action: "open", url: seen });
	expect(txt).toContain("false Mozilla");
	expect(txt).not.toContain("Headless");
}, 60_000);

// ---- pi-research capture action ----

test("capture: slug + numbering helpers", () => {
	expect(captureSlug("Hello, World! Title")).toBe("hello-world-title");
	expect(captureSlug("***")).toBe("page");
	expect(captureSlug("a".repeat(80))).toHaveLength(48);
	expect(nextCaptureNum([])).toBe(1);
	expect(nextCaptureNum(["001-a.md", "007-b.md", "notes.txt"])).toBe(8);
	expect(nextCaptureNum(["99-z.md"])).toBe(100);
});

test("capture: writes NNN-<slug>.md with header, returns preview, numbers sequentially", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-brave-capture-"));
	const server = Bun.serve({
		port: 0,
		fetch(req) {
			const u = new URL(req.url);
			if (u.pathname === "/one")
				return new Response(`<title>First Source</title><body>Alpha body text about thermodynamics and entropy that is long enough to survive extraction.</body>`, { headers: { "content-type": "text/html" } });
			return new Response(`<title>Second Source</title><body>Beta body text about fluid dynamics and boundary layers across a curved surface.</body>`, { headers: { "content-type": "text/html" } });
		},
	});
	const base = `http://127.0.0.1:${server.port}`;
	const r1 = await call({ action: "capture", url: `${base}/one`, dir });
	expect(r1.txt).toContain("Captured");
	expect(r1.txt).toContain("001-first-source.md");
	expect(r1.txt).toContain("Alpha body text");
	const f1 = join(dir, "001-first-source.md");
	const c1 = readFileSync(f1, "utf8");
	expect(c1).toContain("# First Source");
	expect(c1).toContain(`- url: ${base}/one`);
	expect(c1).toContain("- fetched:");
	expect(c1).toContain("Alpha body text");
	// Second capture into the same dir increments the number and uses the title slug.
	const r2 = await call({ action: "capture", url: `${base}/two`, dir });
	expect(r2.txt).toContain("002-second-source.md");
	expect(readdirSync(dir).sort()).toEqual(["001-first-source.md", "002-second-source.md"]);
	server.stop();
}, 60_000);

test("capture: custom name overrides the title slug", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-brave-capture-name-"));
	const server = Bun.serve({
		port: 0,
		fetch: () => new Response(`<title>Whatever</title><body>Body.</body>`, { headers: { "content-type": "text/html" } }),
	});
	const r = await call({ action: "capture", url: `http://127.0.0.1:${server.port}/`, dir, name: "my-slug" });
	expect(r.txt).toContain("001-my-slug.md");
	server.stop();
}, 60_000);

test("capture: requires url and dir", async () => {
	const a = await call({ action: "capture", dir: "/tmp/x" });
	expect(a.r.isError).toBe(true);
	expect(a.txt).toContain("url required");
	const b = await call({ action: "capture", url: "http://127.0.0.1:1/" });
	expect(b.r.isError).toBe(true);
	expect(b.txt).toContain("dir required");
}, 30_000);

test("B76: capture surfaces redirect flags in the returned text", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-brave-capture-redir-"));
	const server = Bun.serve({
		port: 0,
		fetch(req) {
			const u = new URL(req.url);
			if (u.pathname === "/r") return new Response(null, { status: 302, headers: { location: "/landed" } });
			return new Response("<title>Landed Page</title><body>final content here</body>", { headers: { "content-type": "text/html" } });
		},
	});
	const { txt } = await call({ action: "capture", url: `http://127.0.0.1:${server.port}/r`, dir });
	expect(txt).toContain("[redirected:");
	expect(txt).toContain("/landed");
	// The file header records the redirect too.
	const files = readdirSync(dir);
	expect(files[0]).toBe("001-landed-page.md");
	server.stop();
}, 60_000);

test("B103: capture numbering ignores date-prefixed files and keeps CJK slugs", () => {
	expect(nextCaptureNum(["2026-12-27-notes.md", "003-a.md"])).toBe(4);
	expect(nextCaptureNum(["001-电池火灾.md"])).toBe(2);
	expect(captureSlug("电池火灾研究")).toBe("电池火灾研究");
	expect(captureSlug("Übercool Studie")).toBe("übercool-studie");
});
