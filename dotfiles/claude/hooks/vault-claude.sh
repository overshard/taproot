#!/bin/sh
#
# vault-claude.sh NAME PROMPT DIR [SESSION]
#
# The headless claude every background vault job runs. It's sonnet on the
# claude.ai login, loads no settings so none of our hooks fire inside it, and
# keeps no transcript so the sweep never reads its own runs back. DIR is the
# job's own directory, which it may read. Journal entries go in DIR/journal and
# get appended here with SESSION on each. Whatever it changed is committed once
# it exits, and one line per run goes to the log.

VAULT=${VAULT:-$HOME/code/memory}
LOG=$HOME/.claude/state/vault-scribe/runs.log
name=$1
prompt=$2
dir=$3
session=$4
here=$(cd "$(dirname "$0")" && pwd)
[ -d "$dir" ] || exit 1
mkdir -p "$dir/journal"

# Subscription usage only, never an API key that leaks in from somewhere.
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN

mkdir -p "$(dirname "$LOG")"
cd "$VAULT" || exit 1
# The transcript quotes text strangers wrote, so it gets no shell at all, reads
# only the vault and DIR, and can't write the files every session loads or
# anything git runs. transcripts/ is full of tool output, so it can't read that. dontAsk refuses whatever isn't listed here.
out=$(claude -p "$prompt" \
    --setting-sources "" \
    --model sonnet \
    --max-turns "${MAX_TURNS:-40}" \
    --tools Read,Edit,Write,Grep,Glob \
    --permission-mode dontAsk \
    --allowedTools "Read(/$VAULT/**)" "Read(/$dir/**)" "Edit(/$VAULT/**)" "Write(/$VAULT/**)" \
        "Edit(/$dir/journal/**)" "Write(/$dir/journal/**)" \
    --disallowedTools "Edit(/$VAULT/.git/**)" "Write(/$VAULT/.git/**)" \
        "Edit(/$VAULT/workspace.md)" "Write(/$VAULT/workspace.md)" \
        "Edit(/$VAULT/client.md)" "Write(/$VAULT/client.md)" \
        "Edit(/$VAULT/CLAUDE.md)" "Write(/$VAULT/CLAUDE.md)" \
        "Edit(/$VAULT/**/CLAUDE*.md)" "Write(/$VAULT/**/CLAUDE*.md)" \
        "Edit(/$VAULT/**/.claude/**)" "Write(/$VAULT/**/.claude/**)" \
        "Read(/$VAULT/transcripts/**)" "Edit(/$VAULT/transcripts/**)" "Write(/$VAULT/transcripts/**)" \
        "Edit(/$VAULT/journal/2*.md)" "Write(/$VAULT/journal/2*.md)" \
        "Edit(/$VAULT/access.md)" "Write(/$VAULT/access.md)" \
        "Edit(/$VAULT/.ignore)" "Write(/$VAULT/.ignore)" \
    --no-session-persistence \
    --output-format json \
    --add-dir "$dir" < /dev/null 2>&1)
status=$?

summary=$(printf '%s' "$out" | jq -c '{turns: .num_turns, error: .is_error, in: .usage.input_tokens, cached: .usage.cache_read_input_tokens, out: .usage.output_tokens}' 2>/dev/null) ||
    summary=$(printf '%s' "$out" | tail -c 300 | tr '\n' ' ')
printf '%s %s exit=%s %s\n' "$(date -Is)" "$name" "$status" "$summary" >> "$LOG"

# Journals are append only and the job is refused them, so this only catches a
# refusal that stops working. A journal that lost lines is put back and the run
# fails, so the scribe doesn't move its mark and files that part again.
for f in $(git -C "$VAULT" diff --numstat -- journal | awk '$2 > 5 {print $3}'); do
    git -C "$VAULT" checkout -q -- "$f"
    printf '%s %s guard restored %s\n' "$(date -Is)" "$name" "$f" >> "$LOG"
    status=1
done
# Only notes go in, not temp files it left behind.
git -C "$VAULT" ls-files -z -o --exclude-standard | grep -zv '\.md$' | (cd "$VAULT" && xargs -0 -r rm -f --)
# A CLAUDE*.md or anything under .claude loads as instructions into later
# sessions, so a change outside the note folders is put back and the run fails.
for f in $( { git -C "$VAULT" diff --name-only HEAD; git -C "$VAULT" ls-files -o --exclude-standard; } | sort -u); do
    case $f in
        CLAUDE*.md|*/CLAUDE*.md|.claude/*|*/.claude/*) ;;
        index.md|open.md|journal/*.md|projects/*.md|topics/*.md|decisions/*.md|people/*.md|roundups/*.md|sources/*.md) continue ;;
    esac
    if git -C "$VAULT" ls-files --error-unmatch -- "$f" > /dev/null 2>&1; then
        git -C "$VAULT" checkout -q HEAD -- "$f"
    else
        rm -f -- "$VAULT/$f"
    fi
    printf '%s %s guard reverted %s\n' "$(date -Is)" "$name" "$f" >> "$LOG"
    status=1
done

# Only a clean run files its entries, since a failed one is read again next time.
if [ "$status" = 0 ]; then
    if err=$(python3 "$here/vault-journal.py" add "$VAULT" "$dir/journal" "$session" 2>&1 && python3 "$here/vault-journal.py" trim "$VAULT" 2>&1); then :; else
        printf '%s %s journal failed %s\n' "$(date -Is)" "$name" "$(printf '%s' "$err" | tail -n 1)" >> "$LOG"
        status=1
    fi
fi

# The commit is made here, since claude has no git. Its last "memory: ..." line
# is the subject, cut down to plain characters.
if [ -n "$(git -C "$VAULT" status --porcelain)" ]; then
    subject=$(printf '%s' "$out" | jq -r '.result // empty' 2>/dev/null | grep '^memory: ' | tail -n 1 | tr -cd 'A-Za-z0-9 :,.()/_-' | cut -c1-72)
    git -C "$VAULT" add -A && git -C "$VAULT" commit -q -m "${subject:-memory: $name}"
fi
exit "$status"
