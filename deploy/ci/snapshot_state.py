#!/usr/bin/env python3
"""Copy only Workbench SQLite databases by the online SQLite backup API."""

import argparse
import os
import sqlite3
import time
from contextlib import closing
from pathlib import Path


def databases(root):
    collections = root / "news-collections"
    candidates = [root / "workbench.sqlite", root / "playground" / "playground.sqlite"]
    if collections.is_dir() and not collections.is_symlink():
        candidates.extend(sorted(collections.glob("*/workbench.sqlite")))
    for source in candidates:
        if source.is_file() and source.resolve() == source:
            yield source


def snapshot(root, destination, seconds):
    deadline = time.monotonic() + seconds

    def progress(_status, _remaining, _total):
        if time.monotonic() >= deadline:
            raise TimeoutError("SQLite backup exceeded its time budget")

    count = 0
    for source in databases(root):
        target = destination / source.relative_to(root)
        target.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(fd)
        with closing(sqlite3.connect(f"{source.as_uri()}?mode=ro", uri=True, timeout=1)) as original:
            with closing(sqlite3.connect(target)) as backup:
                original.backup(backup, pages=128, progress=progress, sleep=0.1)
        count += 1
    return count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    root = args.state.expanduser().resolve(strict=True)
    destination = args.destination.resolve(strict=True)
    if not root.is_dir() or root in (destination, *destination.parents) or any(destination.iterdir()):
        parser.error("The destination must be an empty directory outside Workbench state")
    print(f"Backed up {snapshot(root, destination, 90)} Workbench SQLite databases")


if __name__ == "__main__":
    main()
