# pi-math

One `calc` tool on [mathjs](https://mathjs.org), so pi works numbers out and doesn't
guess them. The answer comes back next to the expression, and pi is told to repeat
it as it is:

- `calc: 0.1 + 0.2 = 0.3`, where `=` means it's exact
- `calc: 1/3 ≈ 0.3333333333333333333333333333333333`, where `≈` means it was rounded

`/calc-off` and `/calc-on` turn it off and on.

## What it takes

| | |
|---|---|
| Percent-of | `15% of 240`. Worked out before `*` and `/`, so `100 / 50% of 200` is 1 |
| Modulo | `15 % 4` |
| Units | `5 miles to km`. Times need full names like `minute`, since `min` and `sec` are functions |
| Symbols | `×`, `÷`, `π`, `√(16)` and powers like `10²³` |
| Logs | `log(x)` is the natural log, `log10(x)` and `log(x, 2)` are the others |
| The rest | Complex numbers, matrices, trig in radians, factorials |
| Batches | Up to 32 at once with `expressions`, where a bad one doesn't stop the others |

## How far to trust it

Every sum is done with 400 and with 500 digits, and up to 34 are shown, or all of
them for a whole number of up to 100 digits. If the two don't agree it's an error and
not an answer. Numbers count as equal when they match to 300 digits.

Complex numbers, and the few functions mathjs only has in ordinary precision, are
good to about 15 digits and always marked `≈` unless they come out whole.

## Limits

Sums run in their own process, which is stopped after 5 seconds, 1GB of memory or
with Escape. A batch gets 20 seconds. Starting it takes a second or two.

Functions that change calc's settings, run text as code or give random numbers are
refused, and so are answers over 2,000 characters.

## Files

- `percent.ts` turns what people type into what mathjs reads
- `calc.ts` does the sums
- `run.ts` and `worker.ts` run them in their own process
- `index.ts` is the tool

`bun install` then `bun test` runs the tests.
