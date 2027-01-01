#!/bin/sh
#
# setup.sh
#
# What lives in home for claude-term: Claude Code, its settings, the scripts and the
# dotfiles. On the desktop and laptop the setup.sh above this folder runs it in the
# container. The phone has no Docker, so there it's the one to run, and it starts
# with phone/setup.sh for the system and WireGuard.
#
#   claude-term/setup.sh           fix whatever has drifted
#   claude-term/setup.sh --check   only report drift, exits 1 if there is any

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

cd "$(dirname "$0")/.." || exit 1
repo=$PWD
. ./steps.sh

container=
[ -f /.dockerenv ] && container=1

if [ -z "$container" ]; then
    ! grep -qi microsoft /proc/version || { echo "On Windows claude-term is a container now, see $repo/README.md" >&2; exit 1; }
    claude-term/phone/setup.sh "$@" || { drift=1 failed=1; }
fi


# ============================================================================
# SSH
#
# The phone's key comes back with its WireGuard one, in phone/setup.sh.
# ============================================================================

if [ -n "$container" ]; then
    step "there's an ssh key"
    check '[ -f ~/.ssh/id_ed25519 ]'
    fix 'mkdir -p -m 700 ~/.ssh && ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/id_ed25519 -C "$(hostname)"'

    step "ssh knows the VPS and hestia"
    check 'cmp claude-term/files/ssh_config ~/.ssh/config'
    fix 'install -m 600 claude-term/files/ssh_config ~/.ssh/config'

    step "the VPS lets this key in"
    check 'ssh -o BatchMode=yes vps true'
    by_hand "Add this to ~/.ssh/authorized_keys there, and on hestia: $(cat ~/.ssh/id_ed25519.pub 2>/dev/null)"
fi


# ============================================================================
# CLAUDE CODE AND THE SCRIPTS
#
# The scripts and docs are links into taproot, so a git pull updates them.
# ============================================================================

# Anthropic's own installer, which puts it in ~/.local/bin.
step "Claude Code is installed"
check 'command -v claude || [ -x ~/.local/bin/claude ]'
fix 'curl -fsSL https://claude.ai/install.sh | bash'

# -ef is true when both names lead to the same file.
for script in claude-vps unlock-vps vault-pull vault-push; do
    step "$script is linked into ~/.local/bin"
    check '[ ~/.local/bin/$script -ef claude-term/scripts/$script ]'
    fix 'mkdir -p ~/.local/bin && ln -sfn "$repo/claude-term/scripts/$script" ~/.local/bin/$script'
done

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
    { json ~/.claude/settings.json; cat claude-term/files/claude-settings.json; } |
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

# Skipped when GitHub can't be reached. In the container taproot is read only, so this
# asks without fetching.
latest=$(timeout 10 git ls-remote -q origin refs/heads/main 2>/dev/null | cut -f1)
if [ -n "$latest" ]; then
    step "taproot is up to date"
    check 'git merge-base --is-ancestor $latest HEAD'
    by_hand "Run git -C ~/taproot pull and then its setup.sh${container:+, out in Debian}"
fi


# ============================================================================
# RESULT
# ============================================================================

if [ -n "$check_only" ]; then exit "$drift"; fi
exit "$failed"
