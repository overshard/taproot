# jellyfin

Jellyfin on the desktop, so the Roku and Google TVs can play what's in `E:\`.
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
E:\Movies\Some Movie (2026)\Some Movie (2026).mkv
E:\Shows\Some Show (2026)\Season 01\Some Show S01E01.mkv
```

`Audiobooks` are for the phone and Jellyfin doesn't show them. `Incoming` is for
finished downloads that still need sorting, since Jellyfin would pick up half a
file in the other two. pi adds things too, from `/srv/media` in `pi-term`, and
`E:\README.md` has the rules it follows. Unfinished downloads and the lists of
what's wanted and done are in `D:\Incoming`, since D: is an SSD.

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
~/taproot/jellyfin/shrink.sh "/mnt/e/..."         make a smaller copy of these
~/taproot/jellyfin/shrink.sh --all                same for the whole list, while there's room
~/taproot/jellyfin/shrink.sh --replace --all      same, and delete each original once its copy checks out
```

Copies go in `E:\Incoming\shrink`. With `--replace` each copy has to play all
the way through, have the same tracks and look like the original in four places,
and then it takes the original's place, which can't be undone. The quality is
`--cq 25`, and a lower number looks better and makes a bigger file.

It needs about 1GB of graphics memory, so run `stop-pi` first if the local model is
loaded.

## English only

`english.js` takes out audio and subtitles that aren't English, without converting
anything. It reads the subtitles, so missing or wrong language tags don't matter, and
it only swaps a file in when every track it kept is identical to the original's.

```
~/taproot/jellyfin/english.js                     list what would go
~/taproot/jellyfin/english.js --apply             take it out
~/taproot/jellyfin/english.js --apply --trust     also the audio it was unsure about
```

It can't hear audio, so when only the tags say which track is English it prints
`unsure` and leaves the file alone. Play one of those before using `--trust`. It
doesn't touch subtitle files sitting next to a video, so delete those by hand.

## After adding a batch of things

1. `stop-pi` in `pi-term` if the local model is loaded.
2. `shrink.sh` to see what's too big, then `shrink.sh --replace --all`.
3. `english.js` to see what would go, then `english.js --apply`.

Run them one after the other and not at the same time, since both replace files. Don't
do it while someone's watching. Both leave an original alone when a check fails, and
both are safe to stop and run again.

## On a TV

Install the Jellyfin app, enter `http://<the desktop's address>:8096`, and log in.
`ipconfig` in Windows shows the address. Reserve it in the router so it doesn't
change.

## How it's locked down

- It runs as `NetworkService`, which isn't an administrator, and can only read
  `E:\`. Deleting something from a TV won't work.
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
