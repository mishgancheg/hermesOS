"""Owner-managed Hermes cron jobs with explicit, persisted ownership."""
import fcntl
import json
import re
import subprocess
import threading
from contextlib import contextmanager

from . import bridge, chats, config, schedules, store

PROTECTED = frozenset({"72add6b53f9f", "1088d91a7ee5", "a72211851670"})
CHATS_JOB = "a72211851670"
ID = re.compile(r"[0-9a-f]{12}")


def jobs():
    path = config.hermes_home() / "cron/jobs.json"
    try:
        return {row["id"]: row for row in json.loads(path.read_text())["jobs"]}
    except FileNotFoundError:
        return {}


def ownership():
    path = store.ROOT / "agents-owned"
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return path


def managed(ident):
    return bool(ID.fullmatch(ident) and ident not in PROTECTED
                and (ownership() / ident).is_file())


def describe(job):
    raw = job.get("schedule") or {}
    expr = raw.get("expr", "") if isinstance(raw, dict) else str(raw)
    interval = hour = minute = None
    match = re.fullmatch(r"(\d{1,2}) (\*|\*/\d{1,2}|\d{1,2}) \* \* \*", expr)
    if match:
        minute = int(match[1])
        clock = match[2]
        if clock == "*":
            interval = 1
        elif clock.startswith("*/"):
            interval = int(clock[2:])
        else:
            interval, hour = 24, int(clock)
    result = {key: job.get(key) for key in (
        "id", "name", "next_run_at", "last_run_at", "last_status", "deliver", "prompt", "script")}
    result.update(schedule={"expression": expr, "interval_hours": interval, "hour": hour,
                            "minute": minute, "timezone": job.get("timezone")},
                  enabled=schedules.enabled(job), paused=job.get("state") == "paused",
                  managed=managed(job["id"]),
                  telegram_agent=str(job.get("deliver") or "").startswith("telegram:")
                  or "workbench-chats" in str(job.get("script") or ""))
    return result


def detail(ident):
    job = jobs().get(ident)
    if job is None:
        raise LookupError("Агент не найден")
    result = describe(job)
    if ident == CHATS_JOB:
        with chats.database() as conn:
            cfg = chats.settings(conn)
            meta = {row["id"]: row for row in chats.selected_meta(conn, cfg)}
            result["settings"] = cfg | {"sources": [
                meta.get(i) or chats.CATALOG.get(i) or {"id": i, "title": str(i)}
                for i in cfg["selected"]]}
    return result


def listing():
    return {"items": [describe(row) for row in sorted(
        jobs().values(), key=lambda row: row["id"] != CHATS_JOB)]}


@contextmanager
def locked():
    store.ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (store.ROOT / "schedule.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def command(*args):
    return subprocess.run([str(bridge.HERMES), "cron", *args], capture_output=True,
                          text=True, timeout=30, check=True).stdout


def create(name, prompt, interval_hours, hour, minute, deliver):
    with locked():
        before = jobs()
        output = command("create", "--name", name, "--deliver", deliver,
                         "--failure-deliver", "local", "--timezone", "Europe/Moscow",
                         "--catch-up", "off", "--",
                         schedules.expression(interval_hours, hour, minute), prompt)
        match = re.search(r"Created job: ([0-9a-f]{12})", output)
        if not match or match[1] in before or match[1] not in jobs():
            raise RuntimeError("Hermes не подтвердил создание агента")
        ident = match[1]
        (ownership() / ident).touch(mode=0o600, exist_ok=False)
        return detail(ident)


def mutate(ident, action, expression=None):
    with locked():
        if not managed(ident):
            raise PermissionError("Агент доступен только для просмотра")
        job = jobs().get(ident)
        if job is None:
            raise LookupError("Агент не найден")
        # A manual execution holds this lock until the CLI exits.
        with (ownership() / (ident + ".lock")).open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise RuntimeError("Агент уже выполняется") from error
            if action == "run":
                with (ownership() / (ident + ".run.log")).open("w") as log:
                    process = subprocess.Popen([str(bridge.HERMES), "cron", "run", ident],
                                               stdout=log, stderr=subprocess.STDOUT,
                                               pass_fds=(lock.fileno(),), start_new_session=True)
                threading.Thread(target=process.wait, daemon=True).start()
                return {"id": ident, "accepted": True}
            if action == "toggle":
                command("pause" if schedules.enabled(job) else "resume", ident)
            elif action == "schedule":
                command("edit", ident, "--schedule", expression)
            elif action == "remove":
                command("remove", ident)
                (ownership() / ident).unlink()
                return {"id": ident, "removed": True}
            return detail(ident)
