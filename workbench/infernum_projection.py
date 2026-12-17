"""Content-free, read-only view of local Workbench activity for INFERNUM."""
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone
import sqlite3
from threading import Lock
from time import time

from . import store


VERSION = 1
HISTORY_LIMIT = 24
WINDOW_SECONDS = 300
RECENT_SECONDS = 900
RUNNING_SECONDS = 1500
BUCKET_SECONDS = 10
BUCKET_LIMIT = WINDOW_SECONDS // BUCKET_SECONDS + 1


def module(ident, name, group, size, width, height, asset=None):
    return {"id": ident, "name": name, "group": group, "asset": asset or ident,
            "size": size, "width": width, "height": height}


MODULES = (
    module("hermes", "Цитадель Hermes", "core", 5, 174, 197),
    module("archive", "Архив хроник", "data", 3, 116, 112),
    module("models", "Кузница моделей", "compute", 3, 122, 115),
    module("drafts", "Врата черновиков", "compute", 3, 115, 119),
    module("telegram", "Дозор Telegram", "network", 3, 88, 132),
    module("feed", "Хранилище ленты", "data", 3, 108, 97),
    {**module("internet", "Портал Интернет", "network", 3, 88, 76), "asset": None},
)

# Only route templates are retained. The dynamic task identifier, URI and
# query string never enter this projection.
ROUTES = {
    ("GET", "/api/chats/state"): ("chats", "archive", "/api/chats/state"),
    ("GET", "/api/models"): ("models", "models", "/api/models"),
    ("GET", "/api/devils/tasks/{ident}"): ("drafts", "drafts", "/api/devils/tasks/{id}"),
    ("GET", "/api/news/collections"): ("collections", "telegram", "/api/news/collections"),
    ("GET", "/api/feed"): ("feed", "feed", "/api/feed"),
}
CONTRACTS = tuple(("hermes", service, key, f"{method} {public_path}")
                  for (method, _), (key, service, public_path) in ROUTES.items()) + (
    ("telegram", "internet", "telegram-link", "Telegram API · публикации"),
)


def iso(at):
    return datetime.fromtimestamp(at, timezone.utc).isoformat(timespec="seconds")


def timestamp(value):
    try:
        parsed = datetime.fromisoformat(value)
        if parsed.tzinfo is None:
            return None
        return parsed.astimezone(timezone.utc).timestamp()
    except (TypeError, ValueError, OverflowError):
        return None


class EndpointTelemetry:
    """Bounded process-local counters without access logs or per-call payloads."""

    def __init__(self):
        self.lock = Lock()
        self.buckets = {route: deque(maxlen=BUCKET_LIMIT) for route in ROUTES}

    def observe(self, method, template, code, *, at=None):
        route = (method, template)
        if route not in ROUTES or code in (401, 403):
            return
        at = time() if at is None else at
        slot = int(at) // BUCKET_SECONDS
        failed = int(code >= 400)
        with self.lock:
            buckets = self.buckets[route]
            if not buckets or buckets[-1][0] != slot:
                buckets.append([slot, 1, failed, at, failed])
            else:
                bucket = buckets[-1]
                bucket[1] += 1
                bucket[2] += failed
                bucket[3:] = at, failed

    def snapshot(self, at):
        result = {}
        with self.lock:
            for route, buckets in self.buckets.items():
                active = [bucket for bucket in buckets if bucket[3] > at - WINDOW_SECONDS]
                if not active:
                    continue
                latest = max(active, key=lambda bucket: bucket[3])
                key = ROUTES[route][0]
                result[key] = {"status": "fault" if latest[4] else "idle",
                               "requests": sum(bucket[1] for bucket in active),
                               "failures": sum(bucket[2] for bucket in active),
                               "lastObservedAt": iso(latest[3])}
        return result


telemetry = EndpointTelemetry()


@contextmanager
def read_database(path):
    """Open existing data without running the usual schema initialization."""
    conn = None
    try:
        conn = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=.075)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
    except (sqlite3.Error, OSError):
        if conn:
            conn.close()
        conn = None
    try:
        yield conn
    finally:
        if conn:
            conn.close()


def rows(conn, sql, parameters=()):
    if conn is None:
        return None
    try:
        return conn.execute(sql, parameters).fetchall()
    except sqlite3.Error:
        return None


def count(conn, table):
    # Internal callers give fixed, non-user-supplied tables.
    result = rows(conn, f"SELECT count(*) FROM {table}")
    return result[0][0] if result is not None else None


NEWS_LOG = """
SELECT id, at,
  CASE
    WHEN stage='Запуск' AND message='Начат новостной процесс' THEN 'worker.started'
    WHEN stage='Запуск' AND message='Новостной процесс завершён' THEN 'worker.completed'
    WHEN stage='Ошибка' AND level='error' THEN 'worker.failed'
    WHEN stage='Сбор' THEN 'collection.completed'
  END AS kind
FROM events WHERE stage IN ('Запуск','Ошибка','Сбор')
ORDER BY id DESC LIMIT 12
"""
CHAT_LOG = """
SELECT id, at,
  CASE
    WHEN stage='Запуск' AND message='Начат разбор выбранных чатов' THEN 'worker.started'
    WHEN stage='Запуск' AND message='Разбор завершён' THEN 'worker.completed'
    WHEN stage='Ошибка' AND level='error' THEN 'worker.failed'
    WHEN stage='История' AND level='error' THEN 'history.failed'
    WHEN stage='История' THEN 'history.completed'
  END AS kind
FROM chat_events WHERE stage IN ('Запуск','Ошибка','История')
ORDER BY id DESC LIMIT 12
"""
PROCESS_STATUS = {"worker.started": "active", "worker.completed": "idle", "worker.failed": "fault",
                  "collection.completed": "idle", "history.completed": "idle", "history.failed": "fault"}
DRAFT_STATUS = {"queued": "queued", "running": "active", "failed": "fault", "ready": "idle"}
PROJECT_EVENTS = {"stage.activated": "idle", "experiment.requested": "queued", "run.started": "active",
                  "run.completed": "idle", "run.failed": "fault", "run.cancelled": "idle",
                  "promotion.completed": "idle", "promotion.reverted": "idle"}
EVENT_TITLES = {
    "worker.started": "Процесс запущен", "worker.completed": "Процесс завершён", "worker.failed": "Сбой процесса",
    "collection.completed": "Сбор завершён", "history.completed": "Чтение истории завершено",
    "history.failed": "Ошибка чтения истории", "task.queued": "Черновик поставлен в очередь",
    "task.running": "Работа над черновиком начата", "task.failed": "Сбой работы над черновиком",
    "task.ready": "Черновик готов", "stage.activated": "Этап начат", "experiment.requested": "Запрошен эксперимент",
    "run.started": "Эксперимент запущен", "run.completed": "Эксперимент завершён", "run.failed": "Сбой эксперимента",
    "run.cancelled": "Эксперимент отменён", "promotion.completed": "Версия перенесена",
    "promotion.reverted": "Перенос отменён",
}


def event(service, source, ident, at, kind, status):
    when = timestamp(at)
    if when is None or status is None:
        return None
    return {"id": f"{source}:{ident}", "at": iso(when), "serviceId": service,
            "source": source, "type": kind, "status": status, "title": EVENT_TITLES[kind]}


def process_events(conn, service, source, sql):
    return [event(service, source, row["id"], row["at"], row["kind"], PROCESS_STATUS.get(row["kind"]))
            for row in rows(conn, sql) or () if row["kind"] in PROCESS_STATUS]


def draft_events(conn):
    return [event("drafts", "draft_queue", row["id"], row["updated_at"], f"task.{row['status']}",
                  DRAFT_STATUS[row["status"]])
            for row in rows(conn, "SELECT id,status,updated_at FROM devils_tasks ORDER BY id DESC LIMIT 12") or ()
            if row["status"] in DRAFT_STATUS]


def project_events(conn):
    placeholders = ",".join("?" for _ in PROJECT_EVENTS)
    query = f"""SELECT id,at,type FROM events WHERE project_id=? AND actor!='system' AND type IN ({placeholders})
                ORDER BY id DESC LIMIT 12"""
    return [event("hermes", "playground", row["id"], row["at"], row["type"], PROJECT_EVENTS[row["type"]])
            for row in rows(conn, query, ("infernum", *PROJECT_EVENTS)) or ()]


def observed_status(latest, at):
    if not latest:
        return "unavailable"
    status = latest["status"]
    age = at - timestamp(latest["at"])
    freshness = RUNNING_SECONDS if status in ("active", "queued") else RECENT_SECONDS
    # An out-of-order future stamp is not evidence that a worker is alive.
    if not 0 <= age < freshness:
        return "unavailable"
    return status


def service_status(source, history, at, **metrics):
    latest = max((item for item in history if item), default=None, key=event_order)
    return {"status": observed_status(latest, at), "source": source,
            "lastObservedAt": latest["at"] if latest else None,
            "units": [], "unitsAvailable": False, "metrics": metrics}


def event_order(item):
    source, ident = item["id"].rsplit(":", 1)
    return item["at"], source, int(ident)


def measured_edges(counters):
    definitions = []
    activity = {}
    fallback = {"status": "unavailable", "requests": 0, "failures": 0, "lastObservedAt": None}
    for source, target, key, endpoint in CONTRACTS:
        for kind, a, b in (("request", source, target), ("response", target, source)):
            ident = f"{key}-{kind}"
            definitions.append({"id": ident, "from": a, "to": b, "endpoint": endpoint, "type": kind, "weight": 1})
            activity[ident] = {**counters.get(key, fallback), "windowSeconds": WINDOW_SECONDS,
                               "precisionSeconds": BUCKET_SECONDS,
                               "source": "local_http" if key != "telegram-link" else "unavailable"}
    return definitions, activity


def snapshot(*, at=None):
    """Only numeric aggregates, stable IDs and vetted event classifications."""
    at = time() if at is None else at
    with read_database(store.ROOT / "workbench.sqlite") as db:
        news = process_events(db, "telegram", "news_worker", NEWS_LOG)
        archive = process_events(db, "archive", "history_worker", CHAT_LOG)
        drafts = draft_events(db)
        stories = count(db, "stories")
        collections = count(db, "news_collections")
    # The runner can initialize the Playground store; consult its existing
    # database directly so an INFERNUM read never activates the runner.
    with read_database(store.ROOT / "playground" / "playground.sqlite") as db:
        project = project_events(db)
    counters = telemetry.snapshot(at)
    definitions, edges = measured_edges(counters)
    history = sorted((item for item in [*news, *archive, *drafts, *project] if item),
                     key=event_order, reverse=True)[:HISTORY_LIMIT]
    news_lifecycle = [item for item in news if item and item["type"].startswith("worker.")]
    services = {
        "hermes": service_status("gateway_not_observed", [], at),
        "archive": service_status("history_worker", archive, at),
        "models": service_status("model_runtime_not_observed", [], at),
        "drafts": service_status("draft_queue", drafts, at),
        "telegram": service_status("news_worker", news_lifecycle or news, at, collections=collections),
        "feed": service_status("local_story_index", [], at, stories=stories),
        "internet": service_status("external_not_observed", [], at),
    }
    if stories is not None:
        services["feed"]["status"] = "idle"
    return {
        "version": VERSION, "demo": False, "observedAt": iso(at),
        "topologySnapshot": {"version": "workbench-read-v1", "demo": False,
                             "services": [{**item, "units": []} for item in MODULES], "edges": definitions},
        "runtimeState": {"demo": False, "observedAt": iso(at), "services": services, "edges": edges},
        "history": history,
    }
