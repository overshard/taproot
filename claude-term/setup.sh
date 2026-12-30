#!/bin/sh
#
# setup.sh
#
# Sets up a bare Debian 13 (the Pixel's Linux terminal or WSL) as a claude-term,
# a terminal to run Claude and reach the VPS from, and keeps it that way.
# Anything not in here is left alone.
#
#   claude-term/setup.sh               fix whatever has drifted
#   claude-term/setup.sh --check       only report drift, exits 1 if there is any
#   claude-term/setup.sh 10.77.0.4 203.0.113.10 abc...=
#                                 first run, with this device's wg address, the
#                                 VPS's endpoint ip and its wg public key
#
# Every step reads the same way, with ordinary commands in the quotes:
#
#   step "what should be true"
#   check 'command that succeeds if it already is'
#   fix 'command that makes it true'
#
# The fix only runs when the check fails, and never with --check. A few steps
# can't be fixed from here, so they end in by_hand with what to do instead. In a
# terminal every step is listed. From a hook only the problems are, so a healthy
# device says nothing. sudo -n means fail rather than stop and ask for a
# password.

# The claude user has no sudo, so only its home is its business.
[ "$(id -un)" != claude ] || exec "$(dirname "$0")/home.sh" "$@"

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

. "$(dirname "$0")/steps.sh"

# Everything below runs from the top of the repo, so claude-term/ and dotfiles/ are
# the ones in taproot.
cd "$(dirname "$0")/.." || exit 1
repo=$PWD

# The kernel's name gives away which device this is.
if grep -qi microsoft /proc/version; then platform=wsl
elif uname -r | grep -q android; then platform=phone
else platform=other; fi

# Only the desktop has the NVIDIA card pi-term needs, and WSL puts its tools here.
# It's also the one where Claude runs as its own user and saves itself to Windows.
desktop=
[ -x /usr/lib/wsl/lib/nvidia-smi ] && desktop=1

# What this device calls its tunnel to the VPS.
tunnel=wg0
[ -n "$desktop" ] && tunnel=wg-vps

# Its WireGuard config, which has its private key in it.
wgconf=$HOME/.config/wireguard/$tunnel.conf


# ============================================================================
# SYSTEM
#
# systemd, the timezone and how much disk the logs can use.
# ============================================================================

# WireGuard runs as a systemd service, so nothing works without it.
step "systemd is running"
check '[ -d /run/systemd/system ]'
by_hand "On WSL set systemd=true under [boot] in /etc/wsl.conf and run wsl --shutdown"

# WSL uses the Windows PC's name otherwise. It only reads the file when the distro
# starts, so the second step is the reminder to restart it.
if [ "$platform" = wsl ]; then
    step "the hostname is claude-term"
    check 'grep "^hostname=claude-term$" /etc/wsl.conf'
    fix 'printf "\n[network]\nhostname=claude-term\n" | sudo -n tee -a /etc/wsl.conf >/dev/null'

    step "the hostname is in use"
    check '[ "$(hostname)" = claude-term ]'
    by_hand "Run wsl --terminate claude-term from Windows and open it again"
fi

# Keeps times in logs and the journal in my own timezone.
step "timezone is New York"
check '[ "$(timedatectl show -p Timezone --value)" = America/New_York ]'
fix 'sudo -n timedatectl set-timezone America/New_York'

# Logs can otherwise grow to gigabytes. journald reads the file when it restarts.
step "journald is capped at 50MB"
check 'cmp claude-term/files/journald.conf /etc/systemd/journald.conf.d/50-thin-client.conf'
fix 'sudo -n install -D -m 644 claude-term/files/journald.conf /etc/systemd/journald.conf.d/50-thin-client.conf &&
     sudo -n systemctl restart systemd-journald'


# ============================================================================
# PACKAGES
#
# How apt behaves, the few packages a claude-term needs, and Claude Code.
# ============================================================================

# Recommends are how wireguard-tools once dragged a whole kernel in.
step "apt doesn't install recommends"
check 'cmp claude-term/files/apt.conf /etc/apt/apt.conf.d/99thin-client'
fix 'sudo -n install -D -m 644 claude-term/files/apt.conf /etc/apt/apt.conf.d/99thin-client'

# WSL and the phone boot their own kernel, so Debian's is only a waste there.
if [ "$platform" != other ]; then
    # A negative priority tells apt to never pick these packages.
    step "apt never installs a kernel"
    check 'cmp claude-term/files/no-kernel.pref /etc/apt/preferences.d/no-kernel'
    fix 'sudo -n install -D -m 644 claude-term/files/no-kernel.pref /etc/apt/preferences.d/no-kernel'

    # Lists the kernels that are installed, to remove any there are.
    kernels() { dpkg-query -W -f='${db:Status-Abbrev} ${Package}\n' 'linux-image-*' 2>/dev/null | awk '$1 == "ii" { print $2 }'; }
    step "no Debian kernel is installed"
    check '[ -z "$(kernels)" ]'
    fix 'sudo -n apt-get purge -y -q $(kernels)'
fi

# To add a package to every device, add it to this list. "ii" is how dpkg marks
# one that's fully installed.
for package in ca-certificates curl git jq kmod neovim nftables openssh-client tmux unzip wireguard-tools; do
    step "$package is installed"
    check 'dpkg-query -W -f="\${db:Status-Abbrev}" $package | grep "^ii"'
    fix 'sudo -n apt-get update -qq && sudo -n apt-get install -y -qq $package'
done

# ============================================================================
# SWAP
#
# Comes after the packages, since kmod is what loads zram.
# ============================================================================

# Swap goes in compressed RAM, never on the disk. A zram swap that's already on
# is left as it is, like the one the phone's image comes with. WSL distros share
# one kernel, so on the desktop the local AI's distro gets this swap too. It also
# means the swap can be another distro's and gone after a restart, so on WSL this
# one's own service has to be enabled as well.
step "zram swap is on"
check 'grep zram /proc/swaps && { [ "$platform" != wsl ] || systemctl is-enabled zram.service; }'
fix 'sudo -n install -D -m 644 claude-term/files/zram.service /etc/systemd/system/zram.service &&
     sudo -n systemctl daemon-reload && sudo -n systemctl enable --now zram.service'

# Anything but zram in /proc/swaps, after its heading line, is on the disk.
step "no swap is on the disk"
check '! tail -n +2 /proc/swaps | grep -v zram'
by_hand "On WSL set swap=0 under [wsl2] in .wslconfig and run wsl --shutdown. Elsewhere swapoff the file, take it out of /etc/fstab and delete it"


# ============================================================================
# THE TUNNEL'S NAME
#
# It was wg0 everywhere until the desktop got more than one. The keys don't change.
# ============================================================================

if [ -n "$desktop" ]; then
    old_name() { [ -f ~/.config/wireguard/wg0.conf ] || sudo -n test -f /etc/wireguard/wg0.conf; }
    rename_tunnel() {
        sudo -n systemctl disable -q --now wg-quick@wg0
        [ ! -f ~/.config/wireguard/wg0.conf ] || mv -n ~/.config/wireguard/wg0.conf "$wgconf"
        ! sudo -n test -f /etc/wireguard/wg0.conf || sudo -n mv -n /etc/wireguard/wg0.conf "/etc/wireguard/$tunnel.conf"
    }
    step "the tunnel to the VPS is named $tunnel"
    check '! old_name'
    fix 'rename_tunnel'

    step "the tunnel marks its own packets"
    check 'cmp claude-term/claude/wg-vps.conf /etc/systemd/system/wg-quick@wg-vps.service.d/mark.conf'
    fix 'sudo -n install -D -m 644 claude-term/claude/wg-vps.conf /etc/systemd/system/wg-quick@wg-vps.service.d/mark.conf &&
         sudo -n systemctl daemon-reload && sudo -n systemctl try-restart wg-quick@wg-vps'
fi


# ============================================================================
# KEYS
#
# The only two files on this device that can't be downloaded again. Both go in
# one Bitwarden secure note per device, and a fresh install asks for it back.
# ============================================================================

# The other key is in $wgconf, from further up.
sshkey=$HOME/.ssh/id_ed25519

# True when home has a WireGuard config with its private key filled in.
has_wgconf() { grep -q '^PrivateKey = .' "$wgconf" 2>/dev/null; }

# Remembers which keys were saved, as a checksum and not the keys themselves.
keys_saved=$HOME/.config/claude-term/keys-saved
keys_checksum() { cat "$wgconf" "$sshkey" | sha256sum; }
mark_saved() { mkdir -p ~/.config/claude-term && keys_checksum > "$keys_saved"; }

# The note's name, worked out from the device's WireGuard address.
note_name() {
    case $(sed -n 's/^Address = //p' "$wgconf") in
    10.77.0.3/*) echo "Secure Note -- Claude Term Phone" ;;
    10.77.0.4/*) echo "Secure Note -- Claude Term Desktop" ;;
    10.77.0.5/*) echo "Secure Note -- Claude Term Laptop" ;;
    *) echo "Secure Note -- Claude Term $(hostname)" ;;
    esac
}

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
    echo "This device has no keys yet. If it had some before, they're in Bitwarden,"
    echo "in the secure note named for it:"
    echo
    echo "    Secure Note -- Claude Term Phone"
    echo "    Secure Note -- Claude Term Desktop"
    echo "    Secure Note -- Claude Term Laptop"
    echo
    echo "Paste the whole note here and press Enter. It won't show as you paste."
    echo "For a device that never had keys, type skip and press Enter."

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
    echo "Restored the keys for $(note_name)."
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
    echo "    $(note_name)"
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
    { [ ! -f "$sshkey" ] || { ! has_wgconf && ! sudo -n test -f /etc/wireguard/$tunnel.conf; }; }; then
    if ! restore_keys && ! has_wgconf && ! sudo -n test -f /etc/wireguard/$tunnel.conf; then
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
if sudo -n test -f /etc/wireguard/$tunnel.conf; then
    # 1. /etc/wireguard has one, so copy it if home doesn't.
    step "the WireGuard config is in home"
    check 'has_wgconf'
    fix '(umask 077 && mkdir -p ~/.config/wireguard && sudo -n cat /etc/wireguard/$tunnel.conf > "$wgconf")'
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
    check 'sudo -n cmp "$wgconf" /etc/wireguard/$tunnel.conf'
    fix 'sudo -n install -d -m 700 /etc/wireguard &&
         sudo -n install -m 600 "$wgconf" /etc/wireguard/$tunnel.conf &&
         sudo -n systemctl try-restart wg-quick@$tunnel'

    # enable is for every boot, and --now starts it right away too.
    step "the tunnel is on and starts at boot"
    check 'systemctl is-enabled wg-quick@$tunnel && systemctl is-active wg-quick@$tunnel'
    fix 'sudo -n systemctl enable --now wg-quick@$tunnel'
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
# HOME
#
# Claude Code, the scripts, dotfiles and Claude's settings, which home.sh explains.
# ============================================================================

claude-term/home.sh ${check_only:+--check} || { drift=1 failed=1; }


# ============================================================================
# THE CLAUDE USER
#
# On the desktop Claude runs as its own user with no sudo, on Mullvad and the VPS
# only. The firewall goes by its user ID, which can't be 1000 or pi's 1500, since
# WSL distros share one network.
# ============================================================================

as_claude() { sudo -n -H -u claude env -C /home/claude PATH=/home/claude/.local/bin:/usr/local/bin:/usr/bin:/bin sh -c "$1"; }

# Hands over a file from my home that claude needs a copy of.
to_claude() { sudo -n install -D -o claude -g claude -m "$1" "$2" "/home/claude/$3"; }

# What the browser is made of, by checksum. To update KasmVNC change both of its lines.
brave_key='c85e85aa3d1783ffaa649ee8dbbc22af7f87192d304602d37e3018226b394788  /usr/share/keyrings/brave-browser-archive-keyring.gpg'
kasm_version=1.5.2
kasm_deb=6ed957163275088a5ce52b525f82f145014e3289699d576ce26745a4249407f8

# Downloads $2 to $got, and fails if its checksum isn't the one in $1. apt has to be
# able to read it, so the folder is open.
download() {
    got=$(mktemp -d)/${2##*/} && chmod 755 "${got%/*}" &&
        curl -fsSL -o "$got" "$2" && echo "${1%% *}  $got" | sha256sum -c
}

# Old chats keep working if their folder has the new home's name.
# The names start with a dash, so they need the ./ in front.
rename_chats='cd ~/.claude/projects && for d in ./-home-isaac*; do
    [ -d "$d" ] || continue
    new="./-home-claude${d#./-home-isaac}"
    mkdir -p "$new" && find "$d" -mindepth 1 -maxdepth 1 -exec mv -n -t "$new" {} + && rmdir "$d" || exit 1
done'
move_in() {
    sudo -n install -d -o claude -g claude -m 700 /home/claude/.claude &&
        tar cf - -C ~/.claude projects history.jsonl | as_claude 'tar xf - -C ~/.claude --no-same-owner' &&
        as_claude "$rename_chats" && as_claude 'touch ~/.claude/.moved-in'
}

if [ -n "$desktop" ]; then
    step "there's a claude user with ID 1600"
    check '[ "$(id -u claude)" = 1600 ]'
    fix 'sudo -n useradd -u 1600 -U -m -s /bin/bash claude && sudo -n passwd -q -l claude'

    step "claude has no groups or spare user IDs"
    check '[ "$(id -nG claude)" = claude ] && ! grep "^claude:" /etc/subuid /etc/subgid'
    fix 'sudo -n usermod -G "" claude && sudo -n sed -i "/^claude:/d" /etc/subuid /etc/subgid'

    step "the homes are closed to each other"
    check '[ "$(stat -c %a ~)" = 700 ] && [ "$(stat -c %a /home/claude)" = 700 ]'
    fix 'chmod 700 ~ && sudo -n chmod 700 /home/claude'

    step "claude's firewall rules are in place"
    check 'cmp claude-term/claude/firewall.nft /etc/claude-term/firewall.nft'
    fix 'sudo -n install -D -m 644 claude-term/claude/firewall.nft /etc/claude-term/firewall.nft &&
         sudo -n systemctl try-reload-or-restart claude-firewall 2>/dev/null; true'

    for script in vpn session stop ask-first; do
        step "claude's $script script is in place"
        check 'cmp claude-term/claude/$script /usr/local/lib/claude-term/$script'
        fix 'sudo -n install -D -m 755 claude-term/claude/$script /usr/local/lib/claude-term/$script'
    done

    # Owned by root, so claude can't change what it has to ask about.
    step "Claude Code has the rules for asking first"
    check 'cmp claude-term/claude/managed-settings.json /etc/claude-code/managed-settings.json'
    fix 'sudo -n install -D -m 644 claude-term/claude/managed-settings.json /etc/claude-code/managed-settings.json'

    for unit in claude-firewall claude-vpn claude-session; do
        step "$unit.service is in place"
        check 'cmp claude-term/claude/$unit.service /etc/systemd/system/$unit.service'
        fix 'sudo -n install -m 644 claude-term/claude/$unit.service /etc/systemd/system/$unit.service &&
             sudo -n systemctl daemon-reload'
    done

    step "claude's firewall is on and starts at boot"
    check 'systemctl is-enabled claude-firewall && systemctl is-active claude-firewall && sudo -n nft list chain inet claude_term only_mullvad | grep "skuid 1600"'
    fix 'sudo -n systemctl enable -q claude-firewall && sudo -n systemctl restart claude-firewall'

    step "there's a Mullvad config for claude"
    check 'grep "^PrivateKey *= *." ~/.config/wireguard/wg-claude.conf && [ "$(stat -c %a ~/.config/wireguard/wg-claude.conf)" = 600 ]'
    by_hand "claude has no internet without it. See Mullvad in the README"

    step "claude's tunnel is up and starts at boot"
    check 'systemctl is-enabled claude-vpn && systemctl is-active claude-vpn && [ -d /sys/class/net/wg-claude ]'
    fix 'sudo -n systemctl enable -q claude-vpn && sudo -n systemctl restart claude-vpn'

    step "claude comes out at Mullvad"
    check 'as_claude "curl -fsS -m 10 https://am.i.mullvad.net/connected" | grep "^You are connected"'
    fix 'sudo -n systemctl restart claude-vpn'

    for file in id_ed25519 id_ed25519.pub config; do
        step "claude has this device's ssh $file"
        check 'sudo -n cmp ~/.ssh/$file /home/claude/.ssh/$file'
        fix 'sudo -n install -d -o claude -g claude -m 700 /home/claude/.ssh && to_claude 600 ~/.ssh/$file .ssh/$file'
    done

    step "claude can reach the VPS"
    check 'as_claude "timeout 15 ssh -o BatchMode=yes vps true"'
    by_hand "The VPS or the tunnel may be down, see ~/README.md"

    step "claude has its own taproot"
    check 'as_claude "git -C ~/taproot rev-parse HEAD"'
    fix 'as_claude "git clone -q https://github.com/overshard/taproot ~/taproot"'

    step "apt trusts Brave's key"
    check 'echo "$brave_key" | sha256sum -c'
    fix 'download "$brave_key" https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg &&
         sudo -n install -m 644 "$got" /usr/share/keyrings/brave-browser-archive-keyring.gpg'

    step "apt has Brave's packages"
    check 'cmp pi-term/files/brave.list /etc/apt/sources.list.d/brave-browser-release.list'
    fix 'sudo -n install -m 644 pi-term/files/brave.list /etc/apt/sources.list.d/brave-browser-release.list'

    for package in brave-browser openbox x11-xserver-utils fonts-liberation fonts-noto-core fonts-noto-color-emoji; do
        step "$package is installed"
        check 'dpkg-query -W -f="\${db:Status-Abbrev}" $package | grep "^ii"'
        fix 'sudo -n apt-get update -qq && sudo -n apt-get install -y -qq $package'
    done

    step "KasmVNC $kasm_version is installed"
    check 'dpkg-query -W -f="\${db:Status-Abbrev} \${Version}" kasmvncserver | grep "^ii *$kasm_version"'
    fix 'download "$kasm_deb" https://github.com/kasmtech/KasmVNC/releases/download/v$kasm_version/kasmvncserver_debian_trixie_${kasm_version}_amd64.deb &&
         sudo -n apt-get install -y -qq "$got"'

    step "Brave's extras are turned off"
    check 'cmp claude-term/browser/policies.json /etc/brave/policies/managed/claude.json'
    fix 'sudo -n install -D -m 644 claude-term/browser/policies.json /etc/brave/policies/managed/claude.json'

    step "claude has the old chats"
    check 'sudo -n test -f /home/claude/.claude/.moved-in'
    fix 'move_in'

    step "claude has the vault mirror"
    check 'as_claude "git -C ~/memory rev-parse --verify HEAD"'
    fix 'as_claude "VAULT_PULL_TIMEOUT=600 ~/taproot/claude-term/vault-pull"'

    for script in start-claude stop-claude; do
        step "$script is linked into ~/.local/bin"
        check '[ ~/.local/bin/$script -ef claude-term/$script ]'
        fix 'mkdir -p ~/.local/bin && ln -sfn "$repo/claude-term/$script" ~/.local/bin/$script'
    done

    # Runs claude's own copy, so nothing it can edit is ever run as me.
    [ ! -t 1 ] || echo "claude's home:"
    as_claude "~/taproot/claude-term/home.sh ${check_only:+--check}" || { drift=1 failed=1; }
fi


# ============================================================================
# BACKUP
#
# The desktop is the only device that saves itself to Windows.
# ============================================================================

if [ -n "$desktop" ]; then
    step "wsl-backup is linked into ~/.local/bin"
    check '[ ~/.local/bin/wsl-backup -ef backup/wsl-backup ]'
    fix 'ln -sfn "$repo/backup/wsl-backup" ~/.local/bin/wsl-backup'

    step "the backup to Windows works"
    check 'backup/wsl-backup ready'
    fix 'backup/wsl-backup setup'

    step "the backup's password is saved in Bitwarden"
    check 'backup/wsl-backup saved'
    fix 'backup/wsl-backup password'
fi


# ============================================================================
# RESULT
#
# Exits 0 when all is well and 1 when something still needs attention.
# ============================================================================

# With --check any drift counts. On a real run only what couldn't be fixed does.
if [ -n "$check_only" ]; then exit "$drift"; fi
exit "$failed"
