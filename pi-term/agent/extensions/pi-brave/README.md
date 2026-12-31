# pi-brave

Pi extension that does all web work through a real Brave browser driven over CDP
(playwright-core), replacing `web_fetch`/`web_search`. Every pi session shares the
one Brave, each in its own tab, and Isaac can watch it or take over at
http://localhost:8501.

## What it gives the agent

One `browser` tool:

- `open` — navigate to a URL, returns title + readable page text
- `search` — DuckDuckGo (html endpoint), falls back to Brave Search if DDG
  challenges/errors (5-min cooldown after a DDG failure so we don't get IP-banned)
- `text` / `html` — current page content (optional CSS selector)
- `click` / `type` / `scroll` / `back` — interaction; page state persists between calls
- `screenshot` — saves PNG to `shots/`, returns the path
- `handoff` for a captcha or a login: gives Isaac the link and keeps the page open
- `close`, which only closes this session's tab

## Setup details

- **Filter lists**: Brave's native ad engine (no extension). All non-country-specific
  lists from Brave's catalog are enabled in the persistent profile (see `seed-lists.ts`,
  already run). Re-run `bun run seed-lists.ts` if you want to pick up newly added lists.
- **Stripped Brave**: `/etc/brave/policies/managed/pi-strip.json` disables Wallet,
  Rewards, Leo/AI chat, Talk, VPN, News, P3A telemetry, stats pings, web discovery,
  local AI model, DevTools AI, default-browser checks, and Tor.
- **The browser itself** is taproot's `claude-term/browser`, installed by
  `pi-term/setup.sh` to `/usr/local/lib/pi-term/browser`. The extension runs its
  `browser start` before every call, and it stops after 10 minutes without use.
  `~/.cache/pi-browser/log` says why it won't start.

## Profile

Persistent at `./profile` (cookies, filter list state, etc.). Delete it to reset.