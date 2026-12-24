"""Fails if this branch changes a migration its base branch already has, or adds one
that sorts before them. The live database has run the base's migrations and never
runs one again, so either would pass every test yet not reach it.

    python backend/scripts/check_migrations.py [base ref, default origin/main]

Compares commits (HEAD), not the working tree."""

import re
import subprocess
import sys

FOLDER = "backend/supabase/migrations/"


def git(*args: str) -> str:
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout


def migrations(ref: str) -> dict[str, str]:
    """{file name: content hash} of the migrations at a commit."""
    found = {}
    for line in git("ls-tree", "--full-tree", ref, FOLDER).splitlines():
        info, path = line.split("\t")
        if path.endswith(".sql"):
            found[path.removeprefix(FOLDER)] = info.split()[2]
    return found


def problems(base: str) -> list[str]:
    ours, theirs = migrations("HEAD"), migrations(base)
    # What this branch started from: tells its own changes from ones the base made since.
    start = migrations(git("merge-base", base, "HEAD").strip())
    found = []
    for name, content in theirs.items():
        if name not in ours:
            if name in start:
                found.append(f"{name} is on {base}: it can't be deleted or renamed")
        elif ours[name] not in (content, start.get(name)):
            found.append(f"{name} is on {base}: it can't be edited; put the change in a new migration")
    last = max((name[:14] for name in theirs), default="")
    for name in sorted(ours.keys() - theirs.keys() - start.keys()):
        if not re.fullmatch(r"\d{14}_\w+\.sql", name):
            found.append(f"{name}: name it <14 digit timestamp>_<name>.sql")
        elif name[:14] <= last:
            found.append(
                f"{name} must sort after {base}'s last migration ({last}): give it a newer timestamp (if it was "
                "already pushed to the live database, move its entry there too: supabase migration repair)"
            )
    return found


if __name__ == "__main__":
    base = sys.argv[1] if len(sys.argv) > 1 else "origin/main"
    try:
        found = problems(base)
    except subprocess.CalledProcessError as e:
        sys.exit(f"{' '.join(e.cmd)} failed: {e.stderr.strip() or 'no common history'}")
    if found:
        sys.exit("\n".join(found))
    print(f"Migrations OK against {base}")
