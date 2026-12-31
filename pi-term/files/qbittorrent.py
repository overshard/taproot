# qBittorrent's settings that matter, put into pi's config by setup.sh. Everything
# else in there is pi's to change. It runs as pi, from stdin, since pi can't read
# taproot. With --check it only says if they're right.

import configparser
import os
import subprocess
import sys

WANTED = {
    "LegalNotice": {"Accepted": "true"},
    "BitTorrent": {
        # Only the Mullvad tunnel. The firewall drops anything else pi sends too.
        r"Session\Interface": "wg-pi",
        r"Session\InterfaceName": "wg-pi",
        r"Session\LSDEnabled": "false",
        # Jellyfin doesn't watch this one, so half a file never shows on a TV.
        r"Session\DefaultSavePath": "/srv/media/Incoming",
        # Unfinished ones stay on D:, an SSD, and move over in one go when done.
        r"Session\TempPathEnabled": "true",
        r"Session\TempPath": "/srv/incoming",
        r"Session\GlobalMaxRatio": "0",
        r"Session\ShareLimitAction": "Stop",
    },
    "Network": {"PortForwardingEnabled": "false"},
    # No password, so it can only be opened from this machine.
    "Preferences": {
        r"WebUI\Address": "127.0.0.1",
        r"WebUI\LocalHostAuth": "false",
        r"WebUI\Port": "8080",
    },
}

args = [a for a in sys.argv[1:] if a != "--check"]
path = args[0] if args else os.path.expanduser("~/.config/qBittorrent/qBittorrent.conf")

config = configparser.RawConfigParser(delimiters=("=",), comment_prefixes=("#",), strict=False)
config.optionxform = str
config.read(path, encoding="utf-8")

right = all(
    config.get(section, key, fallback=None) == value
    for section, keys in WANTED.items()
    for key, value in keys.items()
)
if right or "--check" in sys.argv:
    sys.exit(0 if right else 1)

# It writes its own copy of the settings when it closes, over these.
if not args and subprocess.run(["pgrep", "-u", str(os.getuid()), "-f", "^[^ ]*qbittorrent-nox"], stdout=subprocess.DEVNULL).returncode == 0:
    sys.exit("        qBittorrent is running, close it first")

for section, keys in WANTED.items():
    if not config.has_section(section):
        config.add_section(section)
    for key, value in keys.items():
        config.set(section, key, value)

os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path + ".tmp", "w", encoding="utf-8") as file:
    config.write(file, space_around_delimiters=False)
os.replace(path + ".tmp", path)
