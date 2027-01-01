# DNS for the house. Debian's own unbound with unbound.conf in place of its settings.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends unbound && \
    rm -rf /var/lib/apt/lists/*
COPY unbound.conf /etc/unbound/unbound.conf
ENTRYPOINT ["unbound", "-d", "-p"]
