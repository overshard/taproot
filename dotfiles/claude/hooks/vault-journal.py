#!/usr/bin/env python3
"""vault-journal.py add VAULT DIR [SESSION] | trim VAULT

add appends the entries a background job left in DIR/YYYY-MM-DD.md to the
vault's journal, with SESSION under each heading so an entry leads back to its
transcript. trim keeps only the newest week of days in index.md, and moves any
day journal/index.md doesn't have there first.
"""
import re
import sys
from datetime import date
from pathlib import Path

DAYS = 7
HEADING = re.compile(r"^## \d\d:\d\d ", re.M)
DAY_LINE = re.compile(r"^- \[\[(\d{4}-\d\d-\d\d)\]\]")
NEW_DAY = """---
title: {d}
created: {d}
updated: {d}
type: journal
tags: [journal, vault]
---

# {d}
"""


def entries(text):
    starts = [m.start() for m in HEADING.finditer(text)]
    return [text[a:b].strip() for a, b in zip(starts, starts[1:] + [len(text)])]


def add(vault, src, session):
    # Everything is checked before anything is written, so a bad file can't leave half a run behind.
    ready = []
    for f in sorted(src.glob("*.md")):
        try:
            day = date.fromisoformat(f.stem)
        except ValueError:
            sys.exit(f"{f.name} isn't a journal day")
        if day > date.today():
            sys.exit(f"{f.name} is in the future")
        found = entries(f.read_text())
        if not found:
            sys.exit(f"{f.name} has no '## HH:MM title' entry")
        ready.append((day, found))
    for day, found in ready:
        path = vault / "journal" / f"{day}.md"
        old = path.read_text() if path.exists() else NEW_DAY.format(d=day)
        new = ""
        for entry in found:
            heading, _, body = entry.partition("\n")
            line = f"\nSession: `{session[:8]}`\n" if session else ""
            new += f"\n{heading}\n{line}\n{body.strip()}\n"
        with path.open("a") as out:
            if not path.stat().st_size:
                out.write(old)
            elif not old.endswith("\n"):
                out.write("\n")
            out.write(new)


def trim(vault):
    index, full = vault / "index.md", vault / "journal" / "index.md"
    lines, listed = index.read_text().splitlines(), full.read_text().splitlines()
    start = lines.index("## Journal")
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    days = {m[1]: l for l in lines[start:end] if (m := DAY_LINE.match(l))}
    have = {m[1] for l in listed if (m := DAY_LINE.match(l))}
    for day in sorted(days.keys() - have):
        at = next((i for i, l in enumerate(listed) if (m := DAY_LINE.match(l)) and m[1] < day), len(listed))
        listed.insert(at, days[day])
    if days.keys() - have:
        full.write_text("\n".join(listed) + "\n")
    keep = set(sorted(days, reverse=True)[:DAYS])
    head = [l for l in lines[start:end] if not DAY_LINE.match(l)]
    while head and not head[-1]:
        head.pop()
    week = [days[d] for d in sorted(keep, reverse=True)]
    new = "\n".join(lines[:start] + head + [""] + week + [""] + lines[end:]) + "\n"
    if new != index.read_text():
        index.write_text(new)


if __name__ == "__main__":
    vault = Path(sys.argv[2])
    if sys.argv[1] == "add":
        add(vault, Path(sys.argv[3]), sys.argv[4] if len(sys.argv) > 4 else "")
    else:
        trim(vault)
