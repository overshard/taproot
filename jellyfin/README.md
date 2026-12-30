# jellyfin

Jellyfin on the desktop, so the Roku and Google TVs can play what's in `D:\Media`.
It runs on Windows and not in WSL, since the TVs can't reach into WSL without a
port forward and WSL stops a distro when its last window closes.

## Commands

From `claude-term` on the desktop:

| Command | What it does |
|---|---|
| `~/taproot/jellyfin/setup.sh` | Installs it, or fixes whatever has drifted |
| `~/taproot/jellyfin/setup.sh --check` | See if anything has drifted |
| `~/taproot/jellyfin/setup.sh --remove` | Uninstalls it. The media and Jellyfin's data stay |

Fixing and removing open a Windows admin prompt. The first run asks there for the
login the TVs will use.

## Adding things to watch

```
D:\Media\Movies\Some Movie (2026)\Some Movie (2026).mkv
D:\Media\Shows\Some Show (2026)\Season 01\Some Show S01E01.mkv
```

`Audiobooks` are for the phone and Jellyfin doesn't show them. `Incoming` is for
anything unfinished, since Jellyfin would pick up half a file in the other two. pi
adds things too, from `/srv/media` in `pi-term`, and `D:\Media\README.md` has the
rules it follows.

New files show up on their own after a minute or so. Subtitles go next to the
video with the same name, like `Some Movie (2026).en.srt`.

Nothing needs converting first. Jellyfin sends a file as it is when the TV can
play it and converts it on the graphics card when it can't.

## Making big files smaller

`shrink.sh` makes x265 copies of the big H.264 videos on the graphics card, at
around 15 times real time, so a movie takes about 6 minutes and comes out around
half the size. Everything but the picture is copied as it is. The picture loses
some film grain, so it leaves alone anything that's already x265 or HDR.

```
~/taproot/jellyfin/shrink.sh                      list what's worth shrinking
~/taproot/jellyfin/shrink.sh "/mnt/d/Media/..."   make a smaller copy of these
~/taproot/jellyfin/shrink.sh --all                same for the whole list, while there's room
~/taproot/jellyfin/shrink.sh --replace --all      same, and delete each original once its copy checks out
```

Copies go in `D:\Media\Incoming\shrink`. With `--replace` each copy has to play all
the way through, have the same tracks and look like the original in four places,
and then it takes the original's place, which can't be undone. The quality is
`--cq 25`, and a lower number looks better and makes a bigger file.

It needs about 1GB of graphics memory, so run `stop-pi` first if the local model is
loaded.

## On a TV

Install the Jellyfin app, enter `http://<the desktop's address>:8096`, and log in.
`ipconfig` in Windows shows the address. Reserve it in the router so it doesn't
change.

## How it's locked down

- It runs as `NetworkService`, which isn't an administrator, and can only read
  `D:\Media`. Deleting something from a TV won't work.
- The firewall only lets the network the desktop is on reach port 8096, and
  Jellyfin's own remote access is off.

## If something's off

- A TV can't connect: the desktop is asleep, its address changed, or the TV is on
  the guest Wi-Fi. `setup.sh --check` covers the rest.
- New files don't show up: a fresh install may not watch the folders until it has
  scanned something. Run Dashboard > Libraries > Scan All Libraries once.
- It stutters: `start-pi` in `pi-term` fills the graphics card, so a video that
  needs converting can fail while it's running.
- Logs are in `C:\ProgramData\Jellyfin\Server\log`.
- To update it, run `winget upgrade Jellyfin.Server` in an admin PowerShell.
