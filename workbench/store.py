"""SQLite storage for the news module and process console."""
import json
import os
import sqlite3
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

ROOT = Path(os.environ.get("WORKBENCH_STATE", "~/.local/state/hermes-workbench")).expanduser()
DEFAULTS = {"threshold": None, "topics": {}, "notes": "", "send_enabled": True}
SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS login_tickets (hash TEXT PRIMARY KEY, expires REAL NOT NULL);
CREATE TABLE IF NOT EXISTS cursors (channel INTEGER PRIMARY KEY, message INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS posts (
 id INTEGER PRIMARY KEY, channel INTEGER NOT NULL, message INTEGER NOT NULL, title TEXT NOT NULL,
 published TEXT NOT NULL, body TEXT NOT NULL, url TEXT NOT NULL, metadata TEXT NOT NULL,
 UNIQUE(channel,message)
);
CREATE TABLE IF NOT EXISTS stories (
 id INTEGER PRIMARY KEY, post INTEGER UNIQUE NOT NULL REFERENCES posts(id), fingerprint TEXT UNIQUE NOT NULL,
 headline TEXT NOT NULL, summary TEXT NOT NULL, usefulness TEXT NOT NULL, tags TEXT NOT NULL,
 base INTEGER NOT NULL, feedback INTEGER NOT NULL DEFAULT 0,
 original_state TEXT NOT NULL DEFAULT 'pending', explanation_state TEXT NOT NULL DEFAULT 'pending',
 delivery_detail TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS analysis (post INTEGER PRIMARY KEY REFERENCES posts(id), canonical INTEGER REFERENCES stories(id));
CREATE TABLE IF NOT EXISTS events (
 id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 level TEXT NOT NULL, stage TEXT NOT NULL, message TEXT NOT NULL
);
"""


_SCOPED_ROOT = ContextVar("workbench_news_root",default=None)


def root_path():
    return _SCOPED_ROOT.get() or ROOT


@contextmanager
def use_root(path):
    token=_SCOPED_ROOT.set(path)
    try:
        yield
    finally:
        _SCOPED_ROOT.reset(token)


@contextmanager
def system_connection():
    with use_root(ROOT),connection() as conn:
        yield conn


@contextmanager
def connection():
    root=root_path()
    root.mkdir(mode=0o700,parents=True,exist_ok=True)
    conn=sqlite3.connect(root/"workbench.sqlite",timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(SCHEMA)
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def settings(conn):
    value = dict(DEFAULTS)
    value.update((r["key"], json.loads(r["value"])) for r in conn.execute("SELECT * FROM settings"))
    return value


def learned(conn):
    weights = {}
    for row in conn.execute("SELECT tags,feedback FROM stories WHERE feedback != 0 ORDER BY id DESC LIMIT 200"):
        for tag in json.loads(row["tags"]):
            weights[tag] = weights.get(tag, 0) + 4 * row["feedback"]
    return {tag: max(-20, min(20, value)) for tag, value in weights.items()}


def score(base, tags, preferences, memory):
    """Apply explicit weights before learned weights, without an implicit cutoff."""
    contributions = [(tag, preferences["topics"].get(tag, memory.get(tag, 0))) for tag in dict.fromkeys(tags)]
    adjustment = max(-40, min(40, sum(value for _, value in contributions)))
    return {"score": max(0, min(100, base + adjustment)), "base": base,
            "adjustment": adjustment, "weights": dict(contributions)}


def log(stage, message, level="info"):
    with connection() as conn:
        conn.execute("INSERT INTO events(level,stage,message) VALUES (?,?,?)", (level, stage, message))


def story_rows(conn):
    prefs, memory = settings(conn), learned(conn)
    rows = conn.execute("""SELECT s.*,p.title AS channel_title,p.published,p.body,p.url,p.metadata,
                          p.channel,p.message FROM stories s JOIN posts p ON p.id=s.post""")
    for row in rows:
        item = dict(row)
        for key in ("tags", "metadata"):
            item[key] = json.loads(item[key])
        item["rating"] = score(item["base"], item["tags"], prefs, memory)
        yield item
