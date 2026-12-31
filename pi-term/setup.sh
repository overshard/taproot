#!/bin/sh
#
# setup.sh
#
# Sets up a bare Debian 13 in WSL as pi-term, a locked down place to run a local
# AI (Qwen4 on Strata, with pi), and keeps it that way. Run it as isaac inside
# pi-term. The AI runs as its own user, pi, which has no sudo.
#
#   pi-term/setup.sh           fix whatever has drifted
#   pi-term/setup.sh --check   only report drift, exits 1 if there is any
#
# The steps read the same way as claude-term/setup.sh, which explains them:
#
#   step "what should be true"
#   check 'command that succeeds if it already is'
#   fix 'command that makes it true'
#
# Files that are already in /opt/pi-term with the right checksum aren't
# downloaded, which is how a restore from the backup works.

set -u


# ============================================================================
# HOW IT WORKS
# ============================================================================

check_only=
[ "${1:-}" = --check ] && check_only=1 && shift
[ $# = 0 ] || { grep '^#   pi-term' "$0" | sed 's/^# *//' >&2; exit 2; }

drift=0 failed=0

step() { name=$1; }

check() {
    test=$1
    if eval "$1" >/dev/null 2>&1; then
        passed=1
        [ -t 1 ] && echo "ok      $name"
    else
        passed=
    fi
}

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

by_hand() {
    [ -n "$passed" ] && return
    echo "wrong   should be: $name. $1"
    drift=1 failed=1
}

# Nothing after this can work without what this step wanted.
or_stop() { [ -n "$passed" ] || [ "$failed" = 0 ] || { echo "Stopping here."; exit 1; }; }

# Puts a file from the repo somewhere only root can write.
root_file() { sudo -n install -D -m "$1" "$2" "$3"; }

# Without these Strata replaces its engine with the newest one on its own.
strata_env="STRATA_UPDATE_FEED=/opt/pi-term/strata STRATA_UPDATE_CHECK=0 STRATA_FEED_MODELS=0"

# Runs a command as pi, in its home. Everything in /home/pi is read and written
# this way and never as isaac or root, so a link pi made can't lead them anywhere.
as_pi() {
    sudo -n -H -u pi env -C /home/pi SHELL=/bin/bash $strata_env \
        PATH=/home/pi/.local/bin:/home/pi/.bun/bin:/usr/local/bin:/usr/bin:/bin:/usr/lib/wsl/lib \
        sh -c "$1"
}

cd "$(dirname "$0")/.." || exit 1
repo=$PWD

# This changes wsl.conf and users, so it must never run in another distro.
if [ "${WSL_DISTRO_NAME:-}" != pi-term ]; then
    echo "This only runs inside the WSL distro named pi-term, and this is ${WSL_DISTRO_NAME:-not WSL}." >&2
    exit 1
fi
[ "$(id -un)" != root ] || { echo "Run this as isaac, not root." >&2; exit 1; }


# ============================================================================
# SYSTEM
# ============================================================================

step "sudo works without a password"
check 'sudo -n true'
by_hand "See the README"
or_stop

# Turns off the Windows drives and Windows programs.
step "wsl.conf keeps Windows out"
check 'cmp pi-term/files/wsl.conf /etc/wsl.conf'
fix 'root_file 644 pi-term/files/wsl.conf /etc/wsl.conf'

step "wsl.conf is in use"
check '[ "$(hostname)" = pi-term ] && ! findmnt -t 9p,drvfs,virtiofs -no TARGET | grep "^/mnt/" && [ -d /run/systemd/system ]'
by_hand "Run wsl --terminate pi-term from Windows, open it again and run setup.sh again"
or_stop

step "timezone is New York"
check '[ "$(timedatectl show -p Timezone --value)" = America/New_York ]'
fix 'sudo -n timedatectl set-timezone America/New_York'

step "journald is capped at 50MB"
check 'cmp claude-term/files/journald.conf /etc/systemd/journald.conf.d/50-pi-term.conf'
fix 'root_file 644 claude-term/files/journald.conf /etc/systemd/journald.conf.d/50-pi-term.conf &&
     sudo -n systemctl restart systemd-journald'


# ============================================================================
# PACKAGES
# ============================================================================

step "apt doesn't install recommends"
check 'cmp claude-term/files/apt.conf /etc/apt/apt.conf.d/99pi-term'
fix 'root_file 644 claude-term/files/apt.conf /etc/apt/apt.conf.d/99pi-term'

step "apt never installs a kernel"
check 'cmp claude-term/files/no-kernel.pref /etc/apt/preferences.d/no-kernel'
fix 'root_file 644 claude-term/files/no-kernel.pref /etc/apt/preferences.d/no-kernel'

# To add a package, add it to this list.
for package in ca-certificates curl fd-find ffmpeg fonts-liberation fonts-noto-color-emoji fonts-noto-core git jq less neovim nftables openbox procps python3 qbittorrent-nox ripgrep tmux tree unzip wireguard-tools x11-xserver-utils xz-utils; do
    step "$package is installed"
    check 'dpkg-query -W -f="\${db:Status-Abbrev}" $package | grep "^ii"'
    fix 'sudo -n apt-get update -qq && sudo -n apt-get install -y -qq $package'
done


# ============================================================================
# THE PI USER
#
# Its user ID is what the firewall goes by. WSL distros share one network, so it
# can't be 1000, which is isaac here and in claude-term.
# ============================================================================

step "there's a pi user with ID 1500"
check '[ "$(id -u pi)" = 1500 ]'
fix 'sudo -n useradd -u 1500 -U -m -s /bin/bash pi && sudo -n passwd -q -l pi'
or_stop

step "pi has no groups of its own to lean on"
check '[ "$(id -nG pi)" = pi ]'
fix 'sudo -n usermod -G "" pi'

# These would be more user IDs for it, and the firewall only knows the one.
step "pi has no spare user IDs"
check '! grep "^pi:" /etc/subuid /etc/subgid'
fix 'sudo -n sed -i "/^pi:/d" /etc/subuid /etc/subgid'

# isaac can look in /home/pi, which is how files come out through Explorer. pi
# can't look in /home/isaac.
step "pi can't open /home/isaac"
check '[ "$(stat -c %a ~)" = 700 ]'
fix 'chmod 700 ~'

step "isaac can read /home/pi"
check '[ "$(stat -c %a /home/pi)" = 750 ] && id -nG "$(id -un)" | grep -w pi'
fix 'sudo -n chmod 750 /home/pi && sudo -n usermod -aG pi "$(id -un)"'

# The rules are for user ID 1500 only, since they load for every distro.
step "the firewall rules are in place"
check 'cmp pi-term/files/firewall.nft /etc/pi-term/firewall.nft'
fix 'root_file 644 pi-term/files/firewall.nft /etc/pi-term/firewall.nft &&
     sudo -n systemctl try-reload-or-restart pi-firewall 2>/dev/null; true'

for unit in pi-firewall pi-vpn pi-session; do
    step "$unit.service is in place"
    check 'cmp pi-term/files/$unit.service /etc/systemd/system/$unit.service'
    fix 'root_file 644 pi-term/files/$unit.service /etc/systemd/system/$unit.service &&
         sudo -n systemctl daemon-reload'
done

step "the session script is in place"
check 'cmp pi-term/files/session /usr/local/lib/pi-term/session'
fix 'root_file 755 pi-term/files/session /usr/local/lib/pi-term/session'

step "the firewall is on and starts at boot"
check 'systemctl is-enabled pi-firewall && systemctl is-active pi-firewall && sudo -n nft list table inet pi_term | grep "skuid 1500 oifname"'
fix 'sudo -n systemctl enable -q pi-firewall && sudo -n systemctl restart pi-firewall'
or_stop


# The one whole Windows drive pi can use, see the unit. jellyfin/setup.sh looks after it.
step "srv-media.mount is in place"
check 'cmp pi-term/files/srv-media.mount /etc/systemd/system/srv-media.mount'
fix 'root_file 644 pi-term/files/srv-media.mount /etc/systemd/system/srv-media.mount &&
     sudo -n systemctl daemon-reload && sudo -n systemctl try-restart srv-media.mount'

step "E: is at /srv/media and mounts at boot"
check 'systemctl is-enabled srv-media.mount && findmnt -no FSROOT,OPTIONS /srv/media | grep "path=E:" && as_pi "[ -w /srv/media ]"'
fix 'sudo -n systemctl enable -q srv-media.mount && sudo -n systemctl restart srv-media.mount'

# The one folder on D: pi can use, see the unit. It has to exist in Windows first.
step "srv-incoming.mount is in place"
check 'cmp pi-term/files/srv-incoming.mount /etc/systemd/system/srv-incoming.mount'
fix 'root_file 644 pi-term/files/srv-incoming.mount /etc/systemd/system/srv-incoming.mount &&
     sudo -n systemctl daemon-reload && sudo -n systemctl try-restart srv-incoming.mount'

step "D:\\\\Incoming is at /srv/incoming and mounts at boot"
check 'systemctl is-enabled srv-incoming.mount && findmnt -no FSROOT,OPTIONS /srv/incoming | grep "path=D:.Incoming;" && as_pi "[ -w /srv/incoming ]"'
fix 'sudo -n systemctl enable -q srv-incoming.mount && sudo -n systemctl restart srv-incoming.mount'

step "qBittorrent only uses Mullvad, downloads to /srv/incoming and finishes in /srv/media/Incoming"
check 'as_pi "python3 - --check" < pi-term/files/qbittorrent.py'
fix 'as_pi "python3 -" < pi-term/files/qbittorrent.py'


# ============================================================================
# MULLVAD
#
# Everything pi does goes through a plain WireGuard tunnel to Mullvad, and
# firewall.nft drops whatever doesn't. Nobody else uses it. The config has a
# private key, so isaac saves it by hand and it's never in the repo.
# ============================================================================

vpnconf=$HOME/.config/wireguard/mullvad.conf

step "there's a Mullvad config only isaac can read"
check 'grep -q "^PrivateKey *= *." "$vpnconf" && [ "$(stat -c %a "$vpnconf")" = 600 ]'
by_hand "pi has no internet without it. See Mullvad in the README, then run setup.sh again"
or_stop

step "the tunnel script is in place"
check 'cmp pi-term/files/vpn /usr/local/lib/pi-term/vpn'
fix 'root_file 755 pi-term/files/vpn /usr/local/lib/pi-term/vpn &&
     sudo -n systemctl try-restart pi-vpn'

step "the tunnel is up and starts at boot"
check 'systemctl is-enabled pi-vpn && systemctl is-active pi-vpn && [ -d /sys/class/net/wg-pi ]'
fix 'sudo -n systemctl enable -q pi-vpn && sudo -n systemctl restart pi-vpn'

step "pi comes out at Mullvad"
check 'as_pi "curl -fsS -m 10 https://am.i.mullvad.net/connected" | grep "^You are connected"'
fix 'sudo -n systemctl restart pi-vpn'
or_stop


# ============================================================================
# BIG FILES
#
# Everything in pi-term/pins, kept in /opt/pi-term where pi can read but not
# change them. A file is hashed once, then its size and time are remembered.
# ============================================================================

store=/opt/pi-term

step "$store is isaac's"
check '[ -O $store ] && [ -d $store ]'
fix 'sudo -n install -d -o "$(id -un)" -g "$(id -gn)" $store'
or_stop

stamp() { echo "$sha $(stat -c '%s %Y' "$store/$file")"; }
good() { echo "$sha  $1" | sha256sum -c --status; }

# Uses the file if it's already here and right, and downloads it otherwise. A
# download that was cut off carries on from where it was.
get_file() {
    mkdir -p "$(dirname "$store/$file")"
    if ! { [ -f "$store/$file" ] && good "$store/$file"; }; then
        curl -fL --progress-bar --retry 5 -C - -o "$store/$file.part" "$url" || return 1
        if ! good "$store/$file.part"; then
            echo "        the checksum is wrong, so it was thrown away"
            rm -f "${store:?}/${file:?}.part"
            return 1
        fi
        mv "$store/$file.part" "$store/$file"
    fi
    stamp > "$store/$file.ok"
}

while read -r sha file url <&3; do
    case $sha in "#"* | "") continue ;; esac
    # Strata makes these itself, so without a backup there's nothing to get.
    [ "$url" = - ] && [ ! -f "$store/$file" ] && continue
    step "$file is here"
    check '[ "$(cat "$store/$file.ok")" = "$(stamp)" ]'
    fix 'get_file'
done 3< pi-term/pins
or_stop


# ============================================================================
# PROGRAMS
#
# Brave and its viewer for the whole distro, and bun, uv, pi and Strata in pi's own home.
# ============================================================================

step "apt trusts Brave's key"
check 'cmp $store/tools/brave-browser-archive-keyring.gpg /usr/share/keyrings/brave-browser-archive-keyring.gpg'
fix 'root_file 644 $store/tools/brave-browser-archive-keyring.gpg /usr/share/keyrings/brave-browser-archive-keyring.gpg'

step "Brave is installed"
check 'dpkg-query -W -f="\${db:Status-Abbrev}" brave-browser | grep "^ii"'
fix 'root_file 644 pi-term/files/brave.list /etc/apt/sources.list.d/brave-browser-release.list &&
     sudo -n apt-get update -qq && sudo -n apt-get install -y -qq brave-browser'

step "Brave's extras are turned off"
check 'cmp pi-term/files/brave-policy.json /etc/brave/policies/managed/pi-strip.json'
fix 'root_file 644 pi-term/files/brave-policy.json /etc/brave/policies/managed/pi-strip.json'

kasm_version=1.5.2
step "KasmVNC $kasm_version is installed"
check 'dpkg-query -W -f="\${db:Status-Abbrev} \${Version}" kasmvncserver | grep "^ii *$kasm_version"'
fix 'sudo -n apt-get install -y -qq $store/tools/kasmvncserver_debian_trixie_${kasm_version}_amd64.deb'

# The same scripts as Claude's browser in claude-term, with pi's own settings. Copies
# owned by root, since pi can't read isaac's taproot.
for script in run browser page.js; do
    step "the browser's $script is in place"
    check 'cmp claude-term/browser/$script /usr/local/lib/pi-term/browser/$script'
    fix 'root_file 755 claude-term/browser/$script /usr/local/lib/pi-term/browser/$script'
done

step "the browser's window settings are in place"
check 'cmp claude-term/browser/rc.xml /usr/local/lib/pi-term/browser/rc.xml'
fix 'root_file 644 claude-term/browser/rc.xml /usr/local/lib/pi-term/browser/rc.xml'

step "the browser is set up as pi's"
check 'cmp pi-term/files/browser-settings /usr/local/lib/pi-term/browser/settings'
fix 'root_file 644 pi-term/files/browser-settings /usr/local/lib/pi-term/browser/settings'

step "pi has bun"
check 'as_pi "[ -x ~/.bun/bin/bun ] && [ -x ~/.local/bin/node ] && [ -x ~/.local/bin/bun ]"'
fix 'as_pi "mkdir -p ~/.bun/bin ~/.local/bin ~/code && unzip -qojd ~/.bun/bin $store/tools/bun-linux-x64.zip &&
     chmod 755 ~/.bun/bin/bun && ln -sfn bun ~/.bun/bin/bunx &&
     ln -sfn ~/.bun/bin/bun ~/.local/bin/bun && ln -sfn ~/.bun/bin/bun ~/.local/bin/node"'

step "pi has uv"
check 'as_pi "[ -x ~/.local/bin/uv ]"'
fix 'as_pi "tar xzf $store/tools/uv-x86_64-unknown-linux-gnu.tar.gz -C ~/.local/bin --strip-components=1"'

pi_version=1.12.0
step "pi $pi_version is installed"
check '[ "$(as_pi "jq -r .version ~/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/package.json")" = "$pi_version" ]'
fix 'as_pi "bun add -g --ignore-scripts @earendil-works/pi-coding-agent@$pi_version" && as_pi "ln -sfn ~/.bun/bin/pi ~/.local/bin/pi"'

# pi downloads its own copies otherwise.
step "pi uses Debian's rg and fd"
check 'as_pi "[ ~/.pi/agent/bin/rg -ef /usr/bin/rg ] && [ ~/.pi/agent/bin/fd -ef /usr/bin/fdfind ]"'
fix 'as_pi "mkdir -p ~/.pi/agent/bin && ln -sfn /usr/bin/rg ~/.pi/agent/bin/rg && ln -sfn /usr/bin/fdfind ~/.pi/agent/bin/fd"'

# The same as its installer does: unpack, have Strata check that the release was
# signed by its makers, then link it. The installer itself can't use a folder.
strata_build=0.1.93
step "Strata is installed"
check 'as_pi "[ -x ~/.local/share/strata/terminal/$strata_build/bin/strata ] && [ -x ~/.local/bin/strata ]"'
fix 'as_pi "set -e; cd; mkdir -p .local/share/strata/terminal; cd .local/share/strata/terminal
     rm -rf ./incoming; mkdir incoming
     tar xzf $store/strata/strata-control-$strata_build-linux-x86_64.tar.gz -C incoming
     ./incoming/bin/strata update --check --no-engine --feed $store/strata
     mv incoming $strata_build; ln -sfn ~/.local/share/strata/terminal/$strata_build current
     ln -sfn ~/.local/share/strata/terminal/current/bin/strata ~/.local/bin/strata"'
or_stop


# ============================================================================
# PI'S SETTINGS AND EXTENSIONS
#
# AGENTS.md and the extensions are pi's to edit, and pi-term diff and pull in
# claude-term bring the edits out for review. /etc/pi-term/installed remembers
# what was put there last, which is how an edit is told from an old version.
# ============================================================================

# Lists every file that counts, with its checksum. Links are left out.
tree='find AGENTS.md extensions \( -name node_modules -o -name profile -o -name shots -o -name .git -o -name .peek-staging \) -prune \
    -o -type f ! -name state.json ! -name "registry.json*" ! -name ".ext-instance-*" -print0 2>/dev/null | LC_ALL=C sort -z | xargs -0r sha256sum'
repo_tree() { (cd pi-term/agent && eval "$tree"); }
pi_tree() { as_pi "cd ~/.pi/agent 2>/dev/null && $tree"; }

# Files that were installed before and aren't in the repo now get removed.
install_agent() {
    new=$(mktemp) || return 1
    repo_tree | cut -c67- > "$new"
    cut -c67- /etc/pi-term/installed 2>/dev/null | grep -vxFf "$new" |
        as_pi 'mkdir -p ~/.pi/agent && cd ~/.pi/agent && xargs -r -d "\n" rm -f --'
    tar cf - -C pi-term/agent -T "$new" | as_pi 'tar xf - -C ~/.pi/agent --no-same-permissions'
    rm -f "${new:?}"
    repo_tree | sudo -n tee /etc/pi-term/installed >/dev/null
}

step "pi has the reviewed AGENTS.md and extensions"
check '[ "$(repo_tree)" = "$(pi_tree)" ]'
now=$(pi_tree)
if [ -z "$passed" ] && [ -n "$now" ] && [ "$now" != "$(cat /etc/pi-term/installed 2>/dev/null)" ]; then
    by_hand "pi changed some, so they were left alone. See them with pi-term diff in claude-term"
else
    fix 'install_agent'
fi

# Laid over what's there, so what pi keeps in the same file stays.
json='f=~/.pi/agent/settings.json; { [ -s $f ] && cat $f || echo "{}"; }'
merged() { { as_pi "$json"; cat pi-term/agent/settings.json; } | jq -S -s '.[0] * .[1]'; }
step "pi has the repo's settings"
check '[ "$(merged)" = "$(as_pi "$json" | jq -S .)" ]'
fix 'merged | as_pi "cat > ~/.pi/agent/settings.json.tmp && mv ~/.pi/agent/settings.json.tmp ~/.pi/agent/settings.json"'

# Made new on every install. It only opens Strata on this machine.
step "Strata has a key"
check 'as_pi "[ -s ~/.config/strata/api-key ]"'
fix 'as_pi "umask 077; mkdir -p ~/.config/strata; head -c 24 /dev/urandom | base64 | tr +/ -_ | tr -d \"\\n\" > ~/.config/strata/api-key"'

models='jq -S --rawfile key ~/.config/strata/api-key ".providers.strata.apiKey = \$key"'
step "pi knows the model"
check '[ "$(as_pi "$models" < pi-term/agent/models.json)" = "$(as_pi "jq -S . ~/.pi/agent/models.json")" ]'
fix 'as_pi "umask 077; $models > ~/.pi/agent/models.json.tmp && mv ~/.pi/agent/models.json.tmp ~/.pi/agent/models.json" < pi-term/agent/models.json'

for extension in pi-brave pi-math pi-peek; do
    step "$extension has its packages"
    check 'as_pi "cd ~/.pi/agent/extensions/$extension && sha256sum bun.lock | cmp - node_modules/.pi-term"'
    fix 'as_pi "cd ~/.pi/agent/extensions/$extension && bun install --frozen-lockfile --ignore-scripts && sha256sum bun.lock > node_modules/.pi-term"'
done

# Turns on most of Brave's ad blocking lists, in the profile pi-brave uses. A new
# profile has to download the catalog first, so the first try can find none. Only one
# Brave can use the profile, so pi's stops first.
step "Brave has its filter lists"
check 'as_pi "[ -f ~/.pi/agent/extensions/pi-brave/profile/.lists-on ]"'
fix 'as_pi "/usr/local/lib/pi-term/browser/browser stop; cd ~/.pi/agent/extensions/pi-brave && for try in 1 2 3; do timeout 90 bun run seed-lists.ts | tee /tmp/lists; grep -q \"^rows seen: [1-9]\" /tmp/lists && touch profile/.lists-on && break; done"'

# pi gives extensions its own packages when it loads them, but a plain bun test
# only finds them through here.
step "the extensions' tests can find pi's packages"
check 'as_pi "[ ~/.pi/agent/node_modules -ef ~/.bun/install/global/node_modules ]"'
fix 'as_pi "ln -sfn ~/.bun/install/global/node_modules ~/.pi/agent/node_modules"'

# Copies and not links, since pi can't read isaac's home.
for file in bash_aliases gitconfig tmux.conf; do
    step "pi has the repo's .$file"
    check 'as_pi "cmp - ~/.$file" < dotfiles/$file'
    fix 'as_pi "cat > ~/.$file" < dotfiles/$file'
done


# ============================================================================
# THE MODEL
#
# Strata splits the model for the graphics card and saves the preset start-pi
# uses, tuned for the desktop's RTX 3070. It takes a few minutes and 21GB, and
# starts the model once to do it.
#
# pcie-frac is set because Strata otherwise times the CPU on the first request, and
# if anything else is busy right then it runs at about 60% speed until a restart.
#
# Strata only holds one conversation at a time. The conversation settings save the
# others to the SSD, so going between two pi sessions doesn't read them again. The
# RAM they get is small on purpose, since there isn't any to spare.
# ============================================================================

make_preset() {
    systemctl is-active -q pi-session && { echo "        run stop-pi first"; return 1; }
    # A copy of DFlash2 from a backup saves Strata downloading it.
    if [ -f $store/dflash2/draft_vocab.bin.ok ]; then
        as_pi "mkdir -p ~/strata-data/dflash2 && cp -n $store/dflash2/*.pack $store/dflash2/*.bin ~/strata-data/dflash2/"
    fi
    # The same large pages pi-session.service uses. They don't count towards the
    # memory cap, and without them the model hits it and starts swapping.
    sudo -n sh -c "sync; echo 3 > /proc/sys/vm/drop_caches; echo 1 > /proc/sys/vm/compact_memory; echo 8330 > /proc/sys/vm/nr_hugepages"
    sudo -n systemd-run --quiet --pipe --wait --collect --uid=pi --gid=pi --working-directory=/home/pi \
        -p LimitMEMLOCK=infinity -p MemoryHigh=10G -p NoNewPrivileges=yes -E HOME=/home/pi \
        -E PATH=/home/pi/.local/bin:/home/pi/.bun/bin:/usr/local/bin:/usr/bin:/bin:/usr/lib/wsl/lib \
        env $strata_env sh -c 'strata launch --family qwen4-35b-a3b --model ud-iq4_xs --model-path /opt/pi-term/models \
            --custom-label qwen4-heretic --data-dir ~/strata-data --feed /opt/pi-term/strata \
            --context 256k --kv int8 --vision off --drafting dflash2 --access local --port 8082 \
            --api-key "$(cat ~/.config/strata/api-key)" --set expert-cache=1228 \
            --set kv-resident=16384 --set draft-conf=0.5 --set pcie-frac=0.20 \
            --set adapt-every=2 --set adapt-swaps=192 --set adapt-decay=0.92 \
            --set conversation-cache-mib=1024 --set conversation-cache-min-free-mib=512 \
            --set conversation-spill-persist=on --set conversation-spill-idle-s=0 \
            --set STRATA_ARENA_RAM_WAIT_S=0 --set STRATA_RAM_KEEP_GIB=0 --set STRATA_RESIDENT_HEADROOM_GIB=2 \
            --save-preset qwen4-heretic --tune skip --yes --no-tui
            strata launch --stop --preset qwen4-heretic'
    sudo -n sh -c "echo 0 > /proc/sys/vm/nr_hugepages; echo 3 > /proc/sys/vm/drop_caches"
}

step "the model is ready to start"
check 'as_pi "jq -e \".extra | .[\\\"--expert-cache\\\"] == \\\"1228\\\" and .[\\\"--pcie-frac\\\"] == \\\"0.20\\\" and .[\\\"--conversation-spill-persist\\\"] == \\\"on\\\"\" ~/.config/strata/launch-presets/qwen4-heretic.json"'
fix 'make_preset'


# ============================================================================
# ISAAC'S HOME
# ============================================================================

step "wsl-backup is linked into ~/.local/bin"
check '[ ~/.local/bin/wsl-backup -ef backup/wsl-backup ]'
fix 'mkdir -p ~/.local/bin && ln -sfn "$repo/backup/wsl-backup" ~/.local/bin/wsl-backup'

step "the backup to Windows works"
check 'backup/wsl-backup ready'
fix 'backup/wsl-backup setup'

step "the backup's password is saved in Bitwarden"
check 'backup/wsl-backup saved'
fix 'backup/wsl-backup password'

for script in start-pi stop-pi; do
    step "$script is linked into ~/.local/bin"
    check '[ ~/.local/bin/$script -ef pi-term/$script ]'
    fix 'mkdir -p ~/.local/bin && ln -sfn "$repo/pi-term/$script" ~/.local/bin/$script'
done

step "~/README.md links to taproot"
check '[ ~/README.md -ef pi-term/README.md ]'
fix 'ln -sfn "$repo/pi-term/README.md" ~/README.md'

for file in bash_aliases gitconfig tmux.conf; do
    step "~/.$file links to taproot"
    check '[ ~/.$file -ef dotfiles/$file ]'
    fix 'ln -sfn "$repo/dotfiles/$file" ~/.$file'
done

step "the nvim config links to taproot"
check '[ ~/.config/nvim/init.lua -ef dotfiles/nvim/init.lua ]'
fix 'mkdir -p ~/.config/nvim && ln -sfn "$repo/dotfiles/nvim/init.lua" ~/.config/nvim/init.lua'


# ============================================================================
# RESULT
# ============================================================================

if [ -n "$check_only" ]; then exit "$drift"; fi
[ "$failed" = 0 ] && echo "pi-term is ready. Open a new terminal and type start-pi."
exit "$failed"
