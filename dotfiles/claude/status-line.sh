#!/bin/bash
# Claude Code status line. Requires bash 5, jq and git.
#
#   usg ▓▓▓▓▓░░░░░ 52% · resets 2h 14m | ctx ▓▓░░░░░░░░ 18% | ~/code/orchard ⎇ main | 3:45 PM ET
#
# Claude Code sends JSON on stdin and cancels this if it's still running at the
# next update, so it calls jq and git once each. On a narrow terminal like the
# phone it drops the bars, then the clock, the reset time and the folder's path.

# One value per line, empty when missing. Usage is only there on a subscription
# and after the first reply.
mapfile -t field < <(jq -r '
    (.workspace.current_dir // .cwd // ""),
    (.context_window.used_percentage // 0 | round),
    (.rate_limits.five_hour.used_percentage // empty | round),
    (.rate_limits.five_hour.resets_at // empty | floor)' 2>/dev/null)
cwd=${field[0]:-$PWD} ctx=${field[1]:-0} usage=${field[2]:-} resets_at=${field[3]:-}

yellow=$'\033[93m' green=$'\033[92m' blue=$'\033[96m' red=$'\033[91m' dim=$'\033[90m' reset=$'\033[0m'

# meter <label> <percent> prints the label, a 10 cell bar and the number, green
# under 50%, yellow under 80% and red above.
meter() {
    local color=$green bar='' i
    (($2 >= 50)) && color=$yellow
    (($2 >= 80)) && color=$red
    if ((level < 1)); then
        for ((i = 10; i <= 100; i += 10)); do
            if (($2 >= i)); then bar+=▓; else bar+=░; fi
        done
        bar+=' '
    fi
    printf '%s' "$dim$1$reset $color$bar$2%$reset"
}

branch=$(git -C "$cwd" symbolic-ref --short -q HEAD 2>/dev/null ||
    git -C "$cwd" rev-parse --short HEAD 2>/dev/null)

folder=$cwd
[[ $cwd == "$HOME" || $cwd == "$HOME"/* ]] && folder="~${cwd#"$HOME"}"

# Always Eastern, whatever the device is set to.
clock=$(TZ=America/New_York date '+%-I:%M %p')

left=''
if [[ -n $resets_at ]]; then
    minutes=$(((resets_at - EPOCHSECONDS) / 60))
    ((minutes < 0)) && minutes=0
    left="$((minutes % 60))m"
    ((minutes >= 60)) && left="$((minutes / 60))h $left"
fi

# render prints the line at $level, where each level up leaves out more.
render() {
    local sep=" $dim|$reset " line=''
    if [[ -n $usage ]]; then
        line=$(meter usg "$usage")
        [[ -n $left ]] && ((level < 3)) && line+=" $dim· resets $left$reset"
        line+=$sep
    fi
    line+=$(meter ctx "$ctx")$sep
    if ((level < 4)); then line+=$green$folder$reset; else line+=$green${folder##*/}$reset; fi
    [[ -n $branch ]] && line+=" $blue⎇ $branch$reset" # U+2387 needs no special font
    ((level < 2)) && line+="$sep$clock ET"
    printf '%s' "$line"
}

# Claude Code sets COLUMNS and wants 4 of them left free.
shopt -s extglob
for level in 0 1 2 3 4; do
    line=$(render)
    plain=${line//$'\033['*([0-9])m/}
    ((${#plain} <= ${COLUMNS:-1000} - 4)) && break
done
printf '%s\n' "$line"
