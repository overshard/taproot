# The words every step in a setup.sh is made of, with ordinary commands in the quotes:
#
#   step "what should be true"
#   check 'command that succeeds if it already is'
#   fix 'command that makes it true'
#
# The fix only runs when the check fails, and never with --check. A few can't be fixed
# by a script, so they end in by_hand with what to do. In a terminal every step is
# listed, and from a hook only the problems are. check_only has to be set first.

# drift is 1 once anything was wrong, failed is 1 once something couldn't be
# fixed.
drift=0 failed=0

# step only remembers the name, for the lines after it to print.
step() { name=$1; }

# check runs its command, and remembers it and if it passed. eval is what runs
# text as a command, and [ -t 1 ] means only say ok in a terminal.
check() {
    test=$1
    if eval "$1" >/dev/null 2>&1; then
        passed=1
        [ -t 1 ] && echo "ok      $name"
    else
        passed=
    fi
}

# fix does nothing if the check passed. Otherwise it runs its command, or with
# --check only says what's wrong. The check runs again afterwards, since an
# installer that couldn't be downloaded still looks like it worked.
fix() {
    [ -n "$passed" ] && return
    if [ -n "$check_only" ]; then
        echo "drift   should be: $name"
        drift=1
    else
        echo "fixing  $name"
        if eval "$1" && eval "$test" >/dev/null 2>&1; then passed=1; else echo "failed  $name"; failed=1; fi
    fi
}

# by_hand also does nothing if the check passed. Otherwise it says what to do.
by_hand() {
    [ -n "$passed" ] && return
    echo "wrong   should be: $name. $1"
    drift=1 failed=1
}

# or_stop ends the script when the last step is still wrong and nothing after it can
# work without it.
or_stop() { [ -n "$passed" ] || { echo "Stopping here."; exit 1; }; }

# For a small file that belongs to root. $1 is a function that prints what should be in
# it and $2 is where it goes, so: check 'same f /etc/x' and fix 'write f /etc/x'.
same() { [ "$($1)" = "$(cat "$2")" ]; }
write() { $1 | sudo sh -c 'mkdir -p "$(dirname "$0")" && cat > "$0"' "$2"; }

# ask_for asks for something secret and prints it, for a fix to save. $1 says what. Claude
# isn't at a terminal, so it never gets to see one.
ask_for() {
    [ -t 0 ] || { echo "        run this yourself in a terminal, it asks for $1" >&2; return 1; }
    echo "Paste $1, then press Enter and Ctrl+D. It doesn't show as you paste." >&2
    trap 'stty echo; exit 1' INT TERM HUP
    stty -echo
    tr -d '\r'
    stty echo
    trap - INT TERM HUP
}
