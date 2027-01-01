#!/bin/sh
#
# setup.sh
#
# Sets up hestia, my server at home, and updates it after a git pull. Every step checks
# first and only changes what's wrong, see shared/steps.sh.
#
#   hestia/setup.sh           fix whatever has drifted
#   hestia/setup.sh --check   only report drift, exits 1 if there is any

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

cd "$(dirname "$0")/.." || exit 1
. shared/steps.sh

[ "$(hostname)" = hestia ] && [ "$(id -u)" = 1000 ] || { echo "Run this as isaac on hestia." >&2; exit 1; }


# ============================================================================
# NETWORK
#
# wg0 is my own devices, through the VPS. wg1 is Mullvad and carries everything else, and
# nftables.conf stops whatever tries to leave another way.
# ============================================================================

step "WireGuard and the firewall are installed"
check 'dpkg -s wireguard-tools nftables curl bind9-dnsutils'
fix 'sudo apt-get install -y -qq --no-install-recommends wireguard-tools nftables curl bind9-dnsutils'

# hestia has its own DNS, so a config's line for that goes. The mark is how the tunnels
# themselves get out, past wg1 and the firewall. wg shows it as 0xca6c.
save_wg() {
    ask_for "hestia's $wg config" | sed '/^DNS/d; /^FwMark/d; s/^\[Interface\]/&\nFwMark = 51820/' |
        sudo sh -c 'umask 077; cat > "$0"' "/etc/wireguard/$wg.conf"
}
for wg in wg0 wg1; do
    step "hestia has its $wg config"
    check 'sudo grep -q "^FwMark = 51820" /etc/wireguard/$wg.conf'
    fix save_wg
    or_stop
    step "$wg is on and starts at boot"
    check 'systemctl is-enabled wg-quick@$wg && [ "$(sudo wg show $wg fwmark)" = 0xca6c ]'
    fix 'sudo systemctl enable -q wg-quick@$wg && sudo systemctl restart wg-quick@$wg'
done

step "hestia's internet goes through Mullvad"
check 'curl -fsm 10 https://am.i.mullvad.net/connected | grep -q "You are connected"'
by_hand "See sudo wg show wg1"
or_stop

step "the firewall is hestia/nftables.conf"
check 'cmp hestia/nftables.conf /etc/nftables.conf && systemctl is-enabled nftables && sudo nft list table inet hestia'
fix 'sudo nft -c -f hestia/nftables.conf && sudo cp hestia/nftables.conf /etc/nftables.conf &&
    sudo systemctl enable -q nftables && sudo systemctl reload-or-restart nftables'

# The addresses hestia gets from eero for IPv6 can change, and the one typed into
# eero for the house's DNS can't.
dns_address() { cat <<END
[Unit]
Description=Fixed IPv6 address for the house's DNS
Wants=network-online.target
After=network-online.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/ip -6 addr replace fd1f:fe93:19d0:1::53/64 dev eno1 preferred_lft 0 valid_lft forever
ExecStop=/usr/sbin/ip -6 addr del fd1f:fe93:19d0:1::53/64 dev eno1
[Install]
WantedBy=multi-user.target
END
}
step "the house's DNS has its IPv6 address"
check 'same dns_address /etc/systemd/system/home-dns-address.service && systemctl is-enabled home-dns-address && ip -6 addr show dev eno1 | grep -q "fd1f:fe93:19d0:1::53/64"'
fix 'write dns_address /etc/systemd/system/home-dns-address.service && sudo systemctl daemon-reload && sudo systemctl enable -q --now home-dns-address'


# ============================================================================
# DOCKER
# ============================================================================

# Every container uses hestia's own network, so Docker makes none and leaves the
# firewall alone.
daemon_json() { cat <<END
{
  "bridge": "none",
  "iptables": false,
  "ip6tables": false,
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
END
}

# Debian's own driver, for Jellyfin. nvidia-persistenced keeps the card from idling hot.
driver="nvidia-kernel-dkms libcuda1 libnvcuvid1 libnvidia-encode1 nvidia-persistenced nvidia-smi"
step "the graphics card's driver is installed"
check 'dpkg -s $driver && nvidia-smi'
fix 'sudo apt-get install -y -qq --no-install-recommends linux-headers-amd64 $driver'

# The graphics card only gets its devices when something asks for them, and a
# container can't start without them. The drive comes first so Jellyfin never sees
# an empty library.
docker_start() { cat <<END
[Unit]
After=nvidia-persistenced.service mnt-media\\x2dinternal.mount
[Service]
ExecStartPre=-/usr/bin/nvidia-modprobe -c 0 -u
END
}
step "Docker starts after the graphics card and the media drive"
check 'same docker_start /etc/systemd/system/docker.service.d/hestia.conf'
fix 'write docker_start /etc/systemd/system/docker.service.d/hestia.conf && sudo systemctl daemon-reload'

. shared/docker.sh


# ============================================================================
# CONTAINERS
# ============================================================================

step "the media drive has its download folders"
check '[ -w /mnt/media-internal/Downloading ] && [ -w /mnt/media-internal/Completed ]'
fix 'mountpoint -q /mnt/media-internal && sudo install -d -o isaac -g isaac /mnt/media-internal/Downloading /mnt/media-internal/Completed'

compose="sudo docker compose --progress quiet -f hestia/docker-compose.yml"
[ -n "$check_only" ] || $compose up -d --build --remove-orphans || failed=1
for c in $($compose config --services); do
    step "$c is running"
    check '[ "$(sudo docker inspect -f "{{.State.Running}}" $c)" = true ]'
    by_hand "See docker logs $c"
done

# unbound carries on without the blocking when the VPS is down, so nothing else says so.
step "the house's DNS answers and blocks ads"
check '[ "$(dig +short @192.168.7.50 doubleclick.net)" = 0.0.0.0 ] && dig +short @192.168.7.50 example.com | grep -q .'
by_hand "See if the VPS is up, and that Hestia has 10.77.0.6 as its wg0 address on dns.bythewood.me"

[ -n "$check_only" ] && exit "$drift"
exit "$failed"
