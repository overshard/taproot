#!/bin/sh
#
# setup.sh
#
# Sets up hestia, my server at home, and updates it after a git pull. Every step checks
# first and only changes what's wrong, see shared/steps.sh.
#
#   hestia/setup.sh           fix whatever has drifted
#   hestia/setup.sh --check   only report drift, exits 1 if there is any

set -u

check_only=
[ "${1:-}" = --check ] && check_only=1

cd "$(dirname "$0")/.." || exit 1
. shared/steps.sh

[ "$(hostname)" = hestia ] && [ "$(id -u)" = 1000 ] || { echo "Run this as isaac on hestia." >&2; exit 1; }


# ============================================================================
# DOCKER
# ============================================================================

# Every container uses hestia's own network, so Docker makes none and leaves the
# firewall alone.
daemon_json() { cat <<END
{
  "bridge": "none",
  "iptables": false,
  "ip6tables": false,
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
END
}

# Debian's own driver, for Jellyfin. nvidia-persistenced keeps the card from idling hot.
driver="nvidia-kernel-dkms libcuda1 libnvcuvid1 libnvidia-encode1 nvidia-persistenced nvidia-smi"
step "the graphics card's driver is installed"
check 'dpkg -s $driver && nvidia-smi'
fix 'sudo apt-get install -y -qq --no-install-recommends linux-headers-amd64 $driver'

# The graphics card only gets its devices when something asks for them, and a
# container can't start without them. The drive comes first so Jellyfin never sees
# an empty library.
docker_start() { cat <<END
[Unit]
After=nvidia-persistenced.service mnt-media\\x2dinternal.mount
[Service]
ExecStartPre=-/usr/bin/nvidia-modprobe -c 0 -u
END
}
step "Docker starts after the graphics card and the media drive"
check 'same docker_start /etc/systemd/system/docker.service.d/hestia.conf'
fix 'write docker_start /etc/systemd/system/docker.service.d/hestia.conf && sudo systemctl daemon-reload'

. shared/docker.sh


# ============================================================================
# CONTAINERS
# ============================================================================

compose="sudo docker compose --progress quiet -f hestia/docker-compose.yml"
[ -n "$check_only" ] || $compose up -d --remove-orphans || failed=1
for c in $($compose config --services); do
    step "$c is running"
    check '[ "$(sudo docker inspect -f "{{.State.Running}}" $c)" = true ]'
    by_hand "See docker logs $c"
done

[ -n "$check_only" ] && exit "$drift"
exit "$failed"
