# The words every step in setup.sh and home.sh is made of. setup.sh explains how a
# step reads. check_only has to be set before this is read in.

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
        eval "$1" && eval "$test" >/dev/null 2>&1 || { echo "failed  $name"; failed=1; }
    fi
}

# by_hand also does nothing if the check passed. Otherwise it says what to do.
by_hand() {
    [ -n "$passed" ] && return
    echo "wrong   should be: $name. $1"
    drift=1 failed=1
}
