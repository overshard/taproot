# qBittorrent's own image, with qBittorrent.conf to start from: only Mullvad, and a torrent
# stops once it's finished. Docker copies that into the volume the first time, and after
# that the web page is where to change things.
FROM qbittorrentofficial/qbittorrent-nox:5.3.2-1
COPY --chown=1000:1000 qBittorrent.conf /config/qBittorrent/config/
RUN chown -R 1000:1000 /config
