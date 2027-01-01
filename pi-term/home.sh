#!/bin/sh
#
# home.sh
#
# What lives in pi-term's volumes: the model, bun, uv, pi, Strata, and pi's settings
# and extensions. wsl/setup.sh runs it as root inside the container, and it does
# everything in /home/pi as pi. The Dockerfile has the programs pi can't change.
#
#   home.sh           fix whatever has drifted
#   home.sh --check   only report drift, exits 1 if there is any
#
# Files that are already in /opt/pi-term with the right checksum aren't downloaded.

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

[ "$(id -u)" = 0 ] && [ -f /.dockerenv ] && [ "$(id -u pi 2>/dev/null)" = 1500 ] ||
    { echo "This only runs inside the pi-term container. Run wsl/setup.sh in Debian." >&2; exit 1; }

cd "$(dirname "$0")/.." || exit 1

. claude-term/steps.sh

# Nothing after this can work without what this step wanted.
or_stop() { [ -n "$passed" ] || [ "$failed" = 0 ] || { echo "Stopping here."; exit 1; }; }

# Runs a command as pi, in its home. Everything in /home/pi is read and written
# this way and never as root, so a link pi made can't lead it anywhere.
as_pi() {
    setpriv --reuid=pi --regid=pi --clear-groups --inh-caps=-all \
        env -C /home/pi HOME=/home/pi USER=pi LOGNAME=pi sh -c "$1"
}


# ============================================================================
# BIG FILES
#
# Everything in pi-term/pins, kept in /opt/pi-term where pi can read but not
# change them. A file is hashed once, then its size and time are remembered.
# ============================================================================

store=/opt/pi-term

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
# bun, uv, pi and Strata, in pi's own home.
# ============================================================================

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
    repo_tree > /etc/pi-term/installed
}

step "pi has the reviewed AGENTS.md and extensions"
check '[ "$(repo_tree)" = "$(pi_tree)" ]'
now=$(pi_tree)
if [ -z "$passed" ] && [ -n "$now" ] && [ "$now" != "$(cat /etc/pi-term/installed 2>/dev/null)" ]; then
    by_hand "pi changed some, so they were left alone. Compare /home/pi/.pi/agent with pi-term/agent"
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

# Copies and not links, so a git pull doesn't change what pi has until this runs.
for file in bash_aliases gitconfig tmux.conf; do
    step "pi has the repo's .$file"
    check 'as_pi "cmp - ~/.$file" < dotfiles/$file'
    fix 'as_pi "cat > ~/.$file" < dotfiles/$file'
done


# ============================================================================
# RESULT
# ============================================================================

if [ -n "$check_only" ]; then exit "$drift"; fi
exit "$failed"
