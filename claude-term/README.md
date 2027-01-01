# claude-term

This device has a claude-term, a small Debian for running Claude and reaching my
VPS. Most work happens on the VPS, through Claude remote control in the app or
on claude.ai, and this is for when something needs fixing by hand or I'd rather
use a terminal.

## Commands

| Command | When |
|---|---|
| `unlock-vps` | The VPS rebooted. Asks for the disk passphrase, which is in Bitwarden |
| `claude-vps` | Remote control is down or Claude needs a fresh `/login` |
| `ssh vps` | A shell on the VPS, then `sudo docker exec -it -u dev claude bash` for the container |
| `vault-pull` | `~/memory` is empty or old |
| `start-claude` | Desktop only. Starts Claude, or goes back to it. `Ctrl+b d` leaves it running |
| `stop-claude` | Desktop only. Stops it, waits for its chat to reach the vault, and backs up |
| `~/taproot/claude-term/setup.sh --check` | See if anything here has drifted |
| `~/taproot/claude-term/setup.sh` | Fix whatever has drifted |

## Keeping it in line

```sh
git -C ~/taproot pull --ff-only
~/taproot/claude-term/setup.sh
sudo apt-get update && sudo apt-get full-upgrade
claude update
```

That's the whole upkeep. `setup.sh` doesn't update Debian, so the third line is
what brings in security fixes. `setup.sh` itself is safe to run any time since it
only changes what's wrong. Each step in `setup.sh` is what should be true, the command that
tests it and the command that fixes it. It looks after a few packages,
WireGuard, the `vps` ssh host, the dotfiles, scripts and docs linked into home,
Claude's settings, journald and zram swap. Everything else on the system isn't
its business.

Claude runs `setup.sh --check` when a session starts here, so drift shows up
in the session. On the desktop `start-claude` runs it too, since Claude can only check
its own home there.

## Two users on the desktop

On the desktop Claude runs as its own user, `claude`, like `pi` does in
[pi-term](../pi-term/README.md). `isaac` has `sudo`, runs `setup.sh` and looks after
the keys, and has no Claude or vault of its own. `claude` has:

- No `sudo`, and it can't open `/home/isaac`.
- Its own Claude login, chats, `~/taproot` and `~/memory`, and a copy of this device's
  ssh key.
- C:, D: and Windows programs, and ssh to the VPS as `debian`.
- ssh to hestia, the home server at 192.168.7.50, and nothing else in the house.
- The internet only through Mullvad. The rules go by its user ID, 1600.

It's there to keep a mistake small and isn't a wall. Windows programs don't go
through Mullvad, `wsl.exe` can open a root shell in here, and the VPS login has
`sudo`. `pi` gets none of those.

To look in its home, use `sudo -iu claude`.

## What Claude asks about first

On the desktop Claude stops and asks before it:

- Changes anything on C:, D: or another Windows drive.
- Runs a Windows program, apart from Jellyfin's `ffprobe` on local files.
- Runs a script that names a Windows drive or program.
- Reads the logins of a program on Windows, like a browser's.
- Uses the VPS to reach the web, since that goes around Mullvad.

Reading the drives, copying from them and normal work on the VPS don't ask. The rules
are in `claude/ask-first` and `setup.sh` installs them as root, so Claude can't change
them. They catch what Claude would normally type and aren't a wall. After changing them
run `claude/ask-first.test`.

## Claude's browser

On the desktop Claude has its own Brave, which goes through Mullvad too. It starts when
Claude needs it and stops after half an hour without use, or with `stop-claude`.

Open <http://localhost:8601> in a Windows browser to watch it, sign in to something or do
a captcha. There's no password, since only this machine can open it, and `pi` is blocked
from it. Sign in to X and Reddit there once for Claude's X and Reddit skills to work.

Logins are kept in `/home/claude/.config/claude-browser` and are in the backup. Claude can
use anything that's signed in, so keep Google, banks, Bitwarden and GitHub out of it. To
start over, run `browser stop` and delete that folder as `claude`.

Brave updates with `apt`. KasmVNC, the viewer, is pinned in `setup.sh`.

## Mullvad

Everything `claude` does goes through `wg-claude`, a plain WireGuard tunnel to
Mullvad, DNS included, apart from ssh to the VPS over `wg-vps` and to hestia. When Mullvad is down
`claude` has no internet, so Claude stops too. `isaac` and `apt` don't use it.

To set it up or change servers, make a WireGuard configuration for Linux on
mullvad.net with one server and only IPv4, then run this as `isaac`, paste the file,
and press Enter and `Ctrl+D`:

```sh
(umask 077; cat > ~/.config/wireguard/wg-claude.conf)
sudo systemctl restart claude-vpn
```

Keep it in Bitwarden as `Secure Note -- Wireguard Config claude-term`. Use a
different server than `pi-term`.

## A fresh WSL distro

WSL distros share one network, so only one of them can run the tunnel. If an old
one has it, turn it off there first with
`sudo systemctl disable --now wg-quick@wg-vps`, or `wg-quick@wg0` on the laptop.

From PowerShell, and pick `isaac` when it asks for a username:

```powershell
wsl --install Debian --name claude-term
```

Then inside it, turn on `sudo` without a password, since `setup.sh` never stops
to ask for one:

```sh
echo "$USER ALL=(ALL) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/$USER
sudo apt-get update && sudo apt-get full-upgrade
```

Then carry on with the next section.

On the desktop there's a backup to put back first, see
[backup](../backup/README.md).

## After a wipe or restore

The only things here that can't be downloaded again are this device's two keys,
and they're in Bitwarden in one secure note per device:

- `Secure Note -- Claude Term Phone`
- `Secure Note -- Claude Term Desktop`
- `Secure Note -- Claude Term Laptop`

On a fresh install, clone taproot and run `setup.sh` in a terminal. It asks for
the note, so paste the whole thing.

```sh
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/overshard/taproot ~/taproot
~/taproot/claude-term/setup.sh
```

Then close the terminal and open it again, so it finds the new commands. On WSL
run `wsl --terminate claude-term` from Windows in between, which is also when the
hostname changes. Then run `vault-pull`.

An Android update can wipe the phone's terminal, and its restore only brings
back home. The keys are in home, so then `setup.sh` is all it needs and it
won't ask.

## A new device

On a bare Debian 13, either WSL or the Pixel's Linux terminal:

```sh
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/overshard/taproot ~/taproot
~/taproot/claude-term/setup.sh <this device's wg address> <vps endpoint ip> <vps wg public key>
```

It prints the public keys and the preshared key that go on the VPS, and it shows
the note to save in Bitwarden and what to name it. Then open the
terminal again like above, run `vault-pull` and it's done.

## How it's laid out

- `~/.config/wireguard/wg0.conf` is this device's WireGuard config, with its
  private key, and `/etc/wireguard/wg0.conf` is a copy of it. The desktop calls it
  `wg-vps`, since it has other tunnels too. Edit the one in
  home. The VPS is 10.77.0.1 over the tunnel.
- `~/.ssh/id_ed25519` is this device's ssh key. `setup.sh` asks to
  save both keys in Bitwarden, and asks again if either changes.
- `~/memory` is a read-only copy of the vault. Only the VPS writes to it.
- `vault-push` runs when a Claude session here compacts or ends, and sends its
  transcript to the VPS to be journaled.
- `~/CLAUDE.md` links to `~/memory/client.md`, the scripts in
  `~/.local/bin` and this README link into `~/taproot/claude-term`.

## If something's off

- `ssh vps` times out: the VPS or the tunnel is down. For the tunnel, `sudo systemctl restart wg-quick@wg0`, or `wg-quick@wg-vps` on the desktop.
- Claude says it can't connect on the desktop: `sudo systemctl restart claude-vpn`, and
  `sudo wg show wg-claude` says if Mullvad answered. If it didn't, pick another server.
- <http://localhost:8601> doesn't load: the browser isn't running. Ask Claude to start it, or
  run `sudo -iu claude browser start`. `/home/claude/.cache/claude-browser/log` says why it
  won't.
- `unlock-vps` only says `active`: it's unlocked and Docker is up.
- On WSL, systemd has to be on, `systemd=true` under `[boot]` in
  `/etc/wsl.conf` and then `wsl --shutdown` from Windows.
- Recommends are off and Debian's kernel is pinned away, since WSL and the
  phone boot their own. To install something with its recommends anyway, use
  `apt-get install --install-recommends`.
