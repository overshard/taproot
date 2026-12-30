#!/bin/sh
#
# shrink.sh
#
# Makes smaller x265 copies of the big H.264 videos in D:\Media, on the
# desktop's graphics card. Run it from claude-term on the desktop.
#
#   jellyfin/shrink.sh                       list what's worth shrinking
#   jellyfin/shrink.sh [--cq N] FILE...      make smaller copies of these
#
# Copies go in D:\Media\Incoming\shrink and the originals are never touched.
# A lower --cq looks better and makes a bigger file.

set -u

cq=28
heavy=5000      # kbps, anything lighter isn't worth the quality it would lose
vram=1000       # MiB free, one conversion takes about 750

media=/mnt/d/Media
out=$media/Incoming/shrink
bin="/mnt/c/Program Files/Jellyfin/Server"

usage() { grep '^#   jellyfin' "$0" | sed 's/^# *//' >&2; exit 2; }
fail() { echo "failed   $name: $1" >&2; failed=1; }

if [ "${1:-}" = --cq ]; then
    [ $# -ge 3 ] || usage
    cq=$2
    shift 2
    case $cq in *[!0-9]* | '') usage ;; esac
    [ "$cq" -ge 15 ] && [ "$cq" -le 40 ] || { echo "shrink: --cq goes from 15 to 40" >&2; exit 2; }
fi
case ${1:-} in -*) usage ;; esac
[ -x "$bin/ffmpeg.exe" ] && [ -d $media ] || { echo "shrink: this only works in claude-term on the desktop" >&2; exit 1; }

probe() { file=$1; shift; "$bin/ffprobe.exe" -v error "$@" "$(wslpath -w "$file")" < /dev/null 2> /dev/null | tr -d '\r'; }
video() { probe "$1" -select_streams v:0 -show_entries "stream=$2" -of default=nw=1:nk=1 | head -1; }
packets() { probe "$1" -select_streams v:0 -count_packets -show_entries stream=nb_read_packets -of default=nw=1:nk=1 | head -1; }
tracks() { probe "$1" -show_entries stream=codec_type -of default=nw=1:nk=1 | grep -cE 'audio|subtitle'; }
kbps() { probe "$1" -show_entries format=bit_rate -of default=nw=1:nk=1 | awk '{ printf "%d", $1 / 1000 }'; }

if [ $# = 0 ]; then
    find $media/Movies $media/Shows -type f \( -name '*.mkv' -o -name '*.mp4' -o -name '*.m4v' \) -size +300M | sort |
    while IFS= read -r file; do
        [ "$(video "$file" codec_name)" = h264 ] || continue
        rate=$(kbps "$file")
        [ "${rate:-0}" -gt $heavy ] || continue
        printf '%5.1f GB  %4.1f Mbps  %s\n' "$(stat -c %s "$file" | awk '{ print $1 / 1e9 }')" \
            "$(echo "$rate" | awk '{ print $1 / 1000 }')" "$file"
    done
    exit
fi

stats=-nostats
[ -t 2 ] && stats=-stats

failed=0
for file; do
    name=$(basename "$file")
    file=$(readlink -f "$file")
    [ -f "$file" ] || { fail "no such file"; continue; }
    case $file in
        $media/Movies/* | $media/Shows/*) ;;
        *) fail "it isn't in Movies or Shows"; continue ;;
    esac
    rel=${file#"$media"/}
    copy=$out/${rel%.*}.mkv
    part=${copy%.mkv}.part.mkv
    [ -e "$copy" ] && { echo "skipped  $name: already done"; continue; }

    # x265 sources gain little, and HDR needs handling this doesn't do.
    codec=$(video "$file" codec_name)
    [ "$codec" = h264 ] || { echo "skipped  $name: it's ${codec:-unreadable} and not h264"; continue; }
    case $(video "$file" color_transfer) in smpte2084 | arib-std-b67) echo "skipped  $name: it's HDR"; continue ;; esac
    case $(video "$file" field_order) in tt | bb | tb | bt) echo "skipped  $name: it's interlaced"; continue ;; esac

    free=$(nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits | tr -d '\r')
    [ "${free:-0}" -ge $vram ] || { fail "only ${free:-0} MiB of graphics memory is free, run stop-pi in pi-term first"; exit 1; }
    size=$(stat -c %s "$file")
    [ "$(df --output=avail -B1 $media | tail -1)" -gt "$size" ] || { fail "not enough room on D:"; exit 1; }

    # mkv can't hold mp4's own subtitle format.
    subs=copy
    case $file in *.mp4 | *.m4v) subs=srt ;; esac

    mkdir -p "$(dirname "$copy")"
    start=$(date +%s)
    echo "starting $name"
    "$bin/ffmpeg.exe" -hide_banner -nostdin -v error $stats -y \
        -hwaccel cuda -hwaccel_output_format cuda -i "$(wslpath -w "$file")" \
        -map 0:v:0 -map '0:a?' -map '0:s?' -map '0:t?' -c:a copy -c:s $subs -c:t copy \
        -vf scale_cuda=format=p010le -c:v hevc_nvenc -profile:v main10 -preset p4 -tune hq \
        -rc vbr -cq "$cq" -b:v 0 -spatial-aq 1 -temporal-aq 1 -rc-lookahead 32 \
        -bf 3 -b_ref_mode middle -g 240 "$(wslpath -w "$(dirname "$part")")\\$(basename "$part")" ||
        { rm -f "$part"; fail "ffmpeg stopped"; continue; }

    was=$(packets "$file")
    now=$(packets "$part")
    # Some files end on a frame that can't be decoded, so allow for a second.
    [ "${was:-0}" -gt 0 ] && [ "${now:-0}" -ge $((was - 24)) ] || { rm -f "$part"; fail "it has ${now:-no} frames and should have ${was:-some}"; continue; }
    [ "$(tracks "$file")" = "$(tracks "$part")" ] || { rm -f "$part"; fail "it lost an audio or subtitle track"; continue; }
    small=$(stat -c %s "$part")
    [ "$small" -lt $((size * 8 / 10)) ] || { rm -f "$part"; echo "skipped  $name: it would save less than 20%"; continue; }

    mv "$part" "$copy"
    echo "$size $small $(($(date +%s) - start))" |
        awk -v name="$name" '{ printf "done     %s: %.1f GB to %.1f GB in %.0f min\n", name, $1 / 1e9, $2 / 1e9, $3 / 60 }'
done
exit $failed
