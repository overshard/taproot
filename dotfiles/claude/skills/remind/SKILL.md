---
name: remind
description: Set, list, change, move or delete reminders, birthdays, todos, shifts and scheduled checks on cron.bythewood.me, which pushes them to Isaac's phone over ntfy. Invoke whenever Isaac asks to be reminded of something, wants a birthday, a todo, a shift, time off or anything on a day or recurring, wants something checked later or on a schedule (prices, stock, reviews, a page changing, house listings), or asks what's on his calendar or what reminders exist. Use this and never Claude's own scheduled tasks, which can't run from the VPS.
---

# Reminders with cron.bythewood.me

cron.bythewood.me is an orchard site with a calendar of events and a list of
jobs, and it pushes both to the `reminders` ntfy topic on Isaac's phone with a
Snooze 1h button. He can see and edit everything at https://cron.bythewood.me.

- **Events** are anything on a day. Plain reminders, birthdays, holidays, todos,
  appointments, time off and his partner's shifts all go here, and each one carries
  its own alerts.
- **Jobs** are checks and quotes, things that run and look something up. Only
  use a job when the model has to go and find something out.

## Calling it

The key is in `~/.claude/cron.key` and never goes in a command line you echo,
a file in a repo, or the vault. It needs the `all` scope to reach both events
and jobs, and a 403 saying the scope is wrong means it has to be minted again.

```sh
K=$(cat ~/.claude/cron.key)
curl -s -H "Authorization: Bearer $K" https://cron.bythewood.me/api/events
```

Everything is JSON, and every date and time is Eastern wall clock.

## Events

| Call | What it does |
|---|---|
| `POST /api/events/parse` | `{"text": "..."}`, reads his words and saves nothing |
| `POST /api/events` | create, or save over the event with the same `uid` |
| `POST /api/events/batch` | `{"events": [...], "dry_run": true}`, all or nothing |
| `GET /api/events?q=&from=&to=&category=` | occurrences, the next 60 days by default, plus the `undated` todos |
| `GET /api/events/{id}` | one event with its alerts, skips and next dates |
| `PATCH /api/events/{id}` | change the fields sent, `version` required |
| `DELETE /api/events/{id}` | delete |
| `POST /api/events/{id}/occ/{date}` | change one date, see below |
| `POST /api/events/{id}/done` | tick a todo with no date, `/undone` unticks it |
| `GET /api/changes` | the change log, newest first |
| `POST /api/changes/{id}/undo` | undo one change |
| `POST /api/changes/group/{group}/undo` | undo a whole create, edit or batch |

An event is:

```json
{
  "uid": "dentist-2027-03-04",
  "title": "Dentist",
  "category": "event",
  "start": "2027-03-04",
  "end": "",
  "start_time": "15:00",
  "end_time": "16:00",
  "rrule": "",
  "exdates": [],
  "notes": "",
  "alerts": [{"minutes_before": 60}]
}
```

- `category` is `event`, `todo`, `birthday`, `holiday`, `off` or `partner`, the last for his partner's shifts.
- Leave out `start_time` for an all-day event. `end` is the last day of a span
  and is inclusive. An `end_time` earlier than `start_time` is the next morning,
  so an 11p to 7a shift is `23:00` to `07:00`.
- `rrule` is an RFC 5545 rule like `FREQ=YEARLY` or `FREQ=WEEKLY;BYDAY=TU,TH`,
  and `exdates` are dates it skips.
- Leave `alerts` out for the category's defaults, which are what he usually
  wants. A birthday gets a week before and the day of at 6am, a todo the day of
  at 6am, and the partner's shifts get none. `[]` means no alerts. An alert is
  `{"days_before": 1, "at_time": "18:00"}` or `{"minutes_before": 30}` for a
  timed event.
- A todo only gets a date when he gave one. Otherwise leave out `start` and
  it goes on the undated list, with no alerts, until a `PATCH` gives it a
  `start` and the todo's default alerts come with it.

## How to add one

1. Send his words to `/api/events/parse` as he said them. Read the `say` line
   and the `next` dates and check they mean what he meant. If `problems` isn't
   empty, fix it yourself in the structured fields or ask him.
2. Create it with `POST /api/events`, sending the parse's `event` with a `uid`
   added, or the fields you settled on. Make the uid from the request, like
   `bday-sam` or `dentist-2027-03-04`, so a retry saves over the first try
   instead of adding it twice. `{"text": "...", "uid": "..."}` parses and
   creates in one call when the words are clear, and answers 422 with the
   problems when they aren't.
3. Tell him in one line what's set, using the `say` line the create answered
   with, like "Set, Dentist on Thu Mar 4 at 3pm, alert 1 hour before."

For a list of shifts or dates, build every one with a uid like
`partner-2027-01-14`, send them to `/api/events/batch` with `"dry_run": true`
first, check the says, then send it again without. Nothing is saved if any one
is wrong, and the answer has a `group` that undoes the lot.

## Changing one

- Find it with `GET /api/events?q=dentist`, widening `from` and `to` if it's
  further out. Each occurrence has its `event_id` and `orig` date.
- Change the whole thing with `GET /api/events/{id}` for its `version`, then
  `PATCH` the fields that change with that version. A 409 means it changed since,
  so load it again.
- Delete it with `DELETE /api/events/{id}` when he's done with it.
- For one date of a repeating event, `POST /api/events/{id}/occ/{orig}` with
  `{"action": "skip"}` or `"putback"`, `"done"` or `"undone"` for a todo, or
  `{"action": "move", "to": "2027-03-05", "start_time": "16:00"}`.
- An undated todo is in the `undated` list of `GET /api/events`, and he ticks
  it off with `POST /api/events/{id}/done`.
- Every write answers with a `group`. If he says that was wrong, undo it with
  `POST /api/changes/group/{group}/undo`, or find it in `GET /api/changes`.

## Checks and quotes stay jobs

| Call | What it does |
|---|---|
| `GET /api/jobs` | every job, soonest first |
| `POST /api/jobs` | create, answers 201 with the job |
| `GET`, `PATCH`, `DELETE /api/jobs/{id}` | one job |
| `POST /api/jobs/{id}/run` | fire it now without touching its schedule |
| `GET /api/runs?job={id}&limit=20` | what fired and what went out |
| `GET /api/preview?when=...` | when it would fire, saves nothing |

```json
{
  "name": "Kettle stock",
  "kind": "prompt",
  "when": "every day at 8am",
  "message": "Check two stores for the Fellow Stagg kettle. Only notify if one has it in stock, with the price and a link."
}
```

- `kind` is `prompt`, where the message is a task for Claude Haiku with web
  search and the push is its answer, or `quote` with a ticker as the message.
  A prompt job can stay quiet, so phrase a "tell me if" check as "only notify if
  ..." and it pushes nothing when the answer is no. A failed check pushes a
  "Check failed" so it never dies silently.
- `when` takes plain words, or send `cron` (five fields on the Eastern clock) or
  `at` (`2027-03-04T08:00`, Eastern). Check it with `/api/preview` first.
- Write the prompt so it stands on its own, since it runs with no memory of this
  chat. Name the sites, what counts as worth a push, and what to include, then
  `POST /api/jobs/{id}/run` once to see it works if he's around.
- Pause one with `PATCH {"enabled": false}`.

Don't create anything he didn't ask for, and delete instead of pausing when he
says he's done with one.
