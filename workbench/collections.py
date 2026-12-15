"""News collections, each with its own local database and backfill cursor."""
import json
import os
import re
import secrets
from contextlib import contextmanager

from . import store

DEFAULT_ID = "main"
DEFAULT_FOLDER = int(os.environ.get("WORKBENCH_DEFAULT_FOLDER_ID", "0"))
KEY = re.compile(r"[a-z0-9][a-z0-9-]{0,40}\Z")
SCHEMA = """
CREATE TABLE IF NOT EXISTS news_collections (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, sources TEXT NOT NULL
);
"""
LOCAL_SCHEMA = """
CREATE TABLE IF NOT EXISTS news_backfill (
 channel INTEGER PRIMARY KEY, oldest_id INTEGER NOT NULL, oldest_at TEXT, exhausted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS news_sources_meta (
 channel INTEGER PRIMARY KEY, title TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS news_history_posts (post INTEGER PRIMARY KEY REFERENCES posts(id));
CREATE TABLE IF NOT EXISTS news_history_runs (
 id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL,
 channel INTEGER, finished_at TEXT, result TEXT
);
"""


def registry(conn):
    conn.executescript(SCHEMA)
    conn.execute("INSERT OR IGNORE INTO news_collections VALUES(?,?,?)",
                 (DEFAULT_ID,"HERMES/IT",json.dumps([{"kind":"folder","id":DEFAULT_FOLDER,"title":"HERMES/IT"}] if DEFAULT_FOLDER else [])))
    return [dict(row) | {"sources":json.loads(row["sources"])}
            for row in conn.execute("SELECT id,title,sources FROM news_collections ORDER BY rowid")]


def all_collections():
    with store.system_connection() as conn:
        return registry(conn)


def load(ident):
    if not KEY.fullmatch(ident or ""):
        raise ValueError("Недействительный ID сборки")
    row=next((x for x in all_collections() if x["id"]==ident),None)
    if row is None:
        raise ValueError("Сборка не найдена")
    return row


def save(title,sources,ident=None):
    if not sources:
        raise ValueError("Выбери папку или канал")
    unique={(source["kind"],source["id"]):source for source in sources}
    created=ident is None
    previous=load(ident) if not created else None
    ident=ident or "set-"+secrets.token_hex(4)
    with store.system_connection() as conn:
        registry(conn)
        conn.execute("""INSERT INTO news_collections VALUES(?,?,?)
            ON CONFLICT(id) DO UPDATE SET title=excluded.title,sources=excluded.sources""",
            (ident,title,json.dumps(list(unique.values()),ensure_ascii=False)))
    if created or {(s["kind"],s["id"]) for s in previous["sources"]} != set(unique):
        with scope(ident),store.connection() as conn:
            initialize_local(conn)
            conn.execute("DELETE FROM news_sources_meta")
            if created:
                conn.execute("INSERT OR IGNORE INTO settings VALUES ('read_enabled','false')")
    return load(ident)


@contextmanager
def scope(ident):
    config=load(ident)
    target=store.ROOT if ident==DEFAULT_ID else store.ROOT/"news-collections"/ident
    with store.use_root(target):
        yield config


def initialize_local(conn):
    conn.executescript(LOCAL_SCHEMA)


def depth_settings(conn):
    settings=store.settings(conn)
    return {"depth":settings.get("history_depth",30),"overrides":settings.get("history_overrides",{})}


def depth_snapshot(conn, config=None):
    initialize_local(conn)
    settings=depth_settings(conn)
    fields = [dict(r) for r in conn.execute("""WITH combined AS (
        SELECT channel,title FROM news_sources_meta UNION ALL
        SELECT channel,max(title) FROM posts GROUP BY channel)
        SELECT c.channel AS id,min(c.title) AS title,
         coalesce(b.oldest_at,(SELECT min(p.published) FROM posts p WHERE p.channel=c.channel)) AS oldest_at,
         coalesce(b.exhausted,0) AS exhausted
        FROM combined c LEFT JOIN news_backfill b ON b.channel=c.channel GROUP BY c.channel ORDER BY title""")]
    if config is not None:
        direct={s["id"]:s["title"] for s in config["sources"] if s["kind"]=="channel"}
        resolved={row["channel"] for row in conn.execute("SELECT channel FROM news_sources_meta")}
        folder_selected=any(s["kind"]=="folder" for s in config["sources"])
        allowed=set(direct) | (resolved if folder_selected else set())
        fields=[item for item in fields if item["id"] in allowed]
        missing=set(direct)-{item["id"] for item in fields}
        fields.extend({"id":ident,"title":direct[ident],"oldest_at":None,"exhausted":0} for ident in missing)
        fields.sort(key=lambda item:(item["title"].casefold(),item["id"]))
    for item in fields:
        item["depth"]=settings["overrides"].get(str(item["id"]),settings["depth"])
    dates=[r["oldest_at"] for r in fields if r["oldest_at"]]
    row=conn.execute("SELECT * FROM news_history_runs ORDER BY id DESC LIMIT 1").fetchone()
    last=dict(row) if row else None
    if last:
        last["result"]=json.loads(last["result"]) if last["result"] else []
    return {"settings":settings,"oldest_at":min(dates,default=None),"sources":fields,"last_run":last}


def save_depth(conn,depth,overrides,config=None):
    initialize_local(conn)
    ids={str(i["id"]) for i in depth_snapshot(conn,config)["sources"]}
    if any(key not in ids for key in overrides):
        raise ValueError("Выбран неизвестный канал")
    # Keep settings for channels that may return to the collection later.
    inactive={key:value for key,value in depth_settings(conn)["overrides"].items() if key not in ids}
    overrides=inactive | overrides
    for key,value in (("history_depth",depth),("history_overrides",overrides)):
        conn.execute("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                     (key,json.dumps(value)))
