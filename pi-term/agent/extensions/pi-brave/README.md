# pi-brave

Pi extension that does all web work through a real headless Brave browser
driven over CDP (playwright-core), replacing `web_fetch`/`web_search`.

## What it gives the agent

One `browser` tool:

- `open` — navigate to a URL, returns title + readable page text
- `search` — DuckDuckGo (html endpoint), falls back to Brave Search if DDG
  challenges/errors (5-min cooldown after a DDG failure so we don't get IP-banned)
- `text` / `html` — current page content (optional CSS selector)
- `click` / `type` / `scroll` / `back` — interaction; page state persists between calls
- `screenshot` — saves PNG to `shots/`, returns the path
- `close`

## Setup details

- **Real Brave binary** (`/usr/bin/brave-browser`), real Chrome UA derived from
  the installed version, `navigator.webdriver` hidden, `--enable-automation` dropped.
- **Filter lists**: Brave's native ad engine (no extension). All non-country-specific
  lists from Brave's catalog are enabled in the persistent profile (see `seed-lists.ts`,
  already run). Re-run `bun run seed-lists.ts` if you want to pick up newly added lists.
- **Component updater**: launched with `--disable-component-update` removed from
  Playwright's default args, otherwise Brave never downloads its filter catalog.
- **Stripped Brave**: `/etc/brave/policies/managed/pi-strip.json` disables Wallet,
  Rewards, Leo/AI chat, Talk, VPN, News, P3A telemetry, stats pings, web discovery,
  local AI model, DevTools AI, default-browser checks, and Tor.

## Profile

Persistent at `./profile` (cookies, filter list state, etc.). Delete it to reset.