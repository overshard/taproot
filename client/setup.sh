#!/bin/sh
#
# setup.sh
#
# Sets up a bare Debian 13 (the Pixel's Linux terminal or WSL) as a thin client
# for the VPS and keeps it that way. It only looks after what the client needs,
# the packages in client/packages, WireGuard, the vps ssh host, the scripts,
# Claude's settings, journald and swap, and leaves the rest of the system alone.
# Every step checks first and only changes what's wrong, so run it any time.
#
#   client/setup.sh               fix whatever has drifted
#   client/setup.sh --check       only report drift, exits 1 if there is any
#   client/setup.sh 10.77.0.4 203.0.113.10 abc...=
#                                 first run, with this device's wg address, the
#                                 VPS's endpoint ip and its wg public key

set -u

check=
[ "${1:-}" = --check ] && check=1 && shift
case $# in
0) addr= ;;
3) addr=$1 endpoint=$2 vpskey=$3 ;;
*) grep '^#  ' "$0" | sed 's/^# *//' >&2; exit 2 ;;
esac

here=$(cd "$(dirname "$0")" && pwd)
root=$(dirname "$here")
# The phone's backup restores home and nothing else, so the device's WireGuard
# config lives here and /etc/wireguard is a copy of it.
wgconf=$HOME/.config/wireguard/wg0.conf
drift=0 failed=0

if grep -qi microsoft /proc/version; then platform=wsl
elif uname -r | grep -q android; then platform=android
else platform=other; fi

# needs prints what's wrong, and returns true when the caller should fix it.
needs() {
    drift=1
    if [ -n "$check" ]; then echo "drift: $1"; return 1; fi
    echo "fixing: $1"
}
# wrong is for things this script can't fix by itself.
wrong() {
    echo "wrong: $1"
    drift=1 failed=1
}
failed() {
    echo "failed: $1"
    failed=1
}
# put writes a root owned file when its content differs, and returns true when
# it wrote one.
put() {
    printf '%s\n' "$2" | sudo -n cmp -s - "$1" && return 1
    needs "$1 is out of date" || return 1
    sudo -n install -d "$(dirname "$1")"
    printf '%s\n' "$2" | sudo -n tee "$1" >/dev/null
}
# link makes $2 a symlink to $1, keeping a real file that was there as
# $2.before-client unless $3 says it can go.
link() {
    [ -L "$2" ] && [ "$(readlink "$2")" = "$1" ] && return
    needs "$2 should link to $1" || return
    if [ -e "$2" ] && [ ! -L "$2" ] && [ "${3:-}" != replace ]; then
        mv "$2" "$2.before-client"
    fi
    ln -sfn "$1" "$2"
}

if [ ! -d /run/systemd/system ]; then
    wrong "systemd isn't running, on WSL set systemd=true under [boot] in /etc/wsl.conf and run wsl --shutdown"
fi

# Recommends are off so nothing drags in more than asked for, which is how
# wireguard-tools brought a kernel back. WSL and the phone boot their own
# kernel, so Debian's is pinned away there and purged if it got in.
put /etc/apt/apt.conf.d/99thin-client 'APT::Install-Recommends "false";'
if [ "$platform" != other ]; then
    put /etc/apt/preferences.d/no-kernel "Package: linux-image-*
Pin: release *
Pin-Priority: -1"
    kernels=$(dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' 'linux-image-*' 2>/dev/null | awk '$1 == "ii" { print $2 }' | xargs)
    if [ -n "$kernels" ] && needs "a kernel is installed that never boots here: $kernels"; then
        sudo -n apt-get purge -y -q $kernels || failed "purging $kernels"
    fi
fi

missing=
for p in $(sed 's/#.*//' "$here/packages"); do
    dpkg-query -W -f='${db:Status-Abbrev}' "$p" 2>/dev/null | grep -q '^ii' || missing="$missing $p"
done
if [ -n "$missing" ] && needs "packages missing:$missing"; then
    { sudo -n apt-get update -qq && sudo -n apt-get install -y -qq $missing; } || failed "installing$missing"
fi

if [ "$(timedatectl show -p Timezone --value 2>/dev/null)" != America/New_York ] && needs "timezone isn't America/New_York"; then
    sudo -n timedatectl set-timezone America/New_York || failed "setting the timezone"
fi

if put /etc/systemd/journald.conf.d/50-thin-client.conf "[Journal]
SystemMaxUse=50M"; then
    sudo -n systemctl restart systemd-journald
fi

# The phone has little RAM behind zram, so it gets a 2GB swapfile used after
# zram. WSL manages its own swap from .wslconfig.
if [ "$platform" != wsl ]; then
    if [ ! -f /swapfile ] && needs "no /swapfile"; then
        sudo -n fallocate -l 2G /swapfile && sudo -n chmod 600 /swapfile && sudo -n mkswap -q /swapfile || failed "making /swapfile"
    fi
    if ! grep -q '^/swapfile ' /etc/fstab && needs "/swapfile isn't in /etc/fstab"; then
        echo '/swapfile none swap sw,pri=10 0 0' | sudo -n tee -a /etc/fstab >/dev/null
    fi
    if [ -f /swapfile ] && ! grep -q '^/swapfile ' /proc/swaps && needs "/swapfile isn't on"; then
        sudo -n swapon -p 10 /swapfile || failed "turning on /swapfile"
    fi
fi

# The path from home only carries 1280 byte packets, so the tunnel's MTU is
# 1220 to leave room for WireGuard's own header.
if [ ! -f "$wgconf" ]; then
    if sudo -n test -f /etc/wireguard/wg0.conf; then
        if needs "$wgconf is missing, copying it from /etc/wireguard"; then
            install -d -m 700 "$(dirname "$wgconf")"
            (umask 077 && sudo -n cat /etc/wireguard/wg0.conf > "$wgconf")
        fi
    elif [ -n "$addr" ]; then
        if needs "no WireGuard config, making one"; then
            install -d -m 700 "$(dirname "$wgconf")"
            (umask 077 && printf '[Interface]\nAddress = %s/32\nPrivateKey = %s\nMTU = 1220\n\n[Peer]\nPublicKey = %s\nPresharedKey = %s\nEndpoint = %s:51820\nAllowedIPs = 10.77.0.1/32\nPersistentKeepalive = 25\n' \
                "$addr" "$(wg genkey)" "$vpskey" "$(wg genpsk)" "$endpoint" > "$wgconf")
        fi
    else
        wrong "no WireGuard config, run setup.sh with this device's wg address, the VPS endpoint ip and its wg public key"
    fi
fi
if [ -f "$wgconf" ]; then
    if ! sudo -n cmp -s "$wgconf" /etc/wireguard/wg0.conf && needs "/etc/wireguard/wg0.conf doesn't match $wgconf"; then
        sudo -n install -d -m 700 /etc/wireguard
        sudo -n install -m 600 "$wgconf" /etc/wireguard/wg0.conf
        systemctl is-active -q wg-quick@wg0 && sudo -n systemctl restart wg-quick@wg0
    fi
    if ! { systemctl is-enabled -q wg-quick@wg0 && systemctl is-active -q wg-quick@wg0; } && needs "wg-quick@wg0 isn't enabled and running"; then
        sudo -n systemctl enable --now wg-quick@wg0 || failed "starting wg-quick@wg0"
    fi
fi

mkdir -p ~/.ssh ~/.local/bin && chmod 700 ~/.ssh
if [ ! -f ~/.ssh/id_ed25519 ] && needs "no ssh key"; then
    ssh-keygen -q -t ed25519 -N '' -f ~/.ssh/id_ed25519 -C "$(hostname)"
fi
if ! grep -q '^Host vps$' ~/.ssh/config 2>/dev/null && needs "no vps host in ~/.ssh/config"; then
    printf 'Host vps\n  HostName 10.77.0.1\n  User debian\n  IdentityFile ~/.ssh/id_ed25519\n  ServerAliveInterval 60\n' >> ~/.ssh/config
    chmod 600 ~/.ssh/config
fi

for f in claude-vps unlock-vps vault-pull vault-push; do
    link "$here/$f" ~/.local/bin/$f replace
done
link "$root/dotfiles/gitconfig" ~/.gitconfig
link "$here/README.md" ~/README.md
# The client's own instructions live in the vault mirror, so editing them on
# the VPS reaches every device at its next pull.
link memory/client.md ~/CLAUDE.md
link memory/client.md ~/AGENTS.md

if ! command -v claude >/dev/null && [ ! -x ~/.local/bin/claude ] && needs "Claude Code isn't installed"; then
    curl -fsSL https://claude.ai/install.sh | bash || failed "installing Claude Code"
fi

# A hook list changed only on the device is replaced by the repo's, since jq's
# * merge replaces whole arrays.
mkdir -p ~/.claude
if [ -f ~/.claude/settings.json ]; then
    want=$(jq -S -s '.[0] * .[1]' ~/.claude/settings.json "$here/claude-settings.json")
    have=$(jq -S . ~/.claude/settings.json)
else
    want=$(jq -S . "$here/claude-settings.json") have=
fi
if [ "$want" != "$have" ] && needs "~/.claude/settings.json is missing settings from the repo"; then
    printf '%s\n' "$want" > ~/.claude/settings.json.tmp && mv ~/.claude/settings.json.tmp ~/.claude/settings.json
fi

# These can't be fixed from here, only reported.
if [ -n "$(git -C "$root" status --porcelain -uno 2>&1)" ]; then
    wrong "taproot has local changes, see git -C $root status"
fi
if timeout 10 git -C "$root" fetch -q 2>/dev/null; then
    behind=$(git -C "$root" rev-list --count HEAD..@{u} 2>/dev/null || echo 0)
    [ "$behind" -gt 0 ] && wrong "taproot is $behind commits behind, run git -C $root pull --ff-only and then setup.sh"
fi
[ -d ~/memory/.git ] || wrong "no vault mirror at ~/memory, run vault-pull once ssh vps works"
if ! timeout 15 ssh -o BatchMode=yes -o ConnectTimeout=8 vps true 2>/dev/null; then
    wrong "can't ssh vps, a new device needs its keys added on the VPS"
    # The preshared key is a secret, so it's only shown on a run by hand.
    if [ -z "$check" ] && sudo -n test -f /etc/wireguard/wg0.conf; then
        echo "  wireguard peer: $(sudo -n sed -n 's/^PrivateKey = //p' /etc/wireguard/wg0.conf | wg pubkey)"
        echo "  preshared key:  $(sudo -n sed -n 's/^PresharedKey = //p' /etc/wireguard/wg0.conf)"
    fi
    [ -f ~/.ssh/id_ed25519.pub ] && echo "  ssh key:        $(cat ~/.ssh/id_ed25519.pub)"
fi

if [ -n "$check" ]; then exit "$drift"; fi
exit "$failed"
