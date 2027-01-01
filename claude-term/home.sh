#!/bin/sh
#
# home.sh
#
# The part of a claude-term that lives in home: Claude Code, bun and uv, the
# scripts, dotfiles and Claude's settings. setup.sh runs it, once for whoever runs
# setup.sh and on the desktop again as the claude user, from its own taproot. There
# only claude gets the parts for Claude.
#
#   claude-term/home.sh           fix whatever has drifted
#   claude-term/home.sh --check   only report drift, exits 1 if there is any

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

. "$(dirname "$0")/steps.sh"

cd "$(dirname "$0")/.." || exit 1
repo=$PWD

# Only the desktop has the NVIDIA card pi-term needs, and WSL puts its tools here.
desktop=
[ -x /usr/lib/wsl/lib/nvidia-smi ] && desktop=1

# As a container, claude-term only has what it needs to help with this computer and
# reach the others. The browser, bun and uv are for the Claude on the server.
container=
[ -f /.dockerenv ] && container=1

# Empty for whoever doesn't run Claude, which is isaac on the desktop.
runs_claude=1
[ -n "$desktop" ] && [ "$(id -un)" != claude ] && runs_claude=


# ============================================================================
# PROGRAMS
# ============================================================================

if [ -n "$runs_claude" ]; then
    # Anthropic's own installer, which puts it in ~/.local/bin.
    step "Claude Code is installed"
    check 'command -v claude || [ -x ~/.local/bin/claude ]'
    fix 'curl -fsSL https://claude.ai/install.sh | bash'

fi

if [ -n "$runs_claude" ] && [ -z "$container" ]; then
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
fi


# ============================================================================
# SSH
#
# Only for the container. Everywhere else setup.sh does it, next to WireGuard.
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
# LINKS IN HOME
#
# The scripts and docs are links into taproot, so a git pull updates them.
# ============================================================================

# -ef is true when both names lead to the same file.
for script in claude-vps unlock-vps ${runs_claude:+vault-pull vault-push}; do
    step "$script is linked into ~/.local/bin"
    check '[ ~/.local/bin/$script -ef claude-term/$script ]'
    fix 'mkdir -p ~/.local/bin && ln -sfn "$repo/claude-term/$script" ~/.local/bin/$script'
done

if [ -n "$desktop" ]; then
    step "pi-term is linked into ~/.local/bin"
    check '[ ~/.local/bin/pi-term -ef pi-term/pi-term ]'
    fix 'ln -sfn "$repo/pi-term/pi-term" ~/.local/bin/pi-term'
fi

# Only the claude user has a browser, and the skills that go with it.
if [ "$(id -un)" = claude ] && [ -z "$container" ]; then
    step "browser is linked into ~/.local/bin"
    check '[ ~/.local/bin/browser -ef claude-term/browser/browser ]'
    fix 'ln -sfn "$repo/claude-term/browser/browser" ~/.local/bin/browser'

    for skill in claude-term/browser/skill dotfiles/claude/skills/x dotfiles/claude/skills/reddit; do
        called=${skill##*/}
        [ "$called" != skill ] || called=browser
        step "Claude has the $called skill"
        check '[ ~/.claude/skills/$called -ef $skill ]'
        fix 'mkdir -p ~/.claude/skills && ln -sfn "$repo/$skill" ~/.claude/skills/$called'
    done
fi

# --backup keeps whatever was there before as <name>.before-client.
step "~/README.md links to taproot"
check '[ ~/README.md -ef claude-term/README.md ]'
fix 'ln -sfn --backup=simple --suffix=.before-client "$repo/claude-term/README.md" ~/README.md'

if [ -n "$runs_claude" ]; then
    # This lives in the vault mirror, so an edit on the VPS reaches every device.
    step "~/CLAUDE.md links to the vault"
    check '[ "$(readlink ~/CLAUDE.md)" = memory/client.md ]'
    fix 'ln -sfn --backup=simple --suffix=.before-client memory/client.md ~/CLAUDE.md'
fi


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

if [ -n "$runs_claude" ]; then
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
fi


# ============================================================================
# THE VAULT AND TAPROOT
#
# Only checked, never changed. Pulling taproot is left to a person, since this
# script is running out of it.
# ============================================================================

if [ -n "$runs_claude" ]; then
    # The read-only copy of the vault. One that was cut off has no commit yet.
    step "the vault mirror is at ~/memory"
    check 'git -C ~/memory rev-parse --verify HEAD'
    by_hand "Run vault-pull once ssh vps works"
fi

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
# ============================================================================

if [ -n "$check_only" ]; then exit "$drift"; fi
exit "$failed"
