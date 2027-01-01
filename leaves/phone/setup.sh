#!/bin/sh
#
# setup.sh
#
# What only the phone needs, since Windows and the Dockerfile handle it elsewhere:
# packages, and WireGuard to the VPS with the keys from Bitwarden. leaves/setup.sh runs
# it. Its Debian is the Pixel's own Linux terminal.

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

cd "$(dirname "$0")/../.." || exit 1
. shared/steps.sh


# ============================================================================
# SYSTEM
# ============================================================================

step "timezone is New York"
check '[ "$(timedatectl show -p Timezone --value)" = America/New_York ]'
fix 'sudo timedatectl set-timezone America/New_York'

# Logs can otherwise grow to gigabytes.
journald_conf() { printf '[Journal]\nSystemMaxUse=50M\n'; }
step "the logs stay under 50MB"
check 'same journald_conf /etc/systemd/journald.conf.d/50-thin-client.conf'
fix 'write journald_conf /etc/systemd/journald.conf.d/50-thin-client.conf && sudo systemctl restart systemd-journald'

# A recommended package once brought a whole kernel in.
apt_conf() { echo 'APT::Install-Recommends "false";'; }
step "apt only installs what it's asked to"
check 'same apt_conf /etc/apt/apt.conf.d/99thin-client'
fix 'write apt_conf /etc/apt/apt.conf.d/99thin-client'

# The same ones the Dockerfile installs, and what WireGuard needs.
packages="$(cat leaves/claude-term/files/packages) kmod nftables wireguard-tools"
step "its packages are installed"
check 'dpkg -s $packages'
fix 'sudo apt-get update -qq && sudo apt-get install -y -qq $packages'


# ============================================================================
# KEYS AND WIREGUARD
#
# The WireGuard config and ssh key are in one Bitwarden note, config first. The
# originals are in home, since that's all Android's backup brings back.
# ============================================================================

wgconf=$HOME/.config/wireguard/wg0.conf
sshkey=$HOME/.ssh/id_ed25519

have_keys() { grep -q '^PrivateKey = .' "$wgconf" && ssh-keygen -y -P "" -f "$sshkey"; }

# Claude isn't at a terminal, so it never gets to see them.
ask_for_keys() {
    [ -t 0 ] || { echo "        run leaves/setup.sh yourself in a terminal, it asks for the keys"; return 1; }
    echo "Paste the whole Bitwarden note \"Secure Note -- Claude Term Phone\", then press Enter and"
    echo "Ctrl+D. It doesn't show as you paste."
    trap 'stty echo; exit 1' INT TERM HUP
    stty -echo
    note=$(tr -d '\r')
    stty echo
    trap - INT TERM HUP
    (
        umask 077
        mkdir -p ~/.config/wireguard ~/.ssh
        printf '%s\n' "$note" | sed '/BEGIN OPENSSH/,$d' > "$wgconf"
        printf '%s\n' "$note" | sed -n '/BEGIN OPENSSH/,/END OPENSSH/p' > "$sshkey"
    )
    ssh-keygen -y -P "" -f "$sshkey" > "$sshkey.pub"
}

step "the phone has its keys"
check 'have_keys'
fix 'ask_for_keys'
or_stop

step "/etc/wireguard has the config from home"
check 'sudo cmp "$wgconf" /etc/wireguard/wg0.conf'
fix 'sudo install -D -m 600 "$wgconf" /etc/wireguard/wg0.conf && sudo systemctl try-restart wg-quick@wg0'

step "the tunnel is on and starts at boot"
check 'systemctl is-enabled wg-quick@wg0 && systemctl is-active wg-quick@wg0'
fix 'sudo systemctl enable --now wg-quick@wg0'

[ -n "$check_only" ] && exit "$drift"
exit "$failed"
