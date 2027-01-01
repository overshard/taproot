# claude-term

A small Claude on my phone, laptop and desktop, for help with the device it's on, the
VPS and hestia. The big jobs are for the Claude on the server, which has my code, a
browser and everything else. It shares that one's memory: `~/memory` is a read-only
copy of the vault, and every chat here goes back to be journaled.

On the desktop and laptop it's a container in Debian, see
[taproot's README](../../README.md). The phone has no Docker, so it runs straight in the
Pixel's Linux terminal.

## Commands

| Command | |
|---|---|
| `claude-term` | In Debian, opens it or goes back to it. `Ctrl+b d` leaves it running and `Ctrl+b c` opens a shell. On the phone it's `claude` |
| `claude-term stop` | In Debian, stops it |
| `ssh vps`, `ssh hestia` | A shell on either one |
| `unlock-vps` | The VPS rebooted. Asks for the disk passphrase, which is in Bitwarden |
| `claude-vps` | Claude on the VPS, when remote control is down or it needs a fresh `/login` |
| `vault-pull` | `~/memory` is empty or old. It also runs when a chat starts |

## What's in here

- `Dockerfile` and `docker-compose.yml` are the container: its programs, and what of
  Windows it gets.
- `setup.sh` is its home: Claude Code, settings, links and dotfiles.
- `scripts/` is the commands above, the hooks that move the vault and chats, and
  `ask-first` and `guard-bash`, which check what Claude does before it does it.
- `files/` is what gets installed: settings, the ssh hosts and the package list.

`../phone/` is the system, WireGuard and keys, which only the phone needs.

## What Claude asks about first

It stops and asks before it changes a file on a Windows drive, runs a Windows program,
uses Docker, reads the logins of a program on Windows, or reaches the web through the
VPS. Reading and copying from the drives don't ask.

`ask-first` decides, and the Dockerfile installs it as root so Claude can't change it.
It catches what Claude would normally type and isn't a wall. Docker is as good as root
on Debian, and the VPS and hestia logins have `sudo`. After a change run
`scripts/ask-first.test`.

## The phone

```sh
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/overshard/taproot ~/taproot
~/taproot/leaves/setup.sh
```

It asks for its two keys, which are in Bitwarden as `Secure Note -- Claude Term Phone`.
Open the terminal again and run `vault-pull`. To update it later, `git -C ~/taproot
pull`, `~/taproot/leaves/setup.sh`, and `sudo apt-get update && sudo apt-get full-upgrade`.

An Android update can wipe the terminal and its restore only brings back home. The keys
are in home, so then `leaves/setup.sh` is all it needs.
