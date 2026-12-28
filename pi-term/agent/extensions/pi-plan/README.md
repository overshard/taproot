# pi-plan

A plan gets written, checked and approved before pi can write anything, then pi
works through its steps.

**Draft → Verify → Hunt (optional) → Gate → Execute**

## Commands

| Command | What it does |
|---|---|
| `/plan-new <name> [goal]` | Start a plan. pi can also do this with its `plan` tool |
| `/plan-gate` | Run the checks, read the whole plan, then approve, reject with notes or discard it |
| `/plan-use [name]` | Switch this session to another plan. With no name it leaves the current one, which unblocks writing |
| `/plan-list` | Every plan and how far along it is |
| `/plan-hunt` | A fresh pi looks for mistakes, even past the 3 round limit |

## What makes a plan approvable

`/plan-gate` won't offer approve until all of these hold:

- It has steps, and each has acceptance criteria, evidence and a check.
- Every file it cites exists, and so does every line number. A file a step will
  create is written `new:path`.
- It has probes, and they all pass right then. Probes are commands that prove what
  the plan assumes, like `bun test` or `rg -q 'export function parse' src/a.ts`.
  Any that can do more than read are shown first and only run after a yes.

Approval covers the exact plan on the screen. If the goal, steps, probes or
anything else in it changes, writing is blocked again until the next `/plan-gate`.

A step's check is the command in backticks in its `verifyMethod`. pi calls
`action=done` when it has built the step, the extension runs the check, and only a
pass marks it done.

The log says who each entry comes from. "run by pi-plan" is a result the extension
saw itself, and "pi's word" is only what pi said.

## While it isn't approved

Only the tools and commands listed in `guard.ts` work, which are the ones that read,
search or keep notes. Anything it doesn't recognise is blocked. This is for a model
that forgets it's planning and isn't a security wall.

A plan belongs to the session it was started or picked up in, so other sessions
carry on as normal.

## Hunts

`action=hunt` starts a fresh `pi -p` with the plan and the lessons from earlier
rounds. Before approval it can only read, and after it can fix code. It stops after
10 minutes or with Escape.

## Files

Plans are in `~/.pi/agent/mnemos/pi-plan/<name>.json`, so they're backed up with the
memories. `~/PLAN-<name>.md` is a copy for reading, made again on every change.

`bun test` runs the tests, in a temp folder.
