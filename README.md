# taproot

Everything I need to set up the places I write code. Most of my work is done by
Claude Code in a container on my VPS, which I talk to from the Claude app or
claude.ai, and my own devices only need enough on them to reach it and fix it.
The sites I run aren't here, those are in
[orchard](https://github.com/overshard/orchard).

There are three setups in here and they share the same dotfiles:

| Setup | Where it runs | What it's for |
|---|---|---|
| [`claude`](containers/claude) | Docker on my VPS | Where the work happens. It has my code, notes and backups |
| [`claude-term`](claude-term/README.md) | WSL on my desktop and laptop, Debian on my phone | A small Debian that reaches the VPS over WireGuard, for when I want a terminal or something broke |
| [`pi-term`](pi-term/README.md) | WSL on my desktop | A local AI, pi with a Qwen4 model, locked away from the VPS, my home network and Windows |

[`jellyfin`](jellyfin/README.md) is on the desktop too, but on Windows itself. It plays
my movies and shows on the TVs.

## Requirements

- `claude` needs a Debian host with Docker CE, and WireGuard to reach it.
  [docs/recovery.md](docs/recovery.md) goes from an empty VPS to everything
  running again.
- `claude-term` needs a bare Debian, plus a WireGuard config and ssh key the VPS
  knows.
- `pi-term` needs a claude-term on Windows with an NVIDIA card. It's tuned for an
  RTX 3070 with 32GB of RAM and downloads about 34GB the first time.

## Running it

`claude`, from a clone as root on the host. Rebuilding is the first line again,
and never from inside the container since that kills the shell doing it:

```sh
docker compose -f containers/claude/compose.yml up -d --build
docker exec -it claude claude    # once, then /login
```

`claude-term`, on the device. It only changes what's wrong, so it's also how I
update one after a `git pull`, and `--check` shows what it would change:

```sh
git clone https://github.com/overshard/taproot ~/taproot
~/taproot/claude-term/setup.sh
```

`pi-term`, from the desktop's claude-term, then `start-pi` inside it:

```sh
pi-term build
```

## Layout

```
taproot/
├── containers/claude/   Dockerfile, compose file and the scripts inside it
├── claude-term/         setup.sh and the scripts for reaching the VPS
├── pi-term/             setup.sh, the firewall, and pi's settings and extensions
├── backup/              restic for claude-term and pi-term on the desktop
├── jellyfin/            setup.sh for Jellyfin on the desktop's Windows
├── dotfiles/            bash, git, tmux, nvim and Claude Code's config
└── docs/                recovery, backups, alerts, the firewall and my notes vault
```

## Things that will bite you

- This is set up for me, so the names, addresses and user IDs are mine. Read a
  `setup.sh` before running it and take the parts you want.
- The backups can't be opened without their password and it can't be recovered,
  so keep it somewhere that isn't the VPS, see [docs/backups.md](docs/backups.md).
- Docker needs `sudo` in the `claude` container, since the mounted `docker.sock`
  is root's.
- Bind mounts of paths under `/home/dev` silently mount an empty directory, since
  Docker looks for them on the host. Use named volumes.
- The `dev` user is UID 1001 to match the volumes, so leave the `-u 1001` alone.
- The gitleaks pre-commit hook is off in a fresh clone. Turn it on with
  `git config core.hooksPath .githooks`, which needs `apt install gitleaks`.

## License

BSD 2-Clause. See [LICENSE.md](LICENSE.md).
