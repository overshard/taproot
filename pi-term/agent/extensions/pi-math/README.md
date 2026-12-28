# pi-math

Pi extension: one `calc` tool backed by mathjs BigNumber arithmetic
(34 significant digits), so the agent computes instead of hallucinating.
Plan: `~/PLAN-pi-math.md`.

## What it does

- **Exact decimals:** `0.1 + 0.2` → `0.3` (not `0.30000000000000004`).
- **Big integers:** `12345678901234567890 + 1` → `12345678901234567891`.
- **Percent-of:** `15% of 240` → `36` (preprocessed; mathjs has no `of`).
  Modulo still works: `15 % 4` → `3`.
- **Units:** `5 miles to km` → `8.04672 km`, `2.5 hours to minutes` →
  `150 minutes`. Time conversions need full unit names (`second`, `minute`,
  `hour`) — `min`/`sec` collide with the minute function and secant.
- **Complex & matrices natively:** `sqrt(-4)` → `2i`, `[1,2;3,4] * 2` →
  `[[2,4],[6,8]]`.
- **Echoed results:** every answer comes back as `calc: <expr> = <result>` so
  the model (and you) can see exactly what was computed; guidelines say to
  report it verbatim.
- **Batch mode:** pass `expressions: [...]` (up to 32) for one call with
  numbered results; per-entry errors don't fail the batch.
- **Guardrails:** 256-char cap, single-expression enforcement (top-level `;`
  and newlines rejected; `;` inside brackets is a matrix row separator),
  syntax-error hints that tell the model how to retry.
- **Not for:** equation solving, derivatives, integrals, dataset statistics,
  symbolic math — the description redirects those to bash+python.

## Files

- `calc.ts` — pure core (no pi imports): engine, guardrails, `evaluate()`,
  `evaluateBatch()`. Unit-testable standalone.
- `index.ts` — extension entry: `calc` tool, guidelines, themed
  `renderCall`/`renderResult`, `/calc-on` `/calc-off` commands.
- `calc.test.ts` — 48-test battery (`bun test`).

## Install / test

```sh
cd ~/.pi/agent/extensions/pi-math
bun install   # mathjs
bun test      # 48 tests
```

Pi auto-discovers the extension (it's in `~/.pi/agent/extensions/`).
Single-session test: `pi -e ~/.pi/agent/extensions/pi-math/index.ts`.