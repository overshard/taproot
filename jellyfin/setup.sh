#!/bin/sh
#
# setup.sh
#
# Sets up Jellyfin on the desktop's Windows, for the TVs to play the media on E: from.
# Run it from claude-term on the desktop.
#
#   jellyfin/setup.sh            fix whatever has drifted
#   jellyfin/setup.sh --check    only report drift, exits 1 if there is any
#   jellyfin/setup.sh --remove   uninstall it, keeping the media and its data
#
# Fixing and removing open a Windows admin prompt, and the first run asks there
# for the Jellyfin login, so the password never passes through here.

set -u

case ${1:-} in
    '') mode=fix ;;
    --check) mode=check ;;
    --remove) mode=remove ;;
    *) grep '^#   jellyfin' "$0" | sed 's/^# *//' >&2; exit 2 ;;
esac

here=$(dirname "$(readlink -f "$0")")
powershell=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
[ -x $powershell ] && [ -d /mnt/c ] || { echo "jellyfin: this only works in claude-term on the desktop" >&2; exit 1; }

# Windows programs complain about starting in a WSL folder.
cd /mnt/c || exit 1
temp=$($powershell -NoProfile -Command '[IO.Path]::GetTempPath()' | tr -d '\r')
work=$(mktemp -d "$(wslpath -u "$temp")/jellyfin-setup.XXXXXX") || exit 1
trap 'rm -rf "${work:?}"' EXIT
trap 'exit 1' INT TERM HUP
cp "$here/setup.ps1" "$here/first-run.ps1" "$here/move-libraries.ps1" "$work/"
script=$(wslpath -w "$work/setup.ps1")

if [ $mode = check ]; then
    $powershell -NoProfile -ExecutionPolicy Bypass -File "$script" -Mode check
    exit
fi

echo "Say yes to the admin prompt in Windows, it carries on in the window after that."
SCRIPT=$script MODE=$mode WSLENV=SCRIPT:MODE $powershell -NoProfile -Command '
    $run = "-NoProfile -ExecutionPolicy Bypass -File `"$env:SCRIPT`" -Mode $env:MODE -Owner `"$env:USERDOMAIN\$env:USERNAME`""
    try { exit (Start-Process powershell.exe -Verb RunAs -Wait -PassThru -ArgumentList $run).ExitCode }
    catch { Write-Output "failed  $_"; exit 1 }'
code=$?
[ -f "$work/result.txt" ] && tr -d '\r' < "$work/result.txt"
exit $code
