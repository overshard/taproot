#!/bin/sh
#
# setup.sh
#
# Sets up a bare Debian 13 in WSL as a Docker host for claude-term and, on the
# desktop, pi-term, and keeps it that way. Run it as isaac inside Debian.
#
#   wsl/setup.sh           fix whatever has drifted, and build and start the containers
#   wsl/setup.sh --check   only report drift, exits 1 if there is any
#
# This is the one thing to run after a git pull. Programs are in each container's
# Dockerfile, and Docker only builds those again when they change. What's in its home
# comes from its home.sh, which this runs too.

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

cd "$(dirname "$0")/.." || exit 1
repo=$PWD

. claude-term/steps.sh

or_stop() { [ -n "$passed" ] || [ "$failed" = 0 ] || { echo "Stopping here."; exit 1; }; }

# Puts a file from the repo somewhere only root can write.
root_file() { sudo -n install -D -m "$1" "$2" "$3"; }

# This changes wsl.conf and the firewall, so it must never run in another distro.
[ "${WSL_DISTRO_NAME:-}" = Debian ] || { echo "This only runs inside the WSL distro named Debian." >&2; exit 1; }
[ "$(id -un)" != root ] || { echo "Run this as isaac, not root." >&2; exit 1; }

# Only the desktop has an NVIDIA card, and WSL puts its tools here.
desktop=
[ -x /usr/lib/wsl/lib/nvidia-smi ] && desktop=1


# ============================================================================
# SYSTEM
# ============================================================================

step "sudo works without a password"
check 'sudo -n true'
by_hand "See the README"
or_stop

step "wsl.conf is the repo's"
check 'cmp wsl/wsl.conf /etc/wsl.conf'
fix 'root_file 644 wsl/wsl.conf /etc/wsl.conf'

step "wsl.conf is in use"
check '[ "$(hostname)" = debian ] && [ -d /run/systemd/system ]'
by_hand "Run wsl --terminate Debian from Windows, open it again and run setup.sh again"
or_stop

step "timezone is New York"
check '[ "$(timedatectl show -p Timezone --value)" = America/New_York ]'
fix 'sudo -n timedatectl set-timezone America/New_York'

step "journald is capped at 50MB"
check 'cmp claude-term/files/journald.conf /etc/systemd/journald.conf.d/50-size.conf'
fix 'root_file 644 claude-term/files/journald.conf /etc/systemd/journald.conf.d/50-size.conf &&
     sudo -n systemctl restart systemd-journald'

step "apt never installs a kernel"
check 'cmp claude-term/files/no-kernel.pref /etc/apt/preferences.d/no-kernel'
fix 'root_file 644 claude-term/files/no-kernel.pref /etc/apt/preferences.d/no-kernel'


# ============================================================================
# FIREWALL
#
# What the containers can reach. It's on before Docker is installed, and Docker
# won't start without it.
# ============================================================================

step "nftables is installed"
check 'dpkg-query -W -f="\${db:Status-Abbrev}" nftables | grep "^ii"'
fix 'sudo -n apt-get update -qq && sudo -n apt-get install -y -qq --no-install-recommends nftables'

# Looked up here and kept out of the repo. Windows sends it around Mullvad, so the
# containers don't get to use it.
local_rules=/etc/containers-firewall/vps.nft
step "the firewall knows the VPS's address"
check 'grep "^add element inet containers vps { [0-9.]* }$" $local_rules'
fix 'vps=$(getent ahostsv4 dot.dns.bythewood.me | cut -d" " -f1 | head -n 1) && [ -n "$vps" ] &&
     sudo -n mkdir -p /etc/containers-firewall &&
     echo "add element inet containers vps { $vps }" | sudo -n tee $local_rules'

step "the firewall rules are in place"
check 'cmp wsl/firewall.nft /etc/containers-firewall.nft && cmp wsl/containers-firewall.service /etc/systemd/system/containers-firewall.service'
fix 'root_file 644 wsl/firewall.nft /etc/containers-firewall.nft &&
     root_file 644 wsl/containers-firewall.service /etc/systemd/system/containers-firewall.service &&
     sudo -n systemctl daemon-reload && sudo -n systemctl try-reload-or-restart containers-firewall'

step "the firewall is on and starts at boot"
check 'systemctl is-enabled containers-firewall && systemctl is-active containers-firewall && sudo -n nft list table inet containers | grep br-pi'
fix 'sudo -n systemctl enable -q containers-firewall && sudo -n systemctl restart containers-firewall'
or_stop


# ============================================================================
# DOCKER
# ============================================================================

# Docker's own repository, and only if its key is the one Docker publishes.
key=/etc/apt/keyrings/docker.asc
step "apt trusts Docker's key"
check 'echo "1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570  $key" | sha256sum -c'
fix 'curl -fsSL https://download.docker.com/linux/debian/gpg -o /tmp/docker.asc && root_file 644 /tmp/docker.asc $key'
or_stop

step "apt has Docker's repository"
check 'cmp wsl/docker.sources /etc/apt/sources.list.d/docker.sources'
fix 'root_file 644 wsl/docker.sources /etc/apt/sources.list.d/docker.sources'

# Keeps its networks off the addresses WSL, Mullvad, wg0 and home use.
step "Docker's settings are in place"
check 'cmp wsl/daemon.json /etc/docker/daemon.json'
fix 'root_file 644 wsl/daemon.json /etc/docker/daemon.json && { ! systemctl is-active -q docker || sudo -n systemctl restart docker; }'

step "Docker is installed"
check 'dpkg-query -W docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin && systemctl is-active docker'
fix 'sudo -n apt-get update -qq && sudo -n apt-get install -y -qq --no-install-recommends \
        docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin'
or_stop

# It's as good as root, which isaac already has here. No container gets it.
step "isaac can use docker"
check 'id -nG isaac | grep -w docker'
fix 'sudo -n usermod -aG docker isaac'


# ============================================================================
# CONTAINERS
# ============================================================================

# compose reads this by itself, so the desktop's file is never forgotten.
files=compose.yml
[ -z "$desktop" ] || files=compose.yml:compose.desktop.yml
step "compose knows which device this is"
check '[ "$(cat wsl/.env)" = "COMPOSE_FILE=$files" ]'
fix 'echo "COMPOSE_FILE=$files" > wsl/.env'

for command in claude-term ${desktop:+pi-term}; do
    step "the $command command is linked into /usr/local/bin"
    check '[ /usr/local/bin/$command -ef wsl/bin/$command ]'
    fix 'sudo -n ln -sfn "$repo/wsl/bin/$command" /usr/local/bin/$command'
done

# Docker only builds again what changed, and only replaces a container that did.
if [ -z "$check_only" ]; then
    echo "building and starting the containers"
    (cd wsl && sudo -n docker compose up -d --build --quiet-pull) || failed=1
fi

for container in claude-term ${desktop:+pi-term}; do
    step "$container is running"
    check '[ "$(sudo -n docker inspect -f "{{.State.Running}}" $container)" = true ]'
    by_hand "See docker compose logs in $repo/wsl"
done


# ============================================================================
# HOMES
#
# What's in each container's volume: settings, scripts, links and the model. Each
# home.sh prints what it fixed or what's wrong.
# ============================================================================

home() { sudo -n docker exec "$@" ${check_only:+--check} || { drift=1; [ -n "$check_only" ] || failed=1; }; }

# The same taproot as out here, and read only in there.
step "claude-term has taproot"
check 'sudo -n docker exec claude-term sh -c "[ \$(readlink ~/taproot) = /opt/taproot ]"'
fix 'sudo -n docker exec claude-term ln -sfn /opt/taproot /home/claude/taproot'
[ -z "$passed" ] && [ -n "$check_only" ] || home claude-term /home/claude/taproot/claude-term/home.sh

if [ -n "$desktop" ]; then
    home -u 0 pi-term /opt/taproot/pi-term/home.sh

    step "the model is ready to start"
    check 'sudo -n docker exec pi-term sh -c "[ -s ~/.config/strata/launch-presets/qwen4-heretic.json ]"'
    fix 'wsl/large-pages 8330; sudo -n docker exec pi-term /opt/taproot/pi-term/tune; wsl/large-pages 0'
fi


# ============================================================================
# RESULT
# ============================================================================

if [ -n "$check_only" ]; then exit "$drift"; fi
[ "$failed" = 0 ] && echo "Ready. Type claude-term${desktop:+ or pi-term}."
exit "$failed"
