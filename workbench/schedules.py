"""Owner controls for the registered Workbench jobs in Hermes."""
import fcntl
import json
import re
import subprocess

from . import bridge, chats, config, store

JOBS = {
    "news": "Workbench · Новости HERMES/IT",
    "chats": "Workbench · Важное из переписок",
}
INTERVALS = (1, 2, 3, 4, 6, 8, 12, 24)


def registered_jobs():
    try:
        rows = json.loads((config.hermes_home()/"cron/jobs.json").read_text(encoding="utf-8"))["jobs"]
    except (OSError, ValueError, KeyError, TypeError):
        return {}
    by_id = {row.get("id"):row for row in rows if isinstance(row, dict)}
    jobs = {}
    for application in JOBS:
        try:
            ident = (store.ROOT/f"{application}-job-id").read_text().strip()
        except OSError:
            continue
        if ident and ident in by_id:
            jobs[application] = by_id[ident]
    return jobs


def enabled(job):
    return bool(job.get("enabled") and job.get("state") != "paused")


def expression(interval_hours, hour, minute):
    clock = str(hour) if interval_hours == 24 else "*" if interval_hours == 1 else f"*/{interval_hours}"
    return f"{minute} {clock} * * *"


def describe(application, job):
    raw = job.get("schedule") or {}
    expr = raw.get("expr", "") if isinstance(raw, dict) else ""
    interval, hour, minute = (24, 19, 0) if application == "news" else (1, 0, 15)
    match = re.fullmatch(r"(\d{1,2}) (\*|\*/\d{1,2}|\d{1,2}) \* \* \*", expr)
    if match:
        found_minute, clock = match.groups()
        if clock == "*":
            interval = 1
        elif clock.startswith("*/") and int(clock[2:]) in INTERVALS:
            interval = int(clock[2:])
        elif clock.isdecimal() and int(clock) < 24:
            interval, hour = 24, int(clock)
        minute = int(found_minute)
    active = enabled(job)
    if application == "chats":
        with chats.database() as conn:
            active = active and bool(chats.settings(conn)["enabled"])
    return {"available":bool(job),"enabled":active,"interval_hours":interval,"hour":hour,"minute":minute,
            "expression":expr,"timezone":job.get("timezone") or "Europe/Moscow",
            "next_run":job.get("next_run_at") if active else None}


def configure(application, active, interval, hour, minute):
    with (store.ROOT/"schedule.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        job = registered_jobs().get(application)
        if job is None:
            raise LookupError("Расписание этого чертёнка ещё не подключено в Hermes")
        current = describe(application, job)
        cron = expression(interval,hour,minute)
        def command(*args):
            subprocess.run([str(bridge.HERMES),"cron",*args],capture_output=True,timeout=12,check=True)
        if not active and enabled(job):
            command("pause",job["id"])
        current_fields = (current["interval_hours"],current["hour"],current["minute"])
        if (interval,hour,minute) != current_fields and cron != current["expression"]:
            command("edit",job["id"],"--schedule",cron)
        if active and not enabled(job):
            command("resume",job["id"])
        if application == "chats":
            with chats.database() as conn:
                settings = chats.settings(conn) | {"enabled":active,"interval_hours":interval,"minute":minute}
                conn.execute("INSERT OR REPLACE INTO settings VALUES ('chats',?)",(json.dumps(settings,ensure_ascii=False),))
