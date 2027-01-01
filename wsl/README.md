# The Debian WSL distro

One plain Debian 13 in WSL that only runs Docker. On the laptop it has
`claude-term` in it, and on the desktop `pi-term` too. There are no tunnels in
here. Windows has both, wg0 for my own devices and wg1, Mullvad, for everything
else, and whatever the containers send goes through those.

Both work the same:

| | |
| --- | --- |
| `claude-term`, `pi-term` | open it, or go back to it |
| `claude-term stop`, `pi-term stop` | stop it. pi gives the graphics card and RAM back |

Inside, `Ctrl+b d` leaves it running and `Ctrl+b c` opens a shell next to it.

## Updating

One script does all of it, Debian, the programs and both homes:

```
git -C ~/taproot pull
~/taproot/wsl/setup.sh
```

It's safe to run any time, since it only changes what's different. Programs are in
the two Dockerfiles, and Docker only builds again when one changes. Settings,
scripts and dotfiles go into each container's home, which is a volume, so a build
never touches a login, a chat or the model. What they can reach is in
`firewall.nft`.

The phone has no Docker, so it runs `claude-term/setup.sh` straight in its
terminal, with the same packages file and the same `home.sh`.

## What each one can reach

| | claude-term | pi-term |
| --- | --- | --- |
| Internet, through Windows | yes | yes |
| ssh to the VPS and hestia | yes | no |
| The rest of wg0 and the home network | no | no |
| C: and D: | yes, and it asks before a change | only `D:\Incoming` |
| Windows programs | yes, and it asks first | no |
| Graphics card | no | yes |
| Docker | no | no |

WSL starts a Windows program through a socket in `/run/WSL` and one kind of
network socket, VSOCK, that Docker blocks. claude-term gets both and pi neither.

## From nothing

In PowerShell:

```
wsl --install Debian --no-launch
wsl -d Debian -u root
```

Then in there, as root:

```
apt-get update && apt-get install -y --no-install-recommends ca-certificates git sudo
useradd -u 1000 -U -m -s /bin/bash isaac && chmod 700 /home/isaac
echo 'isaac ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/isaac && chmod 440 /etc/sudoers.d/isaac
su - isaac -c 'git clone https://github.com/overshard/taproot'
cp /home/isaac/taproot/wsl/wsl.conf /etc/wsl.conf
```

Leave it, run `wsl --terminate Debian` in PowerShell, open it again with
`wsl -d Debian` and run `~/taproot/wsl/setup.sh`. On the desktop that downloads the
model too. It prints an ssh key at the end that the VPS and hestia need, and then it
runs once more to bring the vault over.

To move it to another drive, `wsl --shutdown` and then
`wsl --manage Debian --move C:\wsl\Debian`.
