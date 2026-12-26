// One-time seeder: enables every non-country-specific Brave filter list.
// Run: bun run seed-lists.ts
import { chromium } from "playwright-core";

const PROFILE = new URL("./profile", import.meta.url).pathname;
const COUNTRY = /Arabic|Bulgarian|Chinese|Czech|Dutch|Estonian|Finnish|French|German|Greek|Hebrew|Hindi|Hungarian|Icelandic|Indonesian|Italian|Japanese|Korean|Latvian|Lithuanian|Macedonian|Nordic|Persian|Polish|Romanian|Russian|Slovenian|Spanish|Swedish|Thai|Turkish|Vietnamese/;

const ctx = await chromium.launchPersistentContext(PROFILE, {
	executablePath: "/usr/bin/brave-browser",
	headless: true,
	chromiumSandbox: true,
	args: [
		`--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36`,
		"--no-first-run", "--no-default-browser-check", "--disable-session-crashed-bubble",
	],
	ignoreDefaultArgs: ["--enable-automation", "--disable-component-update"],
});
const page = ctx.pages()[0];
await page.goto("chrome://settings/shields/filters", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(15000);

const result = await page.evaluate((countrySrc: string) => {
	const country = new RegExp(countrySrc);
	function findAll(root: any, sel: string, depth = 0): Element[] {
		let out: Element[] = [];
		if (depth > 20) return out;
		for (const el of root.querySelectorAll(sel)) out.push(el);
		for (const el of root.querySelectorAll("*")) {
			if (el.shadowRoot) out = out.concat(findAll(el.shadowRoot, sel, depth + 1));
		}
		return out;
	}
	const rows = findAll(document, "div.filter-list-item");
	const toggled: string[] = [];
	for (const row of rows) {
		const title = (row.textContent || "").trim();
		if (country.test(title)) continue;
		if ((row.className || "").includes("selected-true")) continue;
		const box = row.querySelector("cr-checkbox") as HTMLElement | null;
		if (!box) continue;
		box.click();
		toggled.push(title.slice(0, 50));
	}
	return { total: rows.length, toggled };
}, COUNTRY.source);
console.log("rows seen:", result.total);
console.log("enabled:", result.toggled.length);
for (const t of result.toggled) console.log("  +", t);
await page.waitForTimeout(4000);

// verify engine picked them up
await page.goto("chrome://adblock-internals", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);
console.log("ENGINE:", (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(0, 220));
await ctx.close();
