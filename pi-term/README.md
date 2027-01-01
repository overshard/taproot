# pi-term

A WSL distro on the desktop for playing with local AI when Claude is down, or
just for fun. It runs pi with Heretic Qwen4-35B-A3B on Strata, tuned for an RTX
3070 with 32GB of RAM. I don't trust a local model not to do something dumb, so
it's locked down, and `claude-term` looks after it.

## Commands

In `pi-term`, logged in as `isaac`:

| Command | What it does |
|---|---|
| `start-pi` | Checks for drift, then starts Strata and pi, or goes back to them. `Ctrl+b 0` is Strata and `Ctrl+b 1` is pi. `Ctrl+b d` leaves them running while a pi-term window is open |
| `stop-pi` | Stops them and frees the graphics card and RAM. Do this before gaming |
| `~/taproot/pi-term/setup.sh --check` | See if anything has drifted |
| `~/taproot/pi-term/setup.sh` | Fix whatever has drifted |

In `claude-term` on the desktop:

| Command | What it does |
|---|---|
| `pi-term` | Opens it, the same as `wsl -d pi-term` from Windows |
| `pi-term backup` | Backs it up to Windows. Also runs daily from `start-claude`, and from `stop-pi` |
| `pi-term backups` | Lists the snapshots there are |
| `pi-term restore <id> <path>` | Puts one file or folder back from a snapshot, with pi stopped |
| `pi-term build` | Makes the distro from nothing |
| `pi-term rebuild` | Backs up, deletes it and builds it again |
| `pi-term diff` | Shows what pi changed in its extensions and `AGENTS.md` |
| `pi-term pull` | Copies those changes into a taproot worktree for Claude to review |

WSL shuts the distro down soon after its last window closes, and pi with it. Close
GPU apps before `start-pi`. Windows only has about 4.5GB of RAM left while
the model is loaded.

## Two users

`isaac` has `sudo`, taproot and the dotfiles, like in `claude-term`. `pi` runs the
AI and has none of that:

- No `sudo`, and it can't open `/home/isaac`.
- No Windows drives or Windows programs, for the whole distro, apart from two.
  `E:` is at `/srv/media`, which [jellyfin](../jellyfin/README.md) plays from, and
  `D:\Incoming` is at `/srv/incoming` for unfinished downloads and pi's lists of
  what's wanted and done. pi can change and delete anything in them, so nothing
  in there should be the only copy.
- The VPS, the home network and Windows are blocked for it. The rest of the
  internet only works through Mullvad. The rules go by its user ID, 1500, since
  WSL distros share one network.
- `bun` and `uv` are its own to install things with. For `apt` it has to ask.

Never run anything from `/home/pi` as `isaac`. To run something as pi, use a new
tmux window in `start-pi` (`Ctrl+b c`), or `sudo -iu pi`.

It isn't a wall. WSL distros share a kernel, the graphics card and localhost, pi
can upload anything in its own home, and it can put text on the clipboard through
tmux, so look at what you paste.

## Mullvad

Everything `pi` does goes through a plain WireGuard tunnel to Mullvad, DNS
included. When the tunnel is down `pi` has no internet, and the model still works
since it's on localhost. `isaac`, `apt` and `claude-term` don't use it. `pi` only
gets IPv4, and it can't turn any of this off without `sudo`.

The Mullvad app can't do this. It takes over the network every distro shares, so
don't install it here.

qBittorrent is tied to the tunnel too. pi starts it with `qbittorrent-nox`, and its
page is at `http://127.0.0.1:8080` on the desktop only. It downloads to
`/srv/incoming` on the SSD and moves each torrent to `/srv/media/Incoming` when
it's done, since many at once stall the external drive. A torrent added before
that setting keeps its old folder. `setup.sh` keeps those settings and leaves the
rest to pi.

To set it up or change servers:

1. On mullvad.net, make a WireGuard configuration for Linux with one server.
2. In `pi-term`, run this, paste the file, then press Enter and `Ctrl+D`:

   ```sh
   mkdir -p ~/.config/wireguard && (umask 077; cat > ~/.config/wireguard/mullvad.conf)
   ```

3. Run `sudo systemctl restart pi-vpn`, or `setup.sh` the first time.

The file has a private key, so it isn't in the repo. `pi-term rebuild` puts it back
from the backup, and it's worth keeping in a Bitwarden secure note too. Don't put it on `D:`, where other accounts can read it.

## pi's browser

pi has its own Brave, separate from Claude's, and it goes through Mullvad like the
rest of pi. It starts when pi uses the web and stops after 5 minutes without use, or
with `stop-pi`.

Open <http://localhost:8501> in a Windows browser to watch it, sign in to something or
do a captcha. pi asks with a link when it needs that. There's no password, since only
this machine can open it.

pi can use anything that's signed in there and has no permission prompts, so only sign
in to things you'd let it have. It's in the backup, and the scripts are shared with
[Claude's](../claude-term/README.md).

## Building it

From `claude-term` it's `pi-term build`. By hand, from PowerShell:

```powershell
wsl --install Debian --name pi-term
```

Pick `isaac` as the username, then inside it:

```sh
echo "$USER ALL=(ALL) NOPASSWD: ALL" | sudo tee /etc/sudoers.d/$USER
sudo apt-get update && sudo apt-get full-upgrade && sudo apt-get install -y git
git clone https://github.com/overshard/taproot ~/taproot
~/taproot/pi-term/setup.sh
```

It stops once to have you run `wsl --terminate pi-term` from Windows, and once for
the Mullvad config. Run `setup.sh` again after each. With no backup it downloads
about 34GB, and everything comes back but the memories.

`.wslconfig` in the Windows user folder needs this under `[wsl2]`, or the model
doesn't fit:

```ini
swap=0
memory=32GB
```

## Two sessions at once

Strata answers one request at a time, so a second pi session waits for the first
one's current reply. Going between them takes a few seconds, since Strata saves
each conversation to `~/strata-data/conversation-spill` in pi's home, up to 32GB.
They stay there after a restart, and it's safe to delete with pi stopped.

Each switch writes the whole conversation, about 1.4GB at 75k tokens. That's fine
for side questions, but two big sessions going all night adds up on the SSD.

## Backups

restic saves the model, Strata, and pi's memories, research, chats, extensions and
Brave profile to `D:\wsl-backups\pi-term`, see [backup](../backup/README.md). What's
left out is in `backup/pi-term.skip`, like downloads and Strata's saved conversations.
The distro is on C:, a different SSD, so losing one drive doesn't lose both.

`pins` lists every outside file with its checksum and address. `setup.sh` won't
use one that doesn't match.

## Changing pi's extensions

pi edits its own copies in `/home/pi/.pi/agent`, and they count for it right away.
`setup.sh` won't overwrite an edit that hasn't been pulled.

1. `pi-term diff` shows the edits.
2. `pi-term pull`, from a taproot worktree, copies them in.
3. Claude reviews them, commits and pushes. Never run them in `claude-term`, it has
   the VPS keys.
4. In `pi-term`, `git -C ~/taproot pull --ff-only` and `setup.sh` put the reviewed
   version in place.

## Updating Strata or pi

Strata's version is in `pins` and pi's is in `setup.sh`. Don't use `strata update`,
since the tuning is for this version. For a new one, change every `strata/` line in
`pins` and `strata_build` in `setup.sh`, then check the speed.

## If something's off

- `start-pi` says something has drifted: run `setup.sh`. If it's only that pi changed
  its own files, it starts anyway, and `pi-term diff` in claude-term shows them.
- `start-pi` says the firewall isn't working: run `setup.sh`.
- pi has no internet: `sudo systemctl restart pi-vpn`, and `sudo wg show wg-pi` says
  if Mullvad answered. If it didn't, pick another server.
- It says large pages weren't free: `stop-pi`, then `wsl --shutdown` from Windows,
  which closes `claude-term` too.
- Strata won't start: something else is using the graphics card. The preset asks
  for 1,228 experts and leaves about 400MB of its memory free.
- pi's browser won't start: `sudo -u pi cat /home/pi/.cache/pi-browser/log` says why.
- `systemctl status pi-session` and `journalctl -u pi-session` have the rest.
