# claude-term
#
# The programs for claude-term as a container, in the Debian WSL distro on the
# desktop and laptop. wsl/compose.yml runs it. Everything in home comes from home.sh
# and lives in a volume, so only a new program needs a rebuild. The phone has no
# Docker and uses setup.sh, which reads the same packages file.

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

ENV LANG=C.UTF-8 TZ=America/New_York COLORTERM=truecolor

# Docker's own repository for its client. The daemon is Debian's, outside.
ADD --chmod=644 --checksum=sha256:1500c1f56fa9e26b9b8f42452a553675796ade0807cdce11975eb98170b3a570 \
    https://download.docker.com/linux/debian/gpg /etc/apt/keyrings/docker.asc
COPY claude-term/packages /tmp/packages
COPY wsl/docker.sources /tmp/docker.sources
RUN apt-get update && apt-get upgrade -y && \
    apt-get install -y --no-install-recommends $(cat /tmp/packages) tzdata procps less && \
    mv /tmp/docker.sources /etc/apt/sources.list.d/ && apt-get update && \
    apt-get install -y --no-install-recommends docker-ce-cli docker-compose-plugin docker-buildx-plugin && \
    rm -rf /var/lib/apt/lists/* /tmp/packages

# Root's, so claude can't change what it gets asked about.
COPY --chmod=755 claude-term/claude/ask-first /usr/local/lib/claude-term/ask-first
COPY --chmod=644 claude-term/claude/managed-settings.json /etc/claude-code/managed-settings.json

# The same ID as isaac in Debian, which the Windows drives belong to.
RUN useradd -u 1000 -U -m -s /bin/bash claude && ln -s /init /usr/local/bin/wslpath

ENV PATH=/home/claude/.local/bin:/usr/local/bin:/usr/bin:/bin
USER claude
WORKDIR /home/claude
