# Docker on a Debian host, from Docker's own repository. A setup.sh runs this after
# steps.sh, with daemon_json as a function that prints Docker's settings.

step "Docker's settings are right"
check 'same daemon_json /etc/docker/daemon.json'
fix 'write daemon_json /etc/docker/daemon.json && { ! systemctl is-active -q docker || sudo systemctl restart docker; }'

docker_sources() { cat <<END
Types: deb
URIs: https://download.docker.com/linux/debian
Suites: trixie
Components: stable
Signed-By: /etc/apt/keyrings/docker.asc
END
}
# Only if the repository's key is the one Docker publishes.
install_docker() {
    sudo apt-get update -qq && sudo apt-get install -y -qq --no-install-recommends ca-certificates curl &&
        curl -fsSL https://download.docker.com/linux/debian/gpg -o /tmp/docker.asc &&
        echo "1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570  /tmp/docker.asc" | sha256sum -c --quiet &&
        sudo install -D -m 644 /tmp/docker.asc /etc/apt/keyrings/docker.asc &&
        write docker_sources /etc/apt/sources.list.d/docker.sources &&
        sudo apt-get update -qq &&
        sudo apt-get install -y -qq --no-install-recommends docker-ce docker-buildx-plugin docker-compose-plugin
}
step "Docker is installed"
check 'same docker_sources /etc/apt/sources.list.d/docker.sources && docker compose version && systemctl is-active docker'
fix 'install_docker'
or_stop
