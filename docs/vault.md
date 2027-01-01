# The vault hooks

My notes vault at `~/code/memory` gets written by Claude without me asking. Hooks in the claude container start a background scribe, and a nightly timer on the host catches whatever they missed and tidies up. Everything is in `dotfiles/claude/hooks/`.

## The scripts

| Script | What it does |
|---|---|
| `vault-claude.sh` | The one headless `claude -p` every job runs, on sonnet, and it logs one line per run |
| `vault-scribe.sh` | Hands a transcript's typed text since its last run to `vault-claude.sh` to write up |
| `vault-capture.sh` | The Stop, PreCompact and SessionEnd hook that starts the scribe in the background |
| `vault-digest.sh` | The SessionStart hook that puts `access.md`, the item labels of `open.md` and the newest journal headings in front of Claude, kept under the 10,000 character hook limit |
| `vault-sweep.sh` | The nightly job, the scribe over the last two days and then a tidy of notes changed since the last one |
| `vault-journal.py` | Appends the entries a job wrote to the journal, and keeps `index.md` to the newest week of days |
| `vault-transcript.py` | Copies each session word for word into the vault's `transcripts/` with secrets redacted, called by the scribe |

Stop starts the scribe every 8 typed messages (`EVERY` in `vault-capture.sh`), and PreCompact and SessionEnd always start it. It runs detached with `setsid`, so the session never waits on it.

The `claude -p` flags in `vault-claude.sh` all have a reason. `--setting-sources ""` loads no settings, so our own hooks don't fire inside a scribe run and loop forever. `--no-session-persistence` keeps no transcript, so the sweep never reads a scribe run back. The API key env vars are unset, so it always runs on the claude.ai login and my subscription. `--bare` would be leaner but it only works with an API key. `--permission-mode dontAsk` with its `--allowedTools` list means it reads only the vault and the text it was handed, edits only inside the vault and gets no shell, since the transcript it reads quotes logs and pages strangers wrote. It can't write the journal days, `access.md`, `workspace.md`, `client.md`, `CLAUDE.md` or `.git`, so a change to those files needs a real session (journal entries go through the script below), and `vault-claude.sh` makes the commit itself once claude exits.

Journals are append only, but sonnet has used Write on a whole day and wiped it, so a job writes its new entries to `journal/YYYY-MM-DD.md` in its own temp directory and `vault-journal.py` appends them once the run is clean. A scribe entry gets a `Session:` line under its heading with the first 8 characters of the session ID, so `find transcripts -name "*<id>*"` finds the full transcript. If the script refuses a file a `journal failed` line goes in the log and the run fails, so that part gets filed again next time.

Before it commits, `vault-claude.sh` still checks the journals, and any that lost more than 5 lines are put back from git, a `guard restored` line goes in the log, and the run fails so the scribe files that part again next time. Untracked files that aren't `.md` get deleted, since it has left temp files like `2026-11-24.md.new` behind before.

Each claude-term gets journaled too. `leaves/claude-term/scripts/vault-push` is its PreCompact and SessionEnd hook, and it copies the session's transcript over ssh into `~/.claude/state/vault-inbox/` here and starts the scribe on it. The sweep reads that directory as well, so a push that the scribe missed still gets picked up that night.

## Transcripts

The notes are summaries, so `vault-transcript.py` also keeps every session in full in the vault's `transcripts/YYYY/MM/`, one Markdown file per session and a folder per session for its subagents. It runs inside `vault-scribe.sh` under the same lock, so every scribe run and the nightly sweep update the transcript too, and it commits its own files before the scribe's run so the two never mix. It keeps typed messages, replies, every tool call and every tool result in full, including the big ones Claude Code spills to `tool-results/`. It drops images, the empty thinking blocks and their signatures, and Claude Code's bookkeeping records.

Secrets get replaced with `[redacted:NAME]` before anything is written, in three passes. First every real secret value on the box, read fresh each run from orchard's `.env` files, `~/.restic`, `~/.claude/*.token`, the Claude login and ssh keys. Then known token shapes like `sk-ant-` and Bearer headers. Then gitleaks with `vault-transcript.toml`. If a real value somehow survives, or a new render is shorter than the committed one, the file goes to `~/.claude/state/vault-transcript/held/` instead of git and a line goes in the log.

To backfill or catch up by hand, run it alone and niced, `nice -n 19 ionice -c3 dotfiles/claude/hooks/vault-transcript.py --all`, and add `--dry-run DIR` to render into DIR without committing. It skips files touched in the last 30 minutes and commits one day at a time.

When a secret is rotated, add the old value to `~/.claude/state/vault-transcript/retired` as `NAME<tab>value` first, or it stops being redacted. If one ever lands in a committed transcript, rotate it rather than rewriting history, since every claude-term would need a fresh clone after a rewrite.

To undo it, take the `vault-transcript.py` line out of `vault-scribe.sh`. Nothing else depends on it, and `git rm -r transcripts` in the vault removes the files but not the history.

## State and logs

Everything lives in `~/.claude/state/`, which is in the restic backed `.claude` volume.

- `vault-scribe/<session>` is how many transcript lines the scribe has written up for that session. Delete one to have the next run read the whole session again.
- `vault-scribe/runs.log` has one line per run with the exit code, turns and token counts.
- `vault-scribe/lock` is the flock that keeps two runs from committing at once.
- `vault-scribe/sweep-head` is the vault commit the last tidy ended on.
- `vault-inbox/<session>.jsonl` is a claude-term's transcript as of its last push. Nothing cleans these up and they're small, delete old ones by hand if they pile up.
- `vault-capture/<session>` is the message count at the last Stop that started a scribe.
- `vault-capture.log` has one line per scribe start with the hook event, so `grep SessionEnd` shows whether session ends are being caught.
- `vault-transcript/marks/` holds the size each transcript was at its last commit, so an unchanged one is skipped. Delete a mark to redo that file.
- `vault-transcript/log` has every redaction count, held file and commit failure, with names and counts only.
- `vault-transcript/held/` is where a file waits when it was refused, and `retired` is the list of rotated secrets.
- `transcripts-raw/` is a gzipped copy of every source transcript, so a converter bug can be fixed later by converting again. It's never committed.

## The hooks in settings.json

The live `~/.claude/settings.json` is machine-local, so these get copied in by hand from the template in `dotfiles/claude/settings.json`:

```json
"hooks": {
  "Stop":         [{"hooks": [{"type": "command", "command": "$HOME/code/taproot/dotfiles/claude/hooks/vault-capture.sh", "timeout": 10}]}],
  "PreCompact":   [{"hooks": [{"type": "command", "command": "$HOME/code/taproot/dotfiles/claude/hooks/vault-capture.sh", "timeout": 10}]}],
  "SessionEnd":   [{"hooks": [{"type": "command", "command": "$HOME/code/taproot/dotfiles/claude/hooks/vault-capture.sh", "timeout": 10}]}],
  "SessionStart": [{"matcher": "startup|clear|compact", "hooks": [{"type": "command", "command": "$HOME/code/taproot/dotfiles/claude/hooks/vault-digest.sh", "timeout": 10}]}]
}
```

Removing the `hooks` block turns all of it off.

## The host timer

Same as the restic ones, two plain units in `/etc/systemd/system/` on the host:

```ini
# vault-sweep.service
[Unit]
Description=record the day's Claude sessions in the vault
After=docker.service
Requires=docker.service
OnFailure=ntfy-alert@%n.service

[Service]
Type=oneshot
TimeoutStartSec=30min
ExecStart=/usr/bin/docker exec -u dev claude /home/dev/code/taproot/dotfiles/claude/hooks/vault-sweep.sh

# vault-sweep.timer
[Unit]
Description=nightly vault sweep

[Timer]
OnCalendar=*-*-* 00:00 America/New_York
Persistent=true

[Install]
WantedBy=timers.target
```

After writing them, `sudo systemctl daemon-reload && sudo systemctl enable --now vault-sweep.timer`, and `disable --now` undoes it. Run one by hand with `sudo systemctl start vault-sweep.service` and read it with `journalctl -u vault-sweep`. `OnFailure` pushes to the phone when a sweep fails, which is mostly an expired Claude login, and the unit it names is in [alerts.md](alerts.md).

## Things that will bite you

- The container runs on UTC, so the scripts set `TZ=America/New_York` themselves for journal dates and times.
- `--add-dir` takes more than one value, so a prompt after it gets read as a directory. Keep the prompt first.
- The sweep hands the tidy a list of notes over 8,000 words but never splits them on its own, it leaves an Open line instead.
- `open.md` items are meant to stay under 300 characters. The sweep gets a list of the ones over 350 to shorten, but nothing refuses a long one.
