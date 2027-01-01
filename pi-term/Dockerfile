# pi-term
#
# The programs for pi and its local model as a container, in the Debian WSL distro on
# the desktop. wsl/compose.desktop.yml runs it. pi, Strata, the model and pi's
# settings come from home.sh and live in volumes, so only a new program in here needs
# a rebuild.

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

# WSL's graphics drivers are in /usr/lib/wsl/lib. Without the Strata lines it
# replaces its engine with the newest one on its own.
ENV LANG=C.UTF-8 TZ=America/New_York COLORTERM=truecolor SHELL=/bin/bash \
    LD_LIBRARY_PATH=/usr/lib/wsl/lib \
    PI_TELEMETRY=0 PI_SKIP_VERSION_CHECK=1 \
    STRATA_UPDATE_FEED=/opt/pi-term/strata STRATA_UPDATE_CHECK=0 STRATA_FEED_MODELS=0

ADD --chmod=644 --checksum=sha256:c85e85aa3d1783ffaa649ee8dbbc22af7f87192d304602d37e3018226b394788 \
    https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg /usr/share/keyrings/brave-browser-archive-keyring.gpg
ADD --chmod=644 --checksum=sha256:6ed957163275088a5ce52b525f82f145014e3289699d576ce26745a4249407f8 \
    https://github.com/kasmtech/KasmVNC/releases/download/v1.5.2/kasmvncserver_debian_trixie_1.5.2_amd64.deb /tmp/kasmvnc.deb
COPY pi-term/files/brave.list /tmp/brave.list

# Brave's repository is https, so the certificates come first.
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ca-certificates && \
    mv /tmp/brave.list /etc/apt/sources.list.d/brave-browser-release.list && apt-get update && \
    apt-get install -y --no-install-recommends \
        curl fd-find ffmpeg fonts-liberation fonts-noto-color-emoji fonts-noto-core git jq less neovim openbox \
        procps python3 ripgrep tmux tree tzdata unzip x11-xserver-utils xz-utils \
        brave-browser /tmp/kasmvnc.deb && \
    rm -rf /var/lib/apt/lists/* /tmp/kasmvnc.deb

# The same scripts as Claude's browser, with pi's own settings. Root's, like the rest
# out here, so pi can't change them.
COPY --chmod=755 claude-term/browser/run claude-term/browser/browser claude-term/browser/page.js /usr/local/lib/pi-term/browser/
COPY --chmod=644 claude-term/browser/rc.xml /usr/local/lib/pi-term/browser/rc.xml
COPY --chmod=644 pi-term/files/browser-settings /usr/local/lib/pi-term/browser/settings
COPY --chmod=644 pi-term/files/brave-policy.json /etc/brave/policies/managed/pi-strip.json
# Docker's port comes in from outside the container's own localhost. compose only
# opens it on the desktop's localhost.
ENV PAGE_LISTEN=0.0.0.0

# pi owns nothing outside its home, and the same ID as before keeps its old files its.
RUN useradd -u 1500 -U -m -s /bin/bash pi && passwd -q -l pi && sed -i '/^pi:/d' /etc/subuid /etc/subgid && \
    install -d -m 755 /opt/pi-term /etc/pi-term

ENV PATH=/home/pi/.local/bin:/home/pi/.bun/bin:/usr/local/bin:/usr/bin:/bin:/usr/lib/wsl/lib
USER pi
WORKDIR /home/pi
