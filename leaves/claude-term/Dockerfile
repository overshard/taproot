# claude-term
#
# The programs for claude-term. Its home is a volume that setup.sh looks after, so
# only a new program needs a build. The phone has no Docker, and its setup.sh installs
# the same files/packages.

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

ENV LANG=C.UTF-8 TZ=America/New_York COLORTERM=truecolor

COPY files/packages /tmp/packages
RUN apt-get update && apt-get upgrade -y && \
    apt-get install -y --no-install-recommends $(cat /tmp/packages) less procps tzdata && \
    rm -rf /var/lib/apt/lists/* /tmp/packages

# Only the client. The daemon is Debian's, outside.
COPY --from=docker:29.10.2-cli /usr/local/bin/docker /usr/local/bin/
COPY --from=docker:29.10.2-cli /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins

# Root's, so Claude can't change what it gets asked about.
COPY --chmod=755 scripts/ask-first /usr/local/lib/claude-term/ask-first
COPY --chmod=644 files/managed-settings.json /etc/claude-code/managed-settings.json

# The same ID as isaac in Debian, which the Windows drives belong to.
RUN useradd -u 1000 -U -m -s /bin/bash claude && ln -s /init /usr/local/bin/wslpath

ENV PATH=/home/claude/.local/bin:/usr/local/bin:/usr/bin:/bin
USER claude
WORKDIR /home/claude
