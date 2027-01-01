# CLAUDE.md

taproot is the `claude` container my VPS runs, the claude-term setup, my dotfiles and the Claude Code config. Nothing here is a site, and there's no dev server.

## Working in a worktree

Change code here in a git worktree with EnterWorktree and not in the main checkout, so sessions running at the same time don't edit the same files. They go in `.claude/worktrees/`, which is in `.gitignore`, and start from the local `main` since `worktree.baseRef` is `head`.

- Commit in the worktree, then rebase on `main`, fast-forward `main` to it, push from the main checkout and remove the worktree and its branch.
- A worktree has no ignored files like `.env`, so build and deploy from the main checkout after merging.
- Don't run a `setup.sh` without `--check` from a worktree, since it would link home to files that go away with it.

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

## leaves

My desktop, laptop and phone. `leaves/setup.sh` sets up whichever one it's on: claude-term and pi-term as containers on the desktop, claude-term as one on the laptop, and claude-term straight in the terminal on the phone. On Windows they run in one plain Debian in WSL with Docker, and Windows has the WireGuard tunnels. Each container's folder has its `Dockerfile`, `docker-compose.yml`, the command of the same name, and a `setup.sh` for its home that `leaves/setup.sh` runs in it. `shared/` has the words every `setup.sh` is written in, and installs Docker.

- Programs go in the `Dockerfile`. Settings, scripts and dotfiles go through `setup.sh` into the home volume, so they don't need a build.
- `leaves/phone` is what only the phone needs, its packages, WireGuard and keys.
- Complexity is the enemy here. Before adding a step, a file or an option, look for one to take out, and keep the devices the same unless one can't be.
- claude-term stays small. A browser, bun, uv and anything for building code belong to the Claude on the server.
- `leaves/claude-term/scripts/ask-first` decides what Claude asks about before it does it. Run `ask-first.test` after a change and add a line to it for every new case.
- Never give pi-term an ssh key, the vault, a Windows drive, a Windows program or Docker. It has no permission prompts, so what's missing is what holds it back.
- Everything under `leaves/pi-term/agent` was written by a local AI and reviewed here. When reviewing its changes, look for secrets, personal details (this repo is public), network calls and anything reaching outside `/home/pi`. Never run any of it outside the container.
- Read and write `/home/pi` only as `pi`, never as root, so a link in there can't lead somewhere else.
- `leaves/pi-term/browser/page.js` is the only part of pi's browser that faces Windows, so any change to it has to keep refusing another site's Host and Origin.

## hestia

My server at home, `ssh hestia`. `hestia/setup.sh` is everything on it, run as `isaac` there, and `hestia/README.md` has what runs and how the network goes.

- Every container uses `network_mode: host` and Docker makes no networks or firewall rules, so `hestia/nftables.conf` is the only firewall. A new service needs a line in there.
- Nothing may reach the internet except through `wg1`, so never add a way around it to the `output` chain.
- The house's DNS and the TVs depend on it, so test a change beside the running one first, and check nobody's watching before restarting Jellyfin or touching the network.
- The media is mounted read only in every container that only plays it.
- Isaac pastes the WireGuard configs at a terminal. Never read or print them.

## backup

`backup/wsl-backup` is for the old `claude-term` and `pi-term` distros and doesn't cover the containers yet. It saves them to `D:\wsl-backups` with restic, and `backup/README.md` has the rest. Never print or read its password, and leave `wsl-backup password` and a rebuild to Isaac at a terminal. The VPS's own backups are separate, see `docs/backups.md`.

## jellyfin

Jellyfin on the desktop's Windows for the TVs, set up from `claude-term` by `jellyfin/setup.sh`, which copies `setup.ps1` and `first-run.ps1` over and runs them there. Keep the `.ps1` files plain ASCII, since Windows PowerShell misreads anything else without a BOM. Isaac types the Jellyfin password into the Windows window, so never ask for it here.

## Claude Code config

`dotfiles/claude/` is symlinked into `~/.claude` except `settings.json`, which is a template since the live one is machine-local. The vault hooks are in `dotfiles/claude/hooks/` and `docs/vault.md` explains them.
