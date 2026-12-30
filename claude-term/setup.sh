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

# drift is 1 once anything was wrong, failed is 1 once something couldn't be
# fixed.
drift=0 failed=0

# step only remembers the name, for the lines after it to print.
step() { name=$1; }

# check runs its command, and remembers it and if it passed. eval is what runs
# text as a command, and [ -t 1 ] means only say ok in a terminal.
check() {
    test=$1
    if eval "$1" >/dev/null 2>&1; then
        passed=1
        [ -t 1 ] && echo "ok      $name"
    else
        passed=
    fi
}

# fix does nothing if the check passed. Otherwise it runs its command, or with
# --check only says what's wrong. The check runs again afterwards, since an
# installer that couldn't be downloaded still looks like it worked.
fix() {
    [ -n "$passed" ] && return
    if [ -n "$check_only" ]; then
        echo "drift   should be: $name"
        drift=1
    else
        echo "fixing  $name"
        eval "$1" && eval "$test" >/dev/null 2>&1 || { echo "failed  $name"; failed=1; }
    fi
}

# by_hand also does nothing if the check passed. Otherwise it says what to do.
by_hand() {
    [ -n "$passed" ] && return
    echo "wrong   should be: $name. $1"
    drift=1 failed=1
}

# Everything below runs from the top of the repo, so claude-term/ and dotfiles/ are
# the ones in taproot.
cd "$(dirname "$0")/.." || exit 1
repo=$PWD

# The kernel's name gives away which device this is.
if grep -qi microsoft /proc/version; then platform=wsl
elif uname -r | grep -q android; then platform=phone
else platform=other; fi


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

# Anthropic's own installer, which puts it in ~/.local/bin.
step "Claude Code is installed"
check 'command -v claude || [ -x ~/.local/bin/claude ]'
fix 'curl -fsSL https://claude.ai/install.sh | bash'

# For scripts, bun runs JavaScript and uv runs Python. Their own installers put
# them in ~/.local/bin too, and the settings in front of bash and sh stop them
# from adding lines to ~/.bashrc. bun's needs unzip and leaves out bunx.
step "bun is installed"
check '[ -x ~/.local/bin/bun ] && [ -x ~/.local/bin/bunx ]'
fix 'curl -fsSL https://bun.sh/install | SHELL=/bin/sh BUN_INSTALL="$HOME/.local" bash &&
     ln -sf bun ~/.local/bin/bunx'

step "uv is installed"
check '[ -x ~/.local/bin/uv ]'
fix 'curl -fsSL https://astral.sh/uv/install.sh | UV_INSTALL_DIR="$HOME/.local/bin" UV_NO_MODIFY_PATH=1 sh'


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
# KEYS
#
# The only two files on this device that can't be downloaded again. Both go in
# one Bitwarden secure note per device, and a fresh install asks for it back.
# ============================================================================

# This device's WireGuard config, which has its private key in it, and ssh key.
wgconf=$HOME/.config/wireguard/wg0.conf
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
# LINKS IN HOME
#
# The scripts and docs are links into taproot, so a git pull updates them.
# ============================================================================

# -ef is true when both names lead to the same file.
for script in claude-vps unlock-vps vault-pull vault-push; do
    step "$script is linked into ~/.local/bin"
    check '[ ~/.local/bin/$script -ef claude-term/$script ]'
    fix 'mkdir -p ~/.local/bin && ln -sfn "$repo/claude-term/$script" ~/.local/bin/$script'
done

# Only the desktop has the NVIDIA card pi-term needs, and WSL puts its tools here.
if [ -x /usr/lib/wsl/lib/nvidia-smi ]; then
    step "pi-term is linked into ~/.local/bin"
    check '[ ~/.local/bin/pi-term -ef pi-term/pi-term ]'
    fix 'ln -sfn "$repo/pi-term/pi-term" ~/.local/bin/pi-term'

    # The desktop is the only device that saves itself to Windows.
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

# --backup keeps whatever was there before as <name>.before-client.
step "~/README.md links to taproot"
check '[ ~/README.md -ef claude-term/README.md ]'
fix 'ln -sfn --backup=simple --suffix=.before-client "$repo/claude-term/README.md" ~/README.md'

# This lives in the vault mirror, so an edit on the VPS reaches every device.
step "~/CLAUDE.md links to the vault"
check '[ "$(readlink ~/CLAUDE.md)" = memory/client.md ]'
fix 'ln -sfn --backup=simple --suffix=.before-client memory/client.md ~/CLAUDE.md'


# ============================================================================
# DOTFILES
#
# Links into taproot too, so an edit there reaches every device after a git pull.
# ============================================================================

# Each of these goes in home with a dot in front, like ~/.tmux.conf.
for file in bash_aliases gitconfig tmux.conf; do
    step "~/.$file links to taproot"
    check '[ ~/.$file -ef dotfiles/$file ]'
    fix 'ln -sfn --backup=simple --suffix=.before-client "$repo/dotfiles/$file" ~/.$file'
done

step "the nvim config links to taproot"
check '[ ~/.config/nvim/init.lua -ef dotfiles/nvim/init.lua ]'
fix 'mkdir -p ~/.config/nvim &&
     ln -sfn --backup=simple --suffix=.before-client "$repo/dotfiles/nvim/init.lua" ~/.config/nvim/init.lua'

# The file tree on F2 and F3. nvim loads anything in this folder by itself, so
# there's no plugin manager. It's pinned to v1.18.0 by its commit. To update it,
# change both.
nvim_tree=$HOME/.local/share/nvim/site/pack/taproot/start/nvim-tree.lua
step "nvim has its file tree"
check '[ "$(git -C "$nvim_tree" rev-parse HEAD)" = 531b807b8f0d6f75016a0ee1e0cd5ce2086e9d95 ]'
fix 'rm -rf "$nvim_tree" &&
     git -c advice.detachedHead=false clone -q --depth 1 --branch v1.18.0 https://github.com/nvim-tree/nvim-tree.lua "$nvim_tree"'


# ============================================================================
# CLAUDE'S SETTINGS
#
# The model, permissions, status line and hooks every device shares. Settings
# that are only on this device are kept.
# ============================================================================

# Prints a JSON file, or an empty object when it's missing or empty.
json() { if [ -s "$1" ]; then cat "$1"; else echo '{}'; fi; }

# Prints this device's settings with the repo's laid over them. A list in the
# repo's replaces the device's whole list.
merged_settings() {
    { json ~/.claude/settings.json; cat claude-term/claude-settings.json; } |
        jq -S -s '.[0] * .[1]'
}

# If laying them over changes nothing, they're already there. The fix writes a
# temporary file first, so a failure can't leave the settings half written.
step "Claude has the repo's settings"
check 'jq -e . ~/.claude/settings.json && [ "$(merged_settings)" = "$(jq -S . ~/.claude/settings.json)" ]'
fix 'mkdir -p ~/.claude && merged_settings > ~/.claude/settings.json.tmp &&
     mv ~/.claude/settings.json.tmp ~/.claude/settings.json'

# This one setting only works from ~/.claude.json, which Claude keeps its own
# state in, so the fix changes that one line and keeps the rest.
step "claude opens in the agents view"
check '[ "$(jq .defaultToAgentsView ~/.claude.json)" = true ]'
fix '(umask 077 && json ~/.claude.json |
     jq ".defaultToAgentsView = true" > ~/.claude.json.tmp && mv ~/.claude.json.tmp ~/.claude.json)'

# Claude asks to trust home every time, since it never saves a yes there, but it
# does keep one set by hand. It also asks once for each repo it makes a worktree
# in, which no permission rule turns off, so this one is trusted too. Other repos
# still ask on their own.
for folder in "$HOME" "$repo"; do
    step "Claude trusts $folder"
    check 'jq -e --arg folder "$folder" ".projects[\$folder].hasTrustDialogAccepted" ~/.claude.json'
    fix '(umask 077 && json ~/.claude.json |
         jq --arg folder "$folder" ".projects[\$folder].hasTrustDialogAccepted = true" > ~/.claude.json.tmp &&
         mv ~/.claude.json.tmp ~/.claude.json)'
done


# ============================================================================
# THE VAULT AND TAPROOT
#
# Only checked, never changed. Pulling taproot is left to a person, since this
# script is running out of it.
# ============================================================================

# The read-only copy of the vault. One that was cut off has no commit yet.
step "the vault mirror is at ~/memory"
check 'git -C ~/memory rev-parse --verify HEAD'
by_hand "Run vault-pull once ssh vps works"

# Clients never commit, so an edit here is a mistake or something unfinished.
step "taproot has no local changes"
check '[ -z "$(git status --porcelain -uno 2>&1)" ]'
by_hand "See git -C $repo status"

# Counts the commits GitHub has and this device doesn't. Skipped when GitHub
# can't be reached.
if timeout 10 git fetch -q 2>/dev/null; then
    step "taproot is up to date"
    check '[ "$(git rev-list --count HEAD..@{u} || echo 0)" = 0 ]'
    by_hand "Run git -C $repo pull --ff-only and then setup.sh"
fi


# ============================================================================
# RESULT
#
# Exits 0 when all is well and 1 when something still needs attention.
# ============================================================================

# With --check any drift counts. On a real run only what couldn't be fixed does.
if [ -n "$check_only" ]; then exit "$drift"; fi
exit "$failed"
