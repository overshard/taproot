# hestia

My server at home, an old PC with Debian on it that's always on. One script sets it up or
updates it, and only changes what's wrong:

```sh
git -C ~/taproot pull
~/taproot/hestia/setup.sh
```

Add `--check` to only see what has drifted.

| | Where | |
|---|---|---|
| Jellyfin | `http://192.168.7.50:8096` | Movies and shows for the TVs |
| Audiobookshelf | `http://192.168.7.50:13378` | Audiobooks |
| qBittorrent | `http://192.168.7.50:8080` | Downloads. They start in `Downloading` on the media drive and end up in `Completed` |
| unbound | Port 53, which the eero points the house at | DNS. It asks [orchard-dns](https://github.com/overshard/orchard) on the VPS, which blocks ads and keeps the log |

They're containers in `docker-compose.yml`, and what they remember is in Docker volumes.
Nothing updates them by itself, so to update one, change its version there and run
`setup.sh`. Debian's own security updates install themselves.

## Network

| | Carries | While it's down |
|---|---|---|
| `wg0` | My own devices, through the VPS | The house's DNS still works, without the blocking |
| `wg1` | Everything else, through Mullvad | hestia has no internet. The TVs and the house's DNS still work |

`nftables.conf` is the whole firewall, in and out. Docker adds no rules or networks of its
own, so the containers go by it too.

## From nothing

Install Debian 13 with a user named `isaac` who has `sudo` without a password, name it
`hestia` and give it `192.168.7.50` in the eero app. Mount the media drive at
`/mnt/media-internal` in `/etc/fstab`, with `nofail`. `sudo tune2fs -m 2` on it keeps
20GB free, since a full SSD is slow. Then:

```sh
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/overshard/taproot ~/taproot
~/taproot/hestia/setup.sh
```

It asks for its two WireGuard configs, which are in Bitwarden. Jellyfin and Audiobookshelf
ask for a login the first time you open them, and qBittorrent's first one is in
`sudo docker logs qbittorrent`.
