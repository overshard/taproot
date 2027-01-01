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
| [`claude-term`](leaves/claude-term/README.md) | Docker in WSL on my desktop and laptop, and my phone's terminal | A small Claude that helps with the device it's on, the VPS and my home server |
| [`pi-term`](leaves/pi-term/README.md) | Docker in WSL on my desktop | A local AI, pi with a Qwen4 model, with no keys, drives or Windows programs |

[`jellyfin`](jellyfin/README.md) is on the desktop too, but on Windows itself. It plays
my movies and shows on the TVs.

## Requirements

- `claude` needs a Debian host with Docker CE, and WireGuard to reach it.
  [docs/recovery.md](docs/recovery.md) goes from an empty VPS to everything
  running again.
- `claude-term` needs WSL on Windows, or a bare Debian on the phone.
- `pi-term` needs an NVIDIA card. It's tuned for an RTX 3070 with 32GB of RAM and
  downloads about 34GB the first time.

## Running it

`claude`, from a clone as root on the host. Rebuilding is the first line again,
and never from inside the container since that kills the shell doing it:

```sh
docker compose -f containers/claude/compose.yml up -d --build
docker exec -it claude claude    # once, then /login
```

My desktop, laptop and phone are the `leaves`, and one script sets up or updates
whichever one it's on. It looks at what the device has, and only changes what's wrong:

```sh
git -C ~/taproot pull
~/taproot/leaves/setup.sh
```

| | Has | Gets |
|---|---|---|
| Desktop | Docker in WSL and an NVIDIA card | `claude-term` and `pi-term`, as containers |
| Laptop | Docker in WSL | `claude-term`, as a container |
| Phone | Neither | `claude-term`, straight in its terminal |

On Windows they run in one plain Debian that has Docker and nothing else, and Windows
has the WireGuard tunnels. The phone's setup is in
[claude-term's README](leaves/claude-term/README.md#the-phone).

### A new Debian

In PowerShell:

```powershell
wsl --install Debian --no-launch
wsl -d Debian -u root
```

Then in there:

```sh
apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git sudo
useradd -u 1000 -U -m -s /bin/bash isaac
echo 'isaac ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/isaac
su - isaac -c 'git clone https://github.com/overshard/taproot'
su - isaac -c 'WSL_DISTRO_NAME=Debian taproot/leaves/setup.sh'
```

It stops to have you run `wsl --terminate Debian` in PowerShell. Open it again with
`wsl -d Debian` and run `~/taproot/leaves/setup.sh`. It prints an ssh key for the VPS and
hestia, and once they have it `leaves/setup.sh` is happy.

## Layout

```
taproot/
├── leaves/              my desktop, laptop and phone
│   ├── setup.sh         sets up whichever one it's on
│   ├── claude-term/     the small Claude on all three
│   ├── pi-term/         the local AI on the desktop
│   └── phone/           packages, WireGuard and keys, which only the phone needs
├── containers/claude/   the Claude on my VPS, where the work happens
├── dotfiles/            bash, git, tmux, nvim and Claude Code's config
├── jellyfin/            Jellyfin on the desktop's Windows
├── backup/              restic for the old claude-term and pi-term distros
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
