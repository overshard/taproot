# CLAUDE.md

taproot is the `claude` container my VPS runs, the claude-term setup, my dotfiles and the Claude Code config. Nothing here is a site, and there's no dev server.

## Working in a worktree

Change code here in a git worktree with EnterWorktree and not in the main checkout, so sessions running at the same time don't edit the same files. They go in `.claude/worktrees/`, which is in `.gitignore`, and start from the local `main` since `worktree.baseRef` is `head`.

- Commit in the worktree, then rebase on `main`, fast-forward `main` to it, push from the main checkout and remove the worktree and its branch.
- A worktree has no ignored files like `.env`, so build and deploy from the main checkout after merging.
- Don't run `claude-term/setup.sh` without `--check` from a worktree, since it would link home to files that go away with it. `--check` reports those links as drift there, which is expected.

## The claude container

It's built from `containers/claude/Dockerfile` by `containers/claude/compose.yml`. Volumes back `code/`, `.claude/`, `.ssh/`, `.restic/` and `orchard-backup/`, and the dev user is UID 1001 to match them, so don't drop the `-u` on the useradd.

There are no make targets for it. Rebuild by building inside it with `sudo docker compose -f containers/claude/compose.yml build` and then running `docker compose up -d` from the host as root, since recreating it from inside kills the shell doing it.

## Host timers

Three systemd timers on the host `docker exec` into the container, and their units live in `/etc/systemd/system/` on the host and not in this repo, see `docs/backups.md` and `docs/vault.md`.

- `restic-backup.timer` runs `restic-backup` nightly, with `orchard-dump` copying orchard's volumes in first.
- `restic-check.timer` reads back a sample weekly.
- `vault-sweep.timer` runs `dotfiles/claude/hooks/vault-sweep.sh` nightly at midnight Eastern.

## The VPS

It's reached over WireGuard only, `ssh debian@10.77.0.1`, with `MTU = 1220` on both ends since the path from home carries 1280 byte packets. ufw allows 51820/udp and everything on wg0 and nothing else. Docker's data lives on a LUKS `/srv` that has to be unlocked by hand after a reboot with `sudo systemctl start srv.mount`, which starts Docker and everything behind it. `docs/recovery.md` has the rest.

Claude maintains the host from inside the container with `on-host`, which runs a command as root there, like `on-host systemctl status docker` or `on-host sh -s < script.sh`. The guard hook refuses the same flags typed any other way, and the Claude settings allow `Bash(on-host:*)`. Save what a file was before changing it and say how to undo it.

## The browser

There's no browser in the container. `browser` in `containers/claude/scripts` drives the Brave that orchard runs at browser.bythewood.me, over DevTools on the `orchard-browser` network, and the browser skill in `dotfiles/claude/skills` says how. The container isn't on that network after a recreate, so run `sudo docker network connect orchard-browser claude` once it's back. The firewall lines that keep that Brave off private addresses are in `docs/firewall.md`.

## claude-term

Desktop WSL, laptop WSL and the phone each have a claude-term, a thin client of the VPS set up by `claude-term/setup.sh`, with WireGuard, ssh and a read-only copy of the vault.

`setup.sh` looks after the system and `home.sh` after home, with the words they share in `steps.sh`. On the desktop Claude runs as the `claude` user with ID 1600, and `claude-term/claude` has its firewall, tunnel and session. `setup.sh` runs `home.sh` again as `claude`, from `/home/claude/taproot`, so nothing `claude` can edit is ever run as `isaac` or root. Keep it that way.

- Test a firewall change by cutting the tunnel during a download and counting what leaves `eth0`.
- `setup.sh` run by `claude` only does `home.sh`.
- `claude-term/claude/ask-first` decides what Claude asks about before it does it. Run `ask-first.test` after a change and add a line to it for every new case.
- `claude-term/browser` is the `claude` user's Brave. Only `page.js` faces Windows, so any change to it has to keep refusing another site's Host and Origin. It shares `containers/claude/scripts/browser.js` with the VPS, and `pi-term` installs the same scripts for pi with `pi-term/files/browser-settings`. After a change test both.

## wsl

The Debian distro that replaces the two separate ones, with claude-term and pi-term as containers. `wsl/README.md` says how. `claude-term/home.sh` is shared with the phone, and `pi-term/home.sh` runs as root inside its container and does everything in `/home/pi` as pi. Neither has a firewall of its own. pi-term never gets an ssh key, a Windows drive, a Windows program or Docker.

## pi-term

The desktop's WSL distro for local AI, set up by `pi-term/setup.sh` and looked after from `claude-term` with `pi-term/pi-term`. `pi-term/README.md` explains the two users, the firewall and the backups.

- Everything under `pi-term/agent` was written by a local AI and reviewed here. When reviewing a `pi-term pull`, look for secrets, personal details (this repo is public), network calls and anything reaching outside `/home/pi`.
- Never run pi's code, tests included, anywhere but as the `pi` user in `pi-term`, since `claude-term` has the VPS keys.
- Read and write `/home/pi` only as `pi`, never as `isaac` or root, so a link in there can't lead somewhere else.
- `pi-term rebuild` deletes the distro, so it only works for Isaac at a terminal.

## backup

`backup/wsl-backup` saves `claude-term` and `pi-term` on the desktop to `D:\wsl-backups` with restic, and `backup/README.md` has the rest. Never print or read its password, and leave `wsl-backup password` and a rebuild to Isaac at a terminal. The VPS's own backups are separate, see `docs/backups.md`.

## jellyfin

Jellyfin on the desktop's Windows for the TVs, set up from `claude-term` by `jellyfin/setup.sh`, which copies `setup.ps1` and `first-run.ps1` over and runs them there. Keep the `.ps1` files plain ASCII, since Windows PowerShell misreads anything else without a BOM. Isaac types the Jellyfin password into the Windows window, so never ask for it here.

## Claude Code config

`dotfiles/claude/` is symlinked into `~/.claude` except `settings.json`, which is a template since the live one is machine-local. The vault hooks are in `dotfiles/claude/hooks/` and `docs/vault.md` explains them.
