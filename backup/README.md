# wsl-backup

Saves what's worth keeping in `claude-term` and `pi-term` to `D:\wsl-backups` with
restic, so either one can be thrown away and built again. The distros are on C:, a
different SSD, so losing one drive doesn't lose both.

## Commands

As `isaac` in either distro:

| Command | What it does |
|---|---|
| `wsl-backup save` | Backs up now. It also runs daily from `start-claude`, on `stop-claude` and from `stop-pi` |
| `wsl-backup list` | The snapshots there are |
| `wsl-backup check` | Reads all of it back and looks for damage |
| `wsl-backup extract <folder>` | Puts the newest snapshot in an empty folder, to look through |
| `wsl-backup put-back <id> <path>` | Puts one file or folder back where it was |
| `wsl-backup password` | Shows the password, to save in Bitwarden |

`setup.sh` in each distro installs it and makes the repository.

## What's in it

- `claude-term` is all of home, with the vault, the ssh and WireGuard keys,
  Claude's login and sessions, and taproot with anything not pushed.
- `pi-term` is `/opt/pi-term`, which has the model and Strata, and both homes, with
  pi's memories, research, chats, extensions and Brave profile, and the Mullvad
  config.

Each distro has a `.skip` file here with what's left out, which is what `setup.sh`
installs again, caches, and the 50GB Strata makes from the model. Anything new in
home is saved unless it's added there.

It keeps the last 3 snapshots, then 7 daily, 4 weekly and 3 monthly. Files that
didn't change are only stored once, so the model is too. Nothing is saved when D:
has less than 15GB free.

## The passwords

Each distro has its own, in `~/.config/wsl-backup/password` and in Bitwarden as
`Secure Note -- WSL Backup claude-term` and `Secure Note -- WSL Backup pi-term`.
There's no way into a backup without it.

`pi` can't open the password or the backup folder, which only root can use in there.

## Building claude-term again

Make the distro as in [claude-term/README.md](../claude-term/README.md) and clone
taproot, then before running `setup.sh`:

```sh
~/taproot/backup/wsl-backup put-back
```

It asks for the password and puts home back, keys included. Then run `setup.sh`.

For `pi-term` run `pi-term rebuild` in `claude-term`, or `pi-term build` if the distro
is already gone.

## Moving it

Copy the folder, change `where`, then pull and run `setup.sh` in both distros. Copy it
first, since `setup.sh` starts an empty backup when there's nothing in the new place.
Delete the old one after `wsl-backup list` shows the snapshots in both.
