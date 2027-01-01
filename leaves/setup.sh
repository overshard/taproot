#!/bin/sh
#
# setup.sh
#
# Sets up the device it's on, and updates it after a git pull. It looks at what the
# device has to decide what goes on it:
#
#   desktop   Docker in WSL and an NVIDIA card   claude-term and pi-term
#   laptop    Docker in WSL                      claude-term
#   phone     neither                            claude-term, straight in its terminal
#
#   leaves/setup.sh           fix whatever has drifted, and build what changed
#   leaves/setup.sh --check   only report drift, exits 1 if there is any
#   leaves/setup.sh 10.77.0.3 203.0.113.10 abc...=
#                             a new phone that never had keys, with its wg address,
#                             the VPS's endpoint ip and its wg public key
#
# Every step checks first and only changes what's wrong, see steps.sh.

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

cd "$(dirname "$0")/.." || exit 1

# Inside the container, where Claude runs this when a chat starts, only home is left.
[ ! -f /.dockerenv ] || exec leaves/claude-term/setup.sh "$@"

# The phone.
if ! grep -qi microsoft /proc/version; then
    bad=0
    leaves/phone/setup.sh "$@" || bad=1
    leaves/claude-term/setup.sh ${check_only:+--check} || bad=1
    exit $bad
fi

# From here on it's the desktop or laptop.
. leaves/steps.sh

[ "${WSL_DISTRO_NAME:-}" = Debian ] && [ "$PWD" = /home/isaac/taproot ] && [ "$(id -un)" = isaac ] ||
    { echo "On Windows, run this as isaac from ~/taproot in the WSL distro named Debian. See README.md" >&2; exit 1; }

# Only the desktop has an NVIDIA card for pi's model, and WSL puts its tools here.
containers=claude-term
[ -x /usr/lib/wsl/lib/nvidia-smi ] && containers="claude-term pi-term"

# Writes what the function $1 prints to the file $2, and says if it's already there.
same() { [ "$($1)" = "$(cat "$2")" ]; }
write() { $1 | sudo -n sh -c 'mkdir -p "$(dirname "$0")" && cat > "$0"' "$2"; }


# ============================================================================
# DEBIAN
# ============================================================================

step "sudo works without a password"
check 'sudo -n true'
by_hand "See README.md"
or_stop

wsl_conf() { cat <<END
[boot]
systemd=true
[user]
default=isaac
[network]
hostname=debian
[interop]
appendWindowsPath=false
END
}
step "wsl.conf is right"
check 'same wsl_conf /etc/wsl.conf'
fix 'write wsl_conf /etc/wsl.conf'

step "wsl.conf is in use"
check '[ "$(hostname)" = debian ] && [ -d /run/systemd/system ]'
by_hand "Run wsl --terminate Debian in PowerShell, open it again and run this again"
or_stop

# Compressed RAM, since pi's model leaves little of it and no swap is on the disk.
step "zram swap is on"
check 'grep zram /proc/swaps && cmp leaves/zram.service /etc/systemd/system/zram.service && systemctl is-enabled zram'
fix 'sudo -n cp leaves/zram.service /etc/systemd/system/ && sudo -n systemctl daemon-reload && sudo -n systemctl enable -q --now zram'


# ============================================================================
# DOCKER
# ============================================================================

# Keeps Docker's networks off the addresses that WSL, Mullvad, wg0 and home use.
daemon_json() { cat <<END
{
  "default-address-pools": [{ "base": "10.200.0.0/16", "size": 24 }],
  "bip": "10.200.255.1/24",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
END
}
step "Docker's settings are right"
check 'same daemon_json /etc/docker/daemon.json'
fix 'write daemon_json /etc/docker/daemon.json && { ! systemctl is-active -q docker || sudo -n systemctl restart docker; }'

# A fixed ID, so claude-term's compose file can name it. Being in it is as good as
# root, which isaac already has here.
step "isaac is in the docker group, and it's 1001"
check 'getent group docker | grep "^docker:x:1001:.*isaac"'
fix '{ getent group docker >/dev/null && sudo -n groupmod -g 1001 docker || sudo -n groupadd -g 1001 docker; } &&
     sudo -n usermod -aG docker isaac && { ! systemctl is-active -q docker || sudo -n systemctl restart docker.socket docker; }'

docker_sources() { cat <<END
Types: deb
URIs: https://download.docker.com/linux/debian
Suites: trixie
Components: stable
Signed-By: /etc/apt/keyrings/docker.asc
END
}
# From Docker's own repository, and only if its key is the one Docker publishes.
install_docker() {
    curl -fsSL https://download.docker.com/linux/debian/gpg -o /tmp/docker.asc &&
        echo "1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570  /tmp/docker.asc" | sha256sum -c --quiet &&
        sudo -n install -D -m 644 /tmp/docker.asc /etc/apt/keyrings/docker.asc &&
        write docker_sources /etc/apt/sources.list.d/docker.sources &&
        sudo -n apt-get update -qq &&
        sudo -n apt-get install -y -qq --no-install-recommends docker-ce docker-buildx-plugin docker-compose-plugin
}
step "Docker is installed"
check 'same docker_sources /etc/apt/sources.list.d/docker.sources && docker compose version && systemctl is-active docker'
fix 'install_docker'
or_stop


# ============================================================================
# CONTAINERS
#
# Docker only builds again what changed, and only replaces a container that did.
# Then each one's own setup.sh looks after its home, which a build never touches.
# ============================================================================

for c in $containers; do
    step "the $c command is in /usr/local/bin"
    check '[ /usr/local/bin/$c -ef leaves/$c/$c ]'
    fix 'sudo -n ln -sfn "$PWD/leaves/$c/$c" /usr/local/bin/$c'

    if [ -z "$check_only" ]; then
        echo "building  $c"
        # sudo, since the docker group only counts from the next login.
        sudo -n docker compose --progress quiet -f leaves/$c/docker-compose.yml up -d --build || failed=1
    fi
    step "$c is running"
    check '[ "$(sudo -n docker inspect -f "{{.State.Running}}" $c)" = true ]'
    by_hand "See docker logs $c"
    [ -n "$passed" ] || continue

    case $c in
    claude-term) sudo -n docker exec claude-term taproot/leaves/claude-term/setup.sh ${check_only:+--check} ;;
    # As root, since pi can't change what it's given.
    pi-term) sudo -n docker exec -u 0 pi-term /opt/taproot/leaves/pi-term/setup.sh ${check_only:+--check} ;;
    esac || drift=1 failed=1
done

[ -n "$check_only" ] && exit "$drift"
[ "$failed" = 0 ] && echo "Ready: $containers"
exit "$failed"
