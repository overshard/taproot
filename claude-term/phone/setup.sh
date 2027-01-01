#!/bin/sh
#
# setup.sh
#
# The system part of claude-term on my phone, which is Debian in the Pixel's Linux
# terminal: a few packages, WireGuard to the VPS, and its two keys. claude-term/setup.sh
# runs it first and then does home, so run that one.
#
#   claude-term/setup.sh               fix whatever has drifted
#   claude-term/setup.sh --check       only report drift, exits 1 if there is any
#   claude-term/setup.sh 10.77.0.3 203.0.113.10 abc...=
#                                 first run, with the phone's wg address, the
#                                 VPS's endpoint ip and its wg public key
#
# sudo -n means fail rather than stop and ask for a password.

# Stop on a misspelled variable instead of treating it as empty.
set -u


# ============================================================================
# HOW IT WORKS
#
# The arguments, the four words every step is made of, and which device this is.
# Nothing on the device is changed until SYSTEM.
# ============================================================================

# Set to 1 by --check, empty otherwise.
check_only=
[ "${1:-}" = --check ] && check_only=1 && shift

# What's left is nothing, the three first run values, or a mistake, which prints
# the usage lines from the top of this file.
case $# in
0) addr= ;;
3) addr=$1 endpoint=$2 vpskey=$3 ;;
*) grep '^#   claude-term\|^#      ' "$0" | sed 's/^# *//' >&2; exit 2 ;;
esac

# Everything below runs from the top of the repo.
cd "$(dirname "$0")/../.." || exit 1
. ./steps.sh

# Its WireGuard config, which has its private key in it.
wgconf=$HOME/.config/wireguard/wg0.conf


# ============================================================================
# SYSTEM
#
# systemd, the timezone and how much disk the logs can use.
# ============================================================================

# WireGuard runs as a systemd service, so nothing works without it.
step "systemd is running"
check '[ -d /run/systemd/system ]'
by_hand "The Pixel's terminal always has it, so something else is wrong"

# Keeps times in logs and the journal in my own timezone.
step "timezone is New York"
check '[ "$(timedatectl show -p Timezone --value)" = America/New_York ]'
fix 'sudo -n timedatectl set-timezone America/New_York'

# Logs can otherwise grow to gigabytes. journald reads the file when it restarts.
step "journald is capped at 50MB"
check 'cmp claude-term/phone/journald.conf /etc/systemd/journald.conf.d/50-thin-client.conf'
fix 'sudo -n install -D -m 644 claude-term/phone/journald.conf /etc/systemd/journald.conf.d/50-thin-client.conf &&
     sudo -n systemctl restart systemd-journald'


# ============================================================================
# PACKAGES
#
# How apt behaves, the few packages a claude-term needs, and Claude Code.
# ============================================================================

# Recommends are how wireguard-tools once dragged a whole kernel in.
step "apt doesn't install recommends"
check 'cmp claude-term/phone/apt.conf /etc/apt/apt.conf.d/99thin-client'
fix 'sudo -n install -D -m 644 claude-term/phone/apt.conf /etc/apt/apt.conf.d/99thin-client'

# The phone boots its own kernel, so Debian's is only a waste there.
# A negative priority tells apt to never pick these packages.
step "apt never installs a kernel"
check 'cmp claude-term/phone/no-kernel.pref /etc/apt/preferences.d/no-kernel'
fix 'sudo -n install -D -m 644 claude-term/phone/no-kernel.pref /etc/apt/preferences.d/no-kernel'

# Lists the kernels that are installed, to remove any there are.
kernels() { dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' 'linux-image-*' 2>/dev/null | awk '$1 == "ii" { print $2 }'; }
step "no Debian kernel is installed"
check '[ -z "$(kernels)" ]'
fix 'sudo -n apt-get purge -y -q $(kernels)'

# To add a package to every device, add it to the packages file, which the container
# is built from too. The ones here are for the system. "ii" is how dpkg marks
# one that's fully installed.
for package in $(cat claude-term/files/packages) kmod nftables wireguard-tools; do
    step "$package is installed"
    check 'dpkg-query -W -f="\${db:Status-Abbrev}" $package | grep "^ii"'
    fix 'sudo -n apt-get update -qq && sudo -n apt-get install -y -qq $package'
done

# ============================================================================
# SWAP
#
# Comes after the packages, since kmod is what loads zram.
# ============================================================================

# Swap goes in compressed RAM, never on the disk. One that's already on is left as it
# is, like the one the phone's image comes with.
step "zram swap is on"
check 'grep zram /proc/swaps'
fix 'sudo -n install -D -m 644 claude-term/phone/zram.service /etc/systemd/system/zram.service &&
     sudo -n systemctl daemon-reload && sudo -n systemctl enable --now zram.service'

# Anything but zram in /proc/swaps, after its heading line, is on the disk.
step "no swap is on the disk"
check '! tail -n +2 /proc/swaps | grep -v zram'
by_hand "swapoff the file, take it out of /etc/fstab and delete it"


# ============================================================================
# KEYS
#
# The only two files here that can't be downloaded again. Both go in one Bitwarden
# secure note, and a fresh install asks for it back.
# ============================================================================

# The other key is in $wgconf, from further up.
sshkey=$HOME/.ssh/id_ed25519

# True when home has a WireGuard config with its private key filled in.
has_wgconf() { grep -q '^PrivateKey = .' "$wgconf" 2>/dev/null; }

# Remembers which keys were saved, as a checksum and not the keys themselves.
keys_saved=$HOME/.config/claude-term/keys-saved
keys_checksum() { cat "$wgconf" "$sshkey" | sha256sum; }
mark_saved() { mkdir -p ~/.config/claude-term && keys_checksum > "$keys_saved"; }

note_name="Secure Note -- Claude Term Phone"

# True when a person is at a terminal. Claude isn't, so it never sees the keys.
at_terminal() { [ -t 0 ] && [ -t 1 ]; }

# Throws away whatever is still being pasted, until half a second goes by with
# nothing new. Anything left would go to the shell as commands once this script
# ends, which would show the keys and save them in its history.
drop_paste() { stty -echo -icanon min 0 time 5; cat >/dev/null; }

# Drops the rest of the paste, then puts the terminal back how it was.
end_paste() { drop_paste; stty "$tty"; rm -rf "$tmp"; trap - INT TERM HUP; }

# Asks for the note and puts both files back. It returns 1 if it was skipped or
# the note wasn't right, and nothing is written unless both keys are good.
restore_keys() {
    echo
    echo "This phone has no keys yet. If it had some before, they're in Bitwarden:"
    echo
    echo "    $note_name"
    echo
    echo "Paste the whole note here and press Enter. It won't show as you paste."
    echo "If it never had keys, type skip and press Enter."

    # stty -echo hides the paste, and the trap brings typing back on Ctrl+C.
    tmp=$(mktemp -d) tty=$(stty -g)
    trap 'end_paste; exit 1' INT TERM HUP
    stty -echo

    # Lines go to the WireGuard file until the ssh key begins, and it stops
    # where the ssh key ends. Blank lines before it are ignored.
    part=wg0.conf first=1
    while IFS= read -r line; do
        line=$(printf '%s' "$line" | tr -d '\r')
        if [ -n "$first" ]; then
            case $line in "") continue ;; skip) break ;; esac
        fi
        first=
        case $line in *"BEGIN OPENSSH PRIVATE KEY"*) part=id_ed25519 ;; esac
        printf '%s\n' "$line" >> "$tmp/$part"
        case $line in *"END OPENSSH PRIVATE KEY"*) break ;; esac
    done
    if [ -n "$first" ]; then end_paste; return 1; fi

    # ssh-keygen -y only works on a whole, valid key.
    chmod 600 "$tmp"/*
    if ! grep -q '^PrivateKey = .' "$tmp/wg0.conf" 2>/dev/null ||
        ! ssh-keygen -y -P "" -f "$tmp/id_ed25519" >/dev/null 2>&1; then
        echo "That note didn't have both keys in it, so nothing was changed."
        end_paste
        return 1
    fi

    # Anything already there is kept as <name>.before-client.
    mkdir -p -m 700 ~/.ssh ~/.config/wireguard
    install -m 600 --backup=simple --suffix=.before-client "$tmp/wg0.conf" "$wgconf"
    install -m 600 --backup=simple --suffix=.before-client "$tmp/id_ed25519" "$sshkey"
    ssh-keygen -y -f "$sshkey" > "$sshkey.pub"
    end_paste
    mark_saved
    echo "Restored the keys for $note_name."
}

# Clears the screen and its scrollback, so the keys don't stay on it.
clear_screen() { printf '\033[H\033[2J\033[3J'; }

# Shows the note to save and waits until it has been.
save_keys() {
    if ! has_wgconf || [ ! -f "$sshkey" ]; then
        echo "        there aren't two keys to save yet"
        return 1
    fi
    if ! at_terminal; then
        echo "        run setup.sh yourself in a terminal, not through Claude"
        return 1
    fi
    echo
    echo "Save this device's keys in Bitwarden, as a secure note named:"
    echo
    echo "    $note_name"
    echo
    echo "If that note exists, replace what's in it. Press Enter to show the keys."
    read -r answer
    trap 'clear_screen; exit 1' INT TERM HUP
    echo "-------- copy everything below this line --------"
    cat "$wgconf" "$sshkey"
    echo "-------- copy everything above this line --------"
    echo
    printf 'Type saved once it is in Bitwarden: '
    read -r answer
    clear_screen
    trap - INT TERM HUP
    [ "$answer" = saved ] && mark_saved
}

# A fresh install has no keys, so ask for them. The three first run values mean
# it's a new device, which gets new keys further down instead.
if [ -z "$check_only" ] && [ -z "$addr" ] && at_terminal &&
    { [ ! -f "$sshkey" ] || { ! has_wgconf && ! sudo -n test -f /etc/wireguard/wg0.conf; }; }; then
    if ! restore_keys && ! has_wgconf && ! sudo -n test -f /etc/wireguard/wg0.conf; then
        echo "Stopping here. Run setup.sh again to paste the note, or for a new device:"
        echo "  claude-term/setup.sh <its wg address> <vps endpoint ip> <vps wg public key>"
        exit 1
    fi
fi


# ============================================================================
# WIREGUARD
#
# The tunnel to the VPS, which is 10.77.0.1 on the other end.
# The config in home is the real one and /etc/wireguard has a copy, since the
# phone's backup only brings home back.
# ============================================================================

# The path from home only carries 1280 byte packets, so the MTU is 1220 to
# leave room for WireGuard's own header.
new_wgconf() {
    cat <<EOF
[Interface]
Address = $addr/32
PrivateKey = $(wg genkey)
MTU = 1220

[Peer]
PublicKey = $vpskey
PresharedKey = $(wg genpsk)
Endpoint = $endpoint:51820
AllowedIPs = 10.77.0.1/32
PersistentKeepalive = 25
EOF
}

# Get a config into home, one of three ways. umask 077 makes the new file
# readable by me only.
if sudo -n test -f /etc/wireguard/wg0.conf; then
    # 1. /etc/wireguard has one, so copy it if home doesn't.
    step "the WireGuard config is in home"
    check 'has_wgconf'
    fix '(umask 077 && mkdir -p ~/.config/wireguard && sudo -n cat /etc/wireguard/wg0.conf > "$wgconf")'
elif [ -n "$addr" ]; then
    # 2. A first run with the three values, so make one with new keys. Without
    # wg installed they'd come out empty.
    step "there's a WireGuard config"
    check 'has_wgconf'
    fix 'command -v wg >/dev/null && (umask 077 && mkdir -p ~/.config/wireguard && new_wgconf > "$wgconf")'
else
    # 3. Neither, so home has to have it already, like after a phone restore.
    step "there's a WireGuard config"
    check 'has_wgconf'
    by_hand "Run setup.sh in a terminal and paste this device's note from Bitwarden"
fi

# With a config in home, put it in place and start the tunnel.
if has_wgconf; then
    # Copy it to where WireGuard looks. try-restart only restarts the tunnel if
    # it was already up.
    step "/etc/wireguard has the config from home"
    check 'sudo -n cmp "$wgconf" /etc/wireguard/wg0.conf'
    fix 'sudo -n install -d -m 700 /etc/wireguard &&
         sudo -n install -m 600 "$wgconf" /etc/wireguard/wg0.conf &&
         sudo -n systemctl try-restart wg-quick@wg0'

    # enable is for every boot, and --now starts it right away too.
    step "the tunnel is on and starts at boot"
    check 'systemctl is-enabled wg-quick@wg0 && systemctl is-active wg-quick@wg0'
    fix 'sudo -n systemctl enable --now wg-quick@wg0'
fi


# ============================================================================
# SSH
#
# This device's key, and the vps name so `ssh vps` works.
# ============================================================================

# Each device has its own key, so a lost one can be cut off alone.
step "there's an ssh key"
check '[ -f ~/.ssh/id_ed25519 ]'
fix 'mkdir -p -m 700 ~/.ssh && ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/id_ed25519 -C "$(hostname)"'

# Adds the vps entry to the end and leaves any other hosts alone.
step "ssh knows the vps host"
check 'grep "^Host vps$" ~/.ssh/config'
fix 'cat claude-term/files/ssh_config >> ~/.ssh/config && chmod 600 ~/.ssh/config'

# Without this ssh hangs for minutes when the VPS is down. Devices set up before
# it was in files/ssh_config get the line added.
step "ssh gives up on the vps after 8 seconds"
check 'ssh -G vps | grep "^connecttimeout 8$"'
fix 'sed -i "/^Host vps$/a\  ConnectTimeout 8" ~/.ssh/config'

# A new device can't connect until the VPS has its keys, so a first run prints
# them. The preshared key is a secret, so it's only shown at a terminal.
step "ssh vps works"
check 'timeout 15 ssh -o BatchMode=yes -o ConnectTimeout=8 vps true'
by_hand "The VPS or the tunnel may be down, see ~/README.md. A new device needs its keys added on the VPS"
if [ -z "$passed" ] && [ -z "$check_only" ] && [ -n "$addr" ] && at_terminal; then
    echo "  wireguard peer: $(sed -n 's/^PrivateKey = //p' "$wgconf" | wg pubkey)"
    echo "  preshared key:  $(sed -n 's/^PresharedKey = //p' "$wgconf")"
    echo "  ssh key:        $(cat ~/.ssh/id_ed25519.pub)"
fi


# ============================================================================
# SAVE THE KEYS
#
# Comes after SSH so both keys exist. It asks again whenever either changes.
# ============================================================================

step "this device's keys are saved in Bitwarden"
check '[ "$(keys_checksum)" = "$(cat "$keys_saved")" ]'
fix 'save_keys'


# ============================================================================
# RESULT
#
# Exits 0 when all is well and 1 when something still needs attention.
# ============================================================================

# With --check any drift counts. On a real run only what couldn't be fixed does.
if [ -n "$check_only" ]; then exit "$drift"; fi
exit "$failed"
