# pi-term

A local AI on the desktop, for when Claude is down or just for fun. It's pi with
Heretic Qwen4-35B-A3B on Strata, tuned for an RTX 3070 with 32GB of RAM, in a container
in Debian, see [taproot's README](../../README.md).

## Commands

| Command | |
|---|---|
| `pi-term` | Opens it, or goes back to it. `Ctrl+b 0` is the model and `Ctrl+b 1` is pi. `Ctrl+b d` leaves them running and `Ctrl+b c` opens a shell |
| `pi-term stop` | Stops them and gives the graphics card and RAM back. Do this before gaming |

Close GPU apps first. Windows only has about 4.5GB of RAM left while the model is
loaded.

## What it can't do

pi has no permission prompts, and I don't trust a local model not to do something dumb.
What holds it back is what isn't in its container: no ssh keys, no vault, no Windows
drives or programs, no Docker and no `sudo`. It's on the same network as everything
else, so it can open anything there that has no login.

## What's in here

- `Dockerfile` and `docker-compose.yml` are the container, its programs and the
  graphics card. `seccomp.json` is Docker's default with the three calls Brave's own
  sandbox needs.
- `setup.sh` is what's in its volumes: the model, Strata, pi, and pi's settings.
- `pins` is every big or outside file, with its checksum and address.
- `scripts/` starts the model and pi, and tunes the model the first time.
- `browser/` is pi's Brave. Watch it or sign in to something at
  <http://localhost:8501>. Only sign in to what you'd let pi have.
- `agent/` is pi's settings, `AGENTS.md` and extensions.

## Changing pi's extensions

pi edits its own copies, and they count for it right away. `setup.sh` leaves an edit
alone until it's in here. To bring them out, from a taproot worktree:

```sh
docker exec pi-term tar cf - -C /home/pi/.pi/agent --exclude=node_modules --exclude=profile AGENTS.md extensions | tar xf - -C leaves/pi-term/agent
git diff
```

It was all written by a local AI, so review it before committing and never run it
outside the container.

## Good to know

- Strata answers one request at a time, so a second pi session waits for the first.
  It saves each conversation to `~/strata-data/conversation-spill`, up to 32GB, which
  is safe to delete with pi stopped.
- Don't use `strata update`, since the tuning is for this version. For a new one change
  every `strata/` line in `pins` and `strata_build` in `setup.sh`, then check the speed.
- If it says large pages weren't free, `pi-term stop` and then `wsl --shutdown` in
  PowerShell, which closes everything in WSL.
- If the browser won't start, `~/.cache/pi-browser/log` says why.
- `.wslconfig` in the Windows user folder needs `memory=32GB` under `[wsl2]`, or the
  model doesn't fit.
