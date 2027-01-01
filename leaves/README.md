# leaves

My desktop, laptop and phone. One script sets up or updates whichever one it's on, and
only changes what's wrong:

```sh
git -C ~/taproot pull
~/taproot/leaves/setup.sh
```

| | Has | Gets |
|---|---|---|
| Desktop | WSL and an NVIDIA card | `claude-term` and [`pi-term`](pi-term/README.md), in Docker |
| Laptop | WSL | `claude-term`, in Docker |
| Phone | Neither | `claude-term`, straight in its terminal |

`claude-term` is a small Claude for help with the device it's on, the VPS and hestia.
The big jobs are for the Claude on the server, which has my code and a browser. They
share a memory: `~/memory` is a read-only copy of the vault, and every chat here goes
back to be journaled.

## Commands

On the desktop and laptop, in Debian or as `wsl -d Debian claude-term` from PowerShell:

| Command | |
|---|---|
| `claude-term` | Opens it, or goes back to it. `Ctrl+b d` leaves it running and `Ctrl+b c` opens a shell |
| `claude-term stop` | Stops it |
| `pi-term`, `pi-term stop` | The same for pi, on the desktop |

On the phone it's just `claude`. Inside `claude-term`, and on the phone:

| Command | |
|---|---|
| `ssh vps`, `ssh hestia` | A shell on either one |
| `unlock-vps` | The VPS rebooted. Asks for the disk passphrase, which is in Bitwarden |
| `claude-vps` | Claude on the VPS, when remote control is down or it needs a fresh `/login` |
| `vault-pull` | `~/memory` is empty or old. It also runs when a chat starts |

## A new desktop or laptop

Windows needs WireGuard with both tunnels first. Then in PowerShell, and name the user
`isaac` when it asks:

```powershell
wsl --install Debian
```

Then in there:

```sh
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/overshard/taproot ~/taproot
~/taproot/leaves/setup.sh
```

It stops once to have you restart Debian and run it again. At the end it prints an ssh
key to add on the VPS and hestia.

## A new phone

The same three lines in the Pixel's Linux terminal. It asks for its keys, which are in
Bitwarden as `Secure Note -- Claude Term Phone`. An Android update can wipe the terminal
and its restore only brings back home, so then `leaves/setup.sh` is all it needs.

## What claude-term asks about first

It stops and asks before it changes a file on a Windows drive, runs a Windows program,
uses Docker, reads the logins of a program on Windows, or reaches the web through the
VPS. Reading and copying from the drives don't ask.

It catches what Claude would normally type and isn't a wall. Docker is as good as root
on Debian, and the VPS and hestia logins have `sudo`.

## What's in here

- `setup.sh` works out which device it's on, and `steps.sh` is the words it's written in.
- `claude-term/` and `pi-term/` each have a `Dockerfile` for the programs, a
  `docker-compose.yml` for what the container can reach, a `setup.sh` for what's in its
  home, and the command of the same name.
- `phone/` is packages, WireGuard and keys, which Windows handles on the other two.
