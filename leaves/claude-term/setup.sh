#!/bin/sh
#
# setup.sh
#
# What lives in home for claude-term: Claude Code, its settings, the scripts and the
# dotfiles. leaves/setup.sh runs it, in the container on the desktop and laptop and
# straight in the phone's terminal.

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

cd "$(dirname "$0")/../.." || exit 1
repo=$PWD
. shared/steps.sh


# ============================================================================
# LINKS
#
# Each of these in home is a link into taproot, so a git pull updates it. A real file
# that was there first is kept as <name>.old.
# ============================================================================

while read -r file link; do
    step "~/$link links to taproot"
    check '[ ~/$link -ef $file ]'
    fix 'mkdir -p "$(dirname ~/$link)" && { [ -L ~/$link ] || [ ! -e ~/$link ] || mv ~/$link ~/$link.old; } &&
         ln -sfn "$repo/$file" ~/$link'
done <<END
leaves/README.md README.md
leaves/claude-term/files/ssh_config .ssh/config
leaves/claude-term/scripts/claude-vps .local/bin/claude-vps
leaves/claude-term/scripts/unlock-vps .local/bin/unlock-vps
leaves/claude-term/scripts/vault-pull .local/bin/vault-pull
leaves/claude-term/scripts/vault-push .local/bin/vault-push
dotfiles/bash_aliases .bash_aliases
dotfiles/gitconfig .gitconfig
dotfiles/tmux.conf .tmux.conf
dotfiles/nvim/init.lua .config/nvim/init.lua
END

# This one leads to the vault, so an edit on the VPS reaches every device.
step "~/CLAUDE.md links to the vault"
check '[ "$(readlink ~/CLAUDE.md)" = memory/client.md ]'
fix 'ln -sfn memory/client.md ~/CLAUDE.md'


# ============================================================================
# SSH AND PROGRAMS
# ============================================================================

# Each device has its own, so a lost one can be cut off alone. The phone's comes back
# from Bitwarden.
step "there's an ssh key"
check '[ -f ~/.ssh/id_ed25519 ]'
fix 'mkdir -p ~/.ssh && ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/id_ed25519 -C "$(hostname)"'

step "the VPS lets this key in"
check 'timeout 15 ssh -o BatchMode=yes vps true'
by_hand "If it's up, add this to ~/.ssh/authorized_keys there and on hestia: $(cat ~/.ssh/id_ed25519.pub 2>/dev/null)"

# Anthropic's own installer, which puts it in ~/.local/bin. Without latest it goes by
# the settings below when they're already here, and when stable is older than their
# minimumVersion it installs nothing and says it did.
step "Claude Code is installed"
check 'command -v claude || [ -x ~/.local/bin/claude ]'
fix 'curl -fsSL https://claude.ai/install.sh | bash -s latest'

# The file tree on F2 and F3, which nvim loads from here by itself. It's pinned to
# v1.18.0 by its commit, so to update it change both.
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
    { json ~/.claude/settings.json; cat leaves/claude-term/files/claude-settings.json; } |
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
    by_hand "Run git -C ~/taproot pull and then leaves/setup.sh, in Debian if this is a container"
fi


[ -n "$check_only" ] && exit "$drift"
exit "$failed"
