# Thin client

This device is a thin client for my VPS. The work happens there, through Claude
remote control in the app or on claude.ai, and this is for when something needs
fixing by hand.

## Commands

| Command | When |
|---|---|
| `unlock-vps` | The VPS rebooted. Asks for the disk passphrase, which is in Bitwarden |
| `claude-vps` | Remote control is down or Claude needs a fresh `/login` |
| `ssh vps` | A shell on the VPS, then `sudo docker exec -it -u dev claude bash` for the container |
| `vault-pull` | `~/memory` is empty or old |
| `~/taproot/client/setup.sh --check` | See if anything here has drifted |
| `~/taproot/client/setup.sh` | Fix whatever has drifted |

## Keeping it in line

```sh
git -C ~/taproot pull --ff-only
~/taproot/client/setup.sh
```

That's the whole upkeep, and it's safe to run any time since it only changes
what's wrong. It looks after the packages in `client/packages`, WireGuard, the
`vps` ssh host, the scripts and docs linked into home, Claude's settings,
journald and swap. Everything else on the system isn't its business.

Claude runs `setup.sh --check` when a session starts here, so drift shows up
in the session.

## After a wipe or restore

An Android update can wipe the phone's terminal, and its restore only brings
back home. Everything the device needs is in home, so after a restore:

```sh
~/taproot/client/setup.sh
```

## A new device

On a bare Debian 13, either WSL or the Pixel's Linux terminal:

```sh
sudo apt-get install -y git
git clone https://github.com/overshard/taproot ~/taproot
~/taproot/client/setup.sh <this device's wg address> <vps endpoint ip> <vps wg public key>
```

It prints this device's WireGuard and ssh keys at the end, and they go on the
VPS. Then `vault-pull` and it's done.

## How it's laid out

- `~/.config/wireguard/wg0.conf` is this device's WireGuard config, with its
  private key, and `/etc/wireguard/wg0.conf` is a copy of it. Edit the one in
  home. The VPS is 10.77.0.1 over the tunnel.
- `~/.ssh/id_ed25519` is this device's ssh key. Both keys are also in
  Bitwarden.
- `~/memory` is a read-only copy of the vault. Only the VPS writes to it.
- `vault-push` runs when a Claude session here compacts or ends, and sends its
  transcript to the VPS to be journaled.
- `~/CLAUDE.md` and `~/AGENTS.md` link to `~/memory/client.md`, the scripts in
  `~/.local/bin` and this README link into `~/taproot/client`.

## If something's off

- `ssh vps` hangs: the tunnel is down, `sudo systemctl restart wg-quick@wg0`.
- `unlock-vps` says it's already active: nothing to do.
- On WSL, systemd has to be on, `systemd=true` under `[boot]` in
  `/etc/wsl.conf` and then `wsl --shutdown` from Windows.
- Recommends are off and Debian's kernel is pinned away, since WSL and the
  phone boot their own. To install something with its recommends anyway, use
  `apt-get install --install-recommends`.
