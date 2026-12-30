#!/usr/bin/env bun
//
// browser.js
//
// Drive the Brave at browser.bythewood.me from this container, over the
// DevTools port on the orchard-browser network. Every click and key is a real
// input event, and Isaac sees the same window through the site. The desktop's
// claude-term/browser runs it too, against its own Brave.
//
//   browser tabs                     list the open tabs
//   browser new [url]                open a tab and print its id
//   browser close [id]               close a tab
//   browser goto <url>               load a page and wait for it
//   browser text [selector]          the page's text, or one element's
//   browser elements                 links, buttons and fields with where they are
//   browser click <selector | x,y>   click an element or a point
//   browser type <text>              type into whatever has focus
//   browser key <Enter|Tab|...>      press one key
//   browser scroll [pixels]          scroll down, or up with a negative number
//   browser eval <javascript>        run an expression in the page
//   browser shot [file] [WxH]        screenshot, at another size if one is given
//   browser handoff <message>        show the tab and push Isaac a link to it
//
// Commands act on the tab named by -t <id> or $BROWSER_TAB, or the first tab.
//

const HOST = process.env.BROWSER_HOST || "orchard-browser-vnc";
const PORT = process.env.BROWSER_PORT || 9223;
const SITE = process.env.BROWSER_SITE || "https://browser.bythewood.me";

const args = process.argv.slice(2);
let tab = process.env.BROWSER_TAB || "";
if (args[0] === "-t") tab = args.splice(0, 2)[1];
const [cmd, ...rest] = args;

function die(msg) {
	console.error(msg);
	process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Brave refuses a DevTools request by host name, so this finds the address.
async function base() {
	const { lookup } = await import("node:dns/promises");
	try {
		return `http://${(await lookup(HOST, 4)).address}:${PORT}`;
	} catch {
		die(`can't find ${HOST}. Is it running, and is this container on its network?\n` +
			"  sudo docker ps --filter name=orchard-browser\n" +
			"  sudo docker network connect orchard-browser claude");
	}
}

async function http(path, method = "GET") {
	const r = await fetch((await base()) + path, { method }).catch((e) => die(`DevTools didn't answer: ${e.message}`));
	const body = await r.text();
	try {
		return JSON.parse(body);
	} catch {
		return body;
	}
}

async function pages() {
	return (await http("/json/list")).filter((t) => t.type === "page");
}

async function pick() {
	const all = await pages();
	const found = tab ? all.find((t) => t.id.startsWith(tab)) : all[0];
	return found || die(tab ? `no tab ${tab}` : "no tab is open, try: browser new <url>");
}

// One connection per command, so nothing set on it outlives the command.
async function connect() {
	const ws = new WebSocket((await pick()).webSocketDebuggerUrl);
	const waiting = new Map();
	const events = [];
	let id = 0;
	ws.onmessage = (e) => {
		const m = JSON.parse(e.data);
		if (m.id) waiting.get(m.id)?.(m);
		else events.push(m.method);
	};
	await new Promise((ok, no) => {
		ws.onopen = ok;
		ws.onerror = () => no(new Error("the tab's DevTools socket wouldn't open"));
	}).catch((e) => die(e.message));
	const send = (method, params = {}) =>
		new Promise((resolve) => {
			waiting.set(++id, (m) => resolve(m.error ? { error: m.error.message } : m.result));
			ws.send(JSON.stringify({ id, method, params }));
		});
	return { send, events, close: () => ws.close() };
}

async function evaluate(c, expression) {
	const r = await c.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
	if (r.error) die(r.error);
	if (r.exceptionDetails) die(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
	return r.result.value;
}

async function settle(c, limit = 15000) {
	const start = Date.now();
	while (Date.now() - start < limit) {
		if ((await evaluate(c, "document.readyState")) === "complete") break;
		await sleep(250);
	}
	await sleep(400);
}

async function where(c, target) {
	if (/^\d+,\d+$/.test(target)) return target.split(",").map(Number);
	// A page that says it's loaded can still be drawing its form, so this waits a little.
	for (let i = 0; i < 20; i++) {
		const p = await evaluate(c, `(() => {
			const e = document.querySelector(${JSON.stringify(target)});
			if (!e) return null;
			e.scrollIntoView({ block: "center" });
			const r = e.getBoundingClientRect();
			return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
		})()`);
		if (p) return p;
		await sleep(250);
	}
	die(`nothing matches ${target}`);
}

const KEYS = {
	Enter: [13, "\r"], Tab: [9, "\t"], Escape: [27], Backspace: [8], Delete: [46], Space: [32, " "],
	ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39],
	PageUp: [33], PageDown: [34], Home: [36], End: [35],
};

const ELEMENTS = `(() => {
	const seen = [];
	for (const e of document.querySelectorAll("a[href], button, input, textarea, select, [role=button], [role=link], [role=checkbox], [onclick]")) {
		const r = e.getBoundingClientRect();
		if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue;
		if (getComputedStyle(e).visibility === "hidden") continue;
		const kind = e.tagName === "A" ? "link" : e.tagName === "INPUT" ? "input:" + e.type : (e.getAttribute("role") || e.tagName.toLowerCase());
		const label = (e.innerText || e.value || e.getAttribute("aria-label") || e.placeholder || e.name || "").trim().replace(/\\s+/g, " ").slice(0, 70);
		seen.push(Math.round(r.x + r.width / 2) + "," + Math.round(r.y + r.height / 2) + "  " + kind + "  " + label);
	}
	return seen.join("\\n");
})()`;

const run = {
	async tabs() {
		for (const t of await pages()) console.log(`${t.id.slice(0, 8)}  ${t.title.slice(0, 60)}  ${t.url.slice(0, 100)}`);
	},

	async new(url = "about:blank") {
		const t = await http("/json/new?" + encodeURIComponent(url), "PUT");
		console.log(t.id.slice(0, 8));
	},

	async close(id = tab) {
		tab = id;
		const t = await pick();
		await http("/json/close/" + t.id);
		console.log(`closed ${t.id.slice(0, 8)}`);
	},

	async goto(url) {
		if (!url) die("usage: browser goto <url>");
		const c = await connect();
		const r = await c.send("Page.navigate", { url });
		if (r.error || r.errorText) console.log(`failed: ${r.error || r.errorText}`);
		await settle(c);
		console.log(`${await evaluate(c, "document.title")}\n${await evaluate(c, "location.href")}`);
		c.close();
	},

	async text(selector) {
		const c = await connect();
		const pick = selector ? `document.querySelector(${JSON.stringify(selector)})` : "document.body";
		const read = () => evaluate(c, `(${pick}?.innerText ?? "").replace(/\\n{3,}/g, "\\n\\n")`);
		let t = await read();
		// Search results and the like are drawn after the page says it's loaded.
		for (let i = 0; selector && !t && i < 20; i++) {
			await sleep(250);
			t = await read();
		}
		console.log(t);
		c.close();
	},

	async elements() {
		const c = await connect();
		console.log(await evaluate(c, ELEMENTS));
		c.close();
	},

	async click(target) {
		if (!target) die("usage: browser click <selector | x,y>");
		const c = await connect();
		const [x, y] = await where(c, target);
		await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
		await sleep(120);
		await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
		await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
		await settle(c, 5000);
		console.log(`clicked ${x},${y}\n${await evaluate(c, "document.title")}\n${await evaluate(c, "location.href")}`);
		c.close();
	},

	async type(...words) {
		const text = words.join(" ");
		if (!text) die("usage: browser type <text>");
		const c = await connect();
		for (const ch of text) {
			await c.send("Input.dispatchKeyEvent", { type: "char", text: ch });
			await sleep(40 + Math.random() * 60);
		}
		console.log(`typed ${text.length} characters`);
		c.close();
	},

	async key(name) {
		const k = KEYS[name] || die(`keys: ${Object.keys(KEYS).join(" ")}`);
		const c = await connect();
		const common = { key: name === "Space" ? " " : name, code: name, windowsVirtualKeyCode: k[0] };
		await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...common });
		if (k[1]) await c.send("Input.dispatchKeyEvent", { type: "char", text: k[1], ...common });
		await c.send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
		await settle(c, 5000);
		console.log(`${await evaluate(c, "document.title")}\n${await evaluate(c, "location.href")}`);
		c.close();
	},

	async scroll(pixels = "600") {
		const c = await connect();
		await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 0, deltaY: Number(pixels) });
		await sleep(900);
		console.log(await evaluate(c, "Math.round(scrollY) + ' of ' + Math.round(document.documentElement.scrollHeight - innerHeight)"));
		c.close();
	},

	async eval(...code) {
		const c = await connect();
		const v = await evaluate(c, code.join(" "));
		console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
		c.close();
	},

	async shot(...opts) {
		const size = opts.find((o) => /^\d+x\d+$/.test(o));
		const file = opts.find((o) => o !== size) || "shot.png";
		const c = await connect();
		if (size) {
			const [width, height] = size.split("x").map(Number);
			await c.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
			await sleep(800);
		}
		const r = await c.send("Page.captureScreenshot", { format: "png" });
		if (r.error) die(r.error);
		await Bun.write(file, Buffer.from(r.data, "base64"));
		console.log(file);
		c.close();
	},

	async handoff(...words) {
		const message = words.join(" ") || "The browser needs you.";
		await http("/json/activate/" + (await pick()).id);
		if (process.env.BROWSER_PUSH === "off") return console.log(`${message}\nTell Isaac to take over at ${SITE}`);
		const p = Bun.spawnSync(["ntfy-alert", "Browser needs you", message, "high", "computer", SITE]);
		if (p.exitCode !== 0) die(`ntfy-alert failed: ${p.stderr.toString().trim()}`);
		console.log(`pushed. Isaac takes over at ${SITE}`);
	},
};

if (!run[cmd]) die("commands: " + Object.keys(run).join(" ") + "\nsee the top of this file for what each takes");
await run[cmd](...rest);
