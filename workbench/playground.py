"""Durable project workspaces and a bounded, resumable local experiment runner."""

import base64
import binascii
import hashlib
import heapq
import io
import json
import mimetypes
import sqlite3
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit
from uuid import uuid4


MANIFEST = Path(__file__).resolve().parents[1] / "static/playground-infernum/manifest.json"
MANIFEST_REVISIONS = (("rework", "p0-rework-manifest"), ("districts", "p0-districts-manifest"),
                      ("adaptive", "p0-adaptive-manifest"), ("terrain", "p0-terrain-lab-manifest"),
                      ("art-study", "p2-art-study-manifest"),
                      ("citadel-book", "p3-citadel-book-manifest"),
                      ("operations-p4", "p4-operations-manifest"), ("operations-p5", "p5-operations-manifest"),
                      ("operations-p6", "p6-operations-manifest"), ("operations-p7", "p7-operations-manifest"),
                      ("operations-p8", "p8-operations-manifest"))
INFERNUM_BOARD_REVISION = "infernum-stage-order-v1"
INFERNUM_MAP_STUDIES = ("p0-a-districts", "p0-adaptive-a", "p0-adaptive-b", "p0-adaptive-c", "p0-terrain-lab")
SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
 kind TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(kind,id)
);
CREATE INDEX IF NOT EXISTS records_project ON records(project_id,kind);
CREATE TABLE IF NOT EXISTS blobs (checksum TEXT PRIMARY KEY, content BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS events (
 id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL, at TEXT NOT NULL,
 actor TEXT NOT NULL, correlation_id TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_project ON events(project_id,id);
CREATE TABLE IF NOT EXISTS requests (
 actor TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, response TEXT NOT NULL,
 PRIMARY KEY(actor,id)
);
CREATE TABLE IF NOT EXISTS installations (
 project_id TEXT NOT NULL, target_id TEXT NOT NULL, slot TEXT NOT NULL,
 promotion_id TEXT NOT NULL, PRIMARY KEY(project_id,target_id,slot)
);
CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS board_orders (project_id TEXT PRIMARY KEY, ordering TEXT NOT NULL);
"""
COLLECTIONS = {
    "stage": "stages", "requirement": "requirements", "reference": "references", "skill": "skills",
    "skill_set": "skill_sets", "experiment": "experiments", "run": "runs", "variant": "variants",
    "artifact": "artifacts", "review": "reviews", "comment": "comments", "decision": "decisions",
    "approved_version": "approved_versions", "promotion": "promotions", "proposal": "proposals",
}
DEVILS_PROJECT = "infernum"
DEVILS_TARGET = "workbench-devils"
DEVILS_SLOT = "citadel"
DEVILS_VARIANT = "p7-citadel-release-candidate"
DEVILS_PREVIEW = "p7-operations-preview"
DEVILS_PREVIEW_SHA256 = "42f2fc83d20485657c940de2bfab358e061cf35ebbd433f0a17ddd1829e5426e"
DEVILS_DEMOLITION_VARIANT = "p8-citadel-demolition"
DEVILS_DEMOLITION_PREVIEW = "p8-operations-preview"
DEVILS_DEMOLITION_SHA256 = "51bbffe9be0b85c6e99d1a0f654270198553dadac1b6196b2e6a56050037faa2"
TARGETS = (
    {"id": "component-library", "title": "Библиотека компонентов", "kind": "local-library",
     "description": "Регистрация версии в локальной библиотеке Playground."},
    {"id": "workbench-staging", "title": "Рабочий стол · staging", "kind": "local-staging",
     "description": "Изолированный staging Playground с выгружаемым пакетом для Workbench."},
    {"id": DEVILS_TARGET, "title": "Черти · Карта цитадели", "kind": "local-game",
     "description": "Открывает утверждённую карту INFERNUM в приложении «Черти».",
     "variant_ids": (DEVILS_VARIANT, DEVILS_DEMOLITION_VARIANT)},
)
STAGES = (
    ("Исследование и художественное направление", "Четыре сопоставимых варианта, артефакты и критерии выбора.", ()),
    ("Прототип карты", "Seed, геометрия, правила размещения, навигация и туман.", ("p0",)),
    ("Художественные ассеты", "Тайлы, лава, растения, руины, здания, персонажи I–III и атласы.", ("p0",)),
    ("Карта, свиток и меню", "Живые пробы компонентов, адаптивность и управление.", ("p1", "p2")),
    ("Иерархия и журнал системы", "Интерактивная иерархия и история событий с фильтрами.", ("p3",)),
    ("Строительство, агенты и город", "Кандидаты, реестр агентов и журнал сохранённых изменений.", ("p3",)),
    ("Интеграция с Workbench", "Источники модулей, телеметрии и событий. Проверка контрактов.", ("p4", "p5")),
    ("Полировка и подготовка внедрения", "Проверка, производительность, миграция и откат.", ("p6",)),
)
RUNTIME = {
    "id": "local", "title": "Локальный исполнитель", "version": 1,
    "description": "Фиксирует входы и создаёт отчёт. Для исходных экспериментов P0 проверяет и переиздаёт зарегистрированные результаты.",
    "coding_agent_available": False,
}
MAX_UPLOAD = 1024 * 1024
MAX_TRUSTED_FILE = 12 * MAX_UPLOAD
UPLOAD_TYPES = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/svg+xml",
                          "text/plain", "text/markdown", "text/html", "text/css", "text/javascript",
                          "application/json", "application/pdf", "application/zip", "video/mp4", "video/webm"})
FILE_SIGNATURES = {"image/png": b"\x89PNG\r\n\x1a\n", "image/jpeg": b"\xff\xd8\xff", "image/gif": b"GIF8",
                   "video/webm": b"\x1a\x45\xdf\xa3", "application/pdf": b"%PDF-", "application/zip": b"PK"}
SCORES = frozenset({"style", "retro", "readability", "semantics", "interaction", "mobile", "feasibility", "performance"})
BOARD_KINDS = ("variant", "reference", "artifact")
HERMES_ACTIONS = frozenset({"project.create", "stage.add", "stage.update", "variant.create", "variant.update",
                           "proposal.submit", "requirement.add", "reference.add", "reference.update", "comment.add",
                           "artifact.upload", "artifact.update", "artifact.version", "board.reorder", "experiment.create",
                           "review.submit", *(f"{kind}.{op}" for kind in BOARD_KINDS for op in ("archive", "restore"))})


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def clean(value, label, limit, required=True):
    if not isinstance(value, str):
        raise ValueError(f"{label}: ожидается текст")
    value = value.strip()
    if len(value) > limit or "\0" in value or (required and not value):
        raise ValueError(f"{label}: допустимо от {int(required)} до {limit} символов")
    return value


def field(payload, key, limit=4000, required=False):
    value = payload.get(key, "")
    return clean(value, key, limit, required)


def sequence(values, label, limit=32, item_limit=500):
    if not isinstance(values, list) or len(values) > limit:
        raise ValueError(f"{label}: ожидается список из не более {limit} элементов")
    return [clean(value, label, item_limit) for value in values]


def fields(payload, keys):
    return {key: sequence(payload.get(key, []), key) for key in keys}


def record(conn, kind, key, project_id=None):
    key = clean(key, f"{kind}.id", 100)
    row = conn.execute("SELECT project_id,data FROM records WHERE kind=? AND id=?", (kind, key)).fetchone()
    if not row or (project_id is not None and row["project_id"] != project_id):
        raise ValueError(f"Запись {kind} не найдена в проекте")
    return json.loads(row["data"])


def items(conn, kind, project_id=None):
    if project_id is None:
        rows = conn.execute("SELECT data FROM records WHERE kind=? ORDER BY rowid", (kind,))
    else:
        rows = conn.execute("SELECT data FROM records WHERE kind=? AND project_id=? ORDER BY rowid", (kind, project_id))
    return [json.loads(row[0]) for row in rows]


def save(conn, kind, value):
    conn.execute("""INSERT INTO records(kind,id,project_id,data) VALUES (?,?,?,?)
        ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data""",
        (kind, value["id"], value["project_id"], encode(value)))
    return value


def new_item(conn, collection, project_id, *, key=None, at=None, **data):
    key = key or uuid4().hex
    at = at or now()
    return save(conn, collection, {**data, "id": key, "project_id": project_id or key,
                                    "created_at": at, "updated_at": at})


def change(conn, kind, value, **data):
    return save(conn, kind, {**value, **data, "updated_at": now()})


def event(conn, scope_id, name, actor, correlation, **data):
    conn.execute("INSERT INTO events(project_id,type,at,actor,correlation_id,data) VALUES (?,?,?,?,?,?)",
                 (scope_id, name, now(), actor, correlation, encode(data)))


def event_list(conn, after, project_id, limit, *, recent=False):
    condition = "id>?"
    args = [after]
    if project_id is not None:
        condition += " AND project_id=?"
        args.append(project_id)
    order = "DESC" if recent else "ASC"
    rows = conn.execute(f"SELECT * FROM events WHERE {condition} ORDER BY id {order} LIMIT ?", (*args, limit))
    return [{**row, "data": json.loads(row["data"])} for row in rows]


def artifact_data(conn, project_id, content, *, filename, mime_type, artifact_type, title,
                  key=None, stage_id=None, variant_id=None, run_id=None, trusted=False,
                  license="", provenance="", **metadata):
    digest = checksum(content)
    conn.execute("INSERT OR IGNORE INTO blobs(checksum,content) VALUES (?,?)", (digest, content))
    key = key or uuid4().hex
    metadata = {"version": 1, "parent_artifact_id": None, "superseded_by": None,
                "review_status": "draft", **metadata}
    return new_item(conn, "artifact", project_id, key=key, title=title, filename=filename,
                    mime_type=mime_type, type=artifact_type, checksum=digest, size=len(content),
                    stage_id=stage_id, variant_id=variant_id, run_id=run_id, trusted=trusted,
                    license=license, provenance=provenance, url=f"/api/playground/artifacts/{key}", **metadata)


def blob(conn, digest):
    row = conn.execute("SELECT content FROM blobs WHERE checksum=?", (digest,)).fetchone()
    if row is None:
        raise ValueError("Файл артефакта отсутствует")
    return row[0]


def linked(conn, project_id, kind, value):
    return record(conn, kind, value, project_id)["id"] if value not in (None, "") else None


def linked_many(conn, project_id, kind, values):
    values = sequence(values, f"{kind}_ids", limit=24, item_limit=100)
    if kind == "skill":
        project_id = None
    return [record(conn, kind, value, project_id)["id"] for value in dict.fromkeys(values)]


def scope_links(conn, project_id, payload):
    link = {f"{kind}_id": linked(conn, project_id, kind, payload.get(f"{kind}_id"))
            for kind in ("stage", "variant", "artifact")}
    if link["artifact_id"]:
        artifact = record(conn, "artifact", link["artifact_id"], project_id)
        if link["variant_id"] and artifact.get("variant_id") != link["variant_id"]:
            raise ValueError("Артефакт принадлежит другому варианту")
        link["variant_id"] = artifact.get("variant_id")
        if link["stage_id"] and artifact.get("stage_id") and artifact["stage_id"] != link["stage_id"]:
            raise ValueError("Артефакт принадлежит другому этапу")
        link["stage_id"] = link["stage_id"] or artifact.get("stage_id")
    if link["variant_id"]:
        variant_stage = record(conn, "variant", link["variant_id"], project_id)["stage_id"]
        if link["stage_id"] and link["stage_id"] != variant_stage:
            raise ValueError("Вариант принадлежит другому этапу")
        link["stage_id"] = variant_stage
    return link


def run_parameters(value):
    if not isinstance(value, dict) or len(value) > 24:
        raise ValueError("parameters: ожидается объект с не более 24 параметрами")
    for key, setting in value.items():
        clean(key, "parameter", 64)
        normalized = key.lower().replace("-", "_").replace(" ", "_")
        if any(secret in normalized for secret in ("secret", "token", "password", "api_key", "apikey",
                                                    "access_key", "credential", "cookie", "authorization")):
            raise ValueError("Секреты нельзя записывать в параметры запуска")
        if setting is not None and type(setting) not in (str, int, float, bool):
            raise ValueError("Значение параметра должно быть строкой, числом или логическим значением")
        if isinstance(setting, str):
            clean(setting, "parameter", 512, False)
    if len(encode(value)) > 4096:
        raise ValueError("Параметры занимают более 4096 символов")
    return value


def seed_value(value):
    if value is not None and (type(value) is not int or not -(2 ** 31) <= value < 2 ** 31):
        raise ValueError("Seed должен быть целым 32-битным числом")
    return value


def run_times(run, finished):
    started = run.get("started_at")
    duration = datetime.fromisoformat(finished) - datetime.fromisoformat(started) if started else None
    return {"finished_at": finished, "duration_ms": max(0, round(duration.total_seconds() * 1000)) if duration else None}


def project_create(conn, _, payload, actor):
    project = new_item(conn, "project", None, title=field(payload, "title", 100, True),
                       description=field(payload, "description", required=True),
                       type=field(payload, "type", 64) or "experiment", current_stage_id=None, actor=actor,
                       **fields(payload, ("goals", "constraints", "criteria")))
    event(conn, project["id"], "project.created", actor, project["id"], project_id=project["id"])
    return project


def stage_add(conn, project, payload, actor):
    project_id = project["id"]
    depends_on = linked_many(conn, project_id, "stage", payload.get("depends_on", []))
    stage = new_item(conn, "stage", project_id, title=field(payload, "title", 100, True),
                     description=field(payload, "description"), depends_on=depends_on, actor=actor,
                     status="planned" if project["current_stage_id"] else "active",
                     **fields(payload, ("criteria",)))
    if not project["current_stage_id"]:
        change(conn, "project", project, current_stage_id=stage["id"])
    event(conn, project_id, "stage.added", actor, stage["id"], stage_id=stage["id"])
    return stage


def topological_order(stages):
    positions = {item["id"]: index for index, item in enumerate(stages)}
    dependents = {key: [] for key in positions}
    counts = {}
    for item in stages:
        counts[item["id"]] = len(item["depends_on"])
        for key in item["depends_on"]:
            if key not in dependents:
                raise ValueError("Зависимость указывает на неизвестный этап")
            dependents[key].append(item["id"])
    ready = [(positions[key], key) for key, count in counts.items() if not count]
    heapq.heapify(ready)
    ordered = []
    while ready:
        _, key = heapq.heappop(ready)
        ordered.append(key)
        for child in dependents[key]:
            counts[child] -= 1
            if not counts[child]:
                heapq.heappush(ready, (positions[child], child))
    if len(ordered) != len(stages):
        raise ValueError("Зависимости этапов образуют цикл")
    return ordered


def stage_update(conn, project, payload, actor):
    project_id = project["id"]
    stage = record(conn, "stage", payload.get("stage_id"), project_id)
    updates = {key: field(payload, key, limit, required=key == "title")
               for key, limit in (("title", 100), ("description", 4000)) if key in payload}
    if "criteria" in payload:
        updates.update(fields(payload, ("criteria",)))
    if "depends_on" in payload:
        updates["depends_on"] = linked_many(conn, project_id, "stage", payload["depends_on"])
        topological_order([({**item, **updates} if item["id"] == stage["id"] else item)
                           for item in items(conn, "stage", project_id)])
    updated = change(conn, "stage", stage, **updates)
    event(conn, project_id, "stage.updated", actor, stage["id"], stage_id=stage["id"])
    return updated


def stage_activate(conn, project, payload, actor):
    project_id = project["id"]
    stage = record(conn, "stage", payload.get("stage_id"), project_id)
    if any(record(conn, "stage", key, project_id)["status"] != "approved" for key in stage["depends_on"]):
        raise ValueError("Утвердите этапы, от которых зависит выбранный этап")
    change(conn, "project", project, current_stage_id=stage["id"])
    event(conn, project_id, "stage.activated", actor, stage["id"], stage_id=stage["id"])
    return stage if stage["status"] == "approved" else change(conn, "stage", stage, status="active")


def requirement_add(conn, project, payload, actor):
    project_id = project["id"]
    requirement = new_item(conn, "requirement", project_id, title=field(payload, "title", 140, True),
                           description=field(payload, "description"),
                           stage_id=linked(conn, project_id, "stage", payload.get("stage_id")), actor=actor)
    event(conn, project_id, "requirement.added", actor, requirement["id"], requirement_id=requirement["id"])
    return requirement


def reference_add(conn, project, payload, actor):
    project_id = project["id"]
    url = field(payload, "url", 2048)
    if url:
        parts = urlsplit(url)
        if parts.scheme not in {"http", "https"} or not parts.hostname or parts.username is not None:
            raise ValueError("Укажите ссылку HTTP или HTTPS без данных для входа")
    links = scope_links(conn, project_id, payload)
    if not url and not links["artifact_id"]:
        raise ValueError("Укажите источник или загруженный артефакт")
    reference = new_item(conn, "reference", project_id, title=field(payload, "title", 140, True),
                         description=field(payload, "description"), url=url, actor=actor,
                         license=field(payload, "license", 120),
                         tags=sequence(payload.get("tags", []), "tags", 12, 72), **links)
    event(conn, project_id, "reference.added", actor, reference["id"], reference_id=reference["id"])
    return reference


def comment_add(conn, project, payload, actor):
    project_id = project["id"]
    link = scope_links(conn, project_id, payload)
    region = payload.get("region")
    if region is not None:
        if not link["artifact_id"] or not isinstance(region, dict) or set(region) not in ({"x", "y"}, {"x", "y", "w", "h"}):
            raise ValueError("Укажите координаты точки или прямоугольника на артефакте")
        if any(type(value) not in (int, float) or not 0 <= value <= 1 for value in region.values()):
            raise ValueError("Координаты области должны быть от 0 до 1")
        if region["x"] + region.get("w", 0) > 1.00001 or region["y"] + region.get("h", 0) > 1.00001:
            raise ValueError("Область выходит за границы изображения")
    comment = new_item(conn, "comment", project_id, text=field(payload, "text", required=True),
                       actor=actor, region=region, **link)
    event(conn, project_id, "comment.added", actor, comment["id"], comment_id=comment["id"], **link)
    return comment


def proposal_submit(conn, project, payload, actor):
    project_id = project["id"]
    proposal = new_item(conn, "proposal", project_id, title=field(payload, "title", 140, True),
                        description=field(payload, "description", required=True),
                        kind=field(payload, "type", 64) or "proposal", status="open", actor=actor,
                        **scope_links(conn, project_id, payload))
    event(conn, project_id, "proposal.submitted", actor, proposal["id"], proposal_id=proposal["id"])
    return proposal


def proposal_resolve(conn, project, payload, actor):
    project_id = project["id"]
    proposal = record(conn, "proposal", payload.get("proposal_id"), project_id)
    status = payload.get("status")
    if status not in ("accepted", "declined") or proposal["status"] != "open":
        raise ValueError("Выберите открытое предложение и решение по нему")
    event(conn, project_id, "proposal.resolved", actor, proposal["id"], proposal_id=proposal["id"], status=status)
    return change(conn, "proposal", proposal, status=status, resolution=field(payload, "text"))


def skill_set_add(conn, project, payload, _):
    project_id = project["id"]
    selected = linked_many(conn, project_id, "skill", payload.get("skill_ids", []))
    if not selected:
        raise ValueError("Выберите хотя бы один скилл")
    return new_item(conn, "skill_set", project_id, title=field(payload, "title", 140, True),
                    description=field(payload, "description"), skill_ids=selected, version=1)


def experiment_create(conn, project, payload, actor):
    project_id = project["id"]
    parent = linked(conn, project_id, "variant", payload.get("parent_variant_id"))
    stage = linked(conn, project_id, "stage", payload.get("stage_id"))
    if "stage_id" not in payload:
        stage = record(conn, "variant", parent, project_id)["stage_id"] if parent else project["current_stage_id"]
    skill_set_id = linked(conn, project_id, "skill_set", payload.get("skill_set_id"))
    skill_ids = payload.get("skill_ids", [])
    if skill_set_id:
        skill_ids = record(conn, "skill_set", skill_set_id, project_id)["skill_ids"]
    review_id = linked(conn, project_id, "review", payload.get("review_id"))
    if review_id and record(conn, "review", review_id, project_id)["variant_id"] != parent:
        raise ValueError("Ревью относится к другому варианту")
    experiment = new_item(conn, "experiment", project_id, title=field(payload, "title", 140, True),
                          description=field(payload, "description", required=True), stage_id=stage,
                          actor=actor,
                          parent_variant_id=parent, review_id=review_id, skill_set_id=skill_set_id,
                          skill_ids=linked_many(conn, project_id, "skill", skill_ids),
                          input_ids=linked_many(conn, project_id, "artifact", payload.get("input_ids", [])),
                          reference_ids=linked_many(conn, project_id, "reference", payload.get("reference_ids", [])),
                          seed=seed_value(payload.get("seed")), parameters=run_parameters(payload.get("parameters", {})),
                          executor=RUNTIME["id"], fixture_variant_id=None, version=1)
    event(conn, project_id, "experiment.created", actor, experiment["id"], experiment_id=experiment["id"])
    return experiment


def run_context(conn, project, experiment, seed, parameters):
    project_id = project["id"]
    stage_id = experiment["stage_id"]
    references = items(conn, "reference", project_id)
    reference_ids = experiment.get("reference_ids", [])
    if reference_ids:
        references = [record(conn, "reference", key, project_id) for key in reference_ids]
    else:
        references = [item for item in references if item.get("stage_id") in (None, stage_id)]
    input_ids = list(experiment["input_ids"])
    parent = experiment["parent_variant_id"]
    if parent:
        input_ids.extend(item["id"] for item in items(conn, "artifact", project_id)
                         if item["variant_id"] == parent and item["type"] != "package")
    input_ids.extend(item["artifact_id"] for item in references if item.get("artifact_id"))
    return {
        "project": project, "experiment": experiment,
        "stage": record(conn, "stage", stage_id, project_id) if stage_id else None,
        "requirements": [item for item in items(conn, "requirement", project_id) if item["stage_id"] in (None, stage_id)],
        "references": references, "skills": [record(conn, "skill", key) for key in experiment["skill_ids"]],
        "skill_set": record(conn, "skill_set", experiment["skill_set_id"], project_id) if experiment["skill_set_id"] else None,
        "inputs": [record(conn, "artifact", key, project_id) for key in dict.fromkeys(input_ids)],
        "review": record(conn, "review", experiment["review_id"], project_id) if experiment.get("review_id") else None,
        "model": None, "executor": {"id": RUNTIME["id"], "version": RUNTIME["version"]},
        "seed": seed, "parameters": parameters,
    }


def queue_run(conn, project, experiment, seed, parameters, actor, previous=None):
    project_id = project["id"]
    context = previous["context"] if previous else run_context(conn, project, experiment, seed, parameters)
    context = {**context, "seed": seed, "parameters": parameters,
               "executor": {"id": RUNTIME["id"], "version": RUNTIME["version"]}}
    if len(encode(context).encode("utf-8")) > 256 * 1024:
        raise ValueError("Контекст задания занимает более 256 КиБ. Уточните набор входных материалов.")
    steps = [{"id": "inputs", "title": "Проверить зафиксированные входные материалы"}]
    steps.extend({"id": skill["id"], "title": skill["title"], "skill_id": skill["id"]} for skill in context["skills"])
    steps.append({"id": "outputs", "title": "Собрать результаты эксперимента"})
    run = new_item(conn, "run", project_id, title=experiment["title"], status="queued", stage_id=experiment["stage_id"],
                   actor=actor,
                   experiment_id=experiment["id"], seed=seed, parameters=parameters,
                   skill_ids=experiment["skill_ids"], started_at=None, finished_at=None, duration_ms=None,
                   retry_of=previous["id"] if previous else None, cost=None, logs=[], steps=steps,
                   step_index=0, context=context, result_ids=[], variant_id=None, error="")
    event(conn, project_id, "experiment.requested", actor, run["id"], run_id=run["id"], experiment_id=experiment["id"])
    return run


def run_queue(conn, project, payload, actor):
    experiment = record(conn, "experiment", payload.get("experiment_id"), project["id"])
    return queue_run(conn, project, experiment, seed_value(payload.get("seed", experiment["seed"])),
                     run_parameters(payload.get("parameters", experiment["parameters"])), actor)


def run_cancel(conn, project, payload, actor):
    project_id = project["id"]
    run = record(conn, "run", payload.get("run_id"), project_id)
    if run["status"] not in ("queued", "running"):
        raise ValueError("Отменить можно запуск из очереди или выполняемый запуск")
    at = now()
    event(conn, project_id, "run.cancelled", actor, run["id"], run_id=run["id"])
    return change(conn, "run", run, status="cancelled", **run_times(run, at),
                  logs=[*run["logs"], {"at": at, "step": "cancel", "message": "Владелец отменил запуск"}])


def run_retry(conn, project, payload, actor):
    previous = record(conn, "run", payload.get("run_id"), project["id"])
    if previous["status"] in ("queued", "running"):
        raise ValueError("Дождитесь завершения запуска или отмените его")
    experiment = previous["context"]["experiment"]
    return queue_run(conn, project, experiment, seed_value(payload.get("seed", previous["seed"])),
                     run_parameters(payload.get("parameters", previous["parameters"])), actor, previous=previous)


def score_values(value):
    if not isinstance(value, dict):
        raise ValueError("Оценки должны быть объектом")
    values = {"retro" if key == "atmosphere" else key: mark for key, mark in value.items()}
    if any(key not in SCORES or type(mark) is not int or not 1 <= mark <= 5 for key, mark in values.items()):
        raise ValueError("Оценки критериев должны быть целыми числами от 1 до 5")
    return values


def review_submit(conn, project, payload, actor):
    project_id = project["id"]
    if not payload.get("variant_id") and payload.get("artifact_id"):
        return artifact_review(conn, project, payload, actor)
    variant = record(conn, "variant", payload.get("variant_id"), project_id)
    if variant.get("archived_at"):
        raise ValueError("Сначала восстановите вариант из архива")
    status = payload.get("status")
    if status not in ("review", "approved", "rejected", "revision_requested"):
        raise ValueError("Выберите результат ревью")
    scope = payload.get("scope", "direction")
    if scope not in ("direction", "component"):
        raise ValueError("Выберите направление или компонент")
    explanation = field(payload, "text", required=status in ("rejected", "revision_requested"))
    selected = linked(conn, project_id, "artifact", payload.get("artifact_id"))
    artifacts = [item for item in items(conn, "artifact", project_id) if item["variant_id"] == variant["id"]]
    if selected and selected not in {item["id"] for item in artifacts}:
        raise ValueError("Артефакт принадлежит другому варианту")
    if status == "approved" and not artifacts:
        raise ValueError("Добавьте хотя бы один артефакт к варианту перед утверждением")
    if scope == "component" and not selected:
        candidates = [item["id"] for item in artifacts if item["type"] == "component"]
        if status == "approved" and len(candidates) != 1:
            raise ValueError("Укажите утверждаемый компонент")
        selected = candidates[0] if len(candidates) == 1 else None
    stage_id = variant["stage_id"]
    review = new_item(conn, "review", project_id, title=variant["title"], variant_id=variant["id"],
                      stage_id=stage_id, status=status, scope=scope, text=explanation, actor=actor,
                      artifact_id=selected, scores=score_values(payload.get("scores", {})))
    decision_id = None
    if status != "review":
        decision = new_item(conn, "decision", project_id, title=variant["title"], variant_id=variant["id"],
                            stage_id=stage_id, review_id=review["id"], status=status, scope=scope, text=explanation)
        decision_id = decision["id"]
        review = change(conn, "review", review, decision_id=decision_id)
    event(conn, project_id, "review.submitted", actor, review["id"], review_id=review["id"],
          variant_id=variant["id"], status=status, scope=scope)
    variant_updates = {"latest_review_id": review["id"], "review_scores": review["scores"] or variant.get("review_scores", {})}
    if scope == "direction" and (status != "review" or variant["review_status"] == "draft"):
        variant_updates["review_status"] = status
    if scope == "component" and selected:
        variant_updates["component_review_ids"] = {**variant.get("component_review_ids", {}), selected: review["id"]}
    change(conn, "variant", variant, **variant_updates)
    if status == "approved":
        if scope == "component":
            artifacts = [item for item in artifacts if item["id"] == selected]
        version = new_item(conn, "approved_version", project_id, title=variant["title"], stage_id=stage_id,
                           variant_id=variant["id"], run_id=variant["run_id"], review_id=review["id"],
                           decision_id=decision_id, scope=scope, integration_status="not_ready",
                           artifact_ids=[item["id"] for item in artifacts],
                           artifact_checksums={item["id"]: item["checksum"] for item in artifacts},
                           artifact_snapshot=artifacts)
        review = change(conn, "review", review, approved_version_id=version["id"])
        if stage_id and scope == "direction":
            stage = record(conn, "stage", stage_id, project_id)
            change(conn, "stage", stage, status="approved", approved_version_id=version["id"])
        event(conn, project_id, "artifact.approved", actor, review["id"], approved_version_id=version["id"],
              variant_id=variant["id"], artifact_ids=version["artifact_ids"])
    return review


def artifact_review(conn, project, payload, actor):
    project_id = project["id"]
    artifact = record(conn, "artifact", payload.get("artifact_id"), project_id)
    if artifact.get("archived_at"):
        raise ValueError("Сначала восстановите артефакт из архива")
    if actor == "hermes" and artifact.get("review_status") == "approved":
        raise PermissionError("Владелец уже утвердил эту версию")
    status = payload.get("status")
    if status not in ("review", "approved", "rejected", "revision_requested"):
        raise ValueError("Выберите результат ревью")
    explanation = field(payload, "text", required=status in ("rejected", "revision_requested"))
    related = {"title": artifact["title"], "variant_id": None, "stage_id": artifact["stage_id"],
               "artifact_id": artifact["id"], "scope": "artifact"}
    review = new_item(conn, "review", project_id, **related, status=status, text=explanation, actor=actor,
                      scores=score_values(payload.get("scores", {})))
    decision_id = None
    if status != "review":
        decision = new_item(conn, "decision", project_id, **related, review_id=review["id"], status=status, text=explanation)
        decision_id = decision["id"]
        review = change(conn, "review", review, decision_id=decision_id)
    if status == "approved":
        approved = new_item(conn, "approved_version", project_id, **related, run_id=artifact["run_id"],
                            review_id=review["id"], decision_id=decision_id, integration_status="not_ready",
                            artifact_ids=[artifact["id"]], artifact_checksums={artifact["id"]: artifact["checksum"]},
                            artifact_snapshot=[artifact])
        review = change(conn, "review", review, approved_version_id=approved["id"])
        event(conn, project_id, "artifact.approved", actor, review["id"], artifact_ids=[artifact["id"]],
              approved_version_id=approved["id"])
    change(conn, "artifact", artifact, review_status=status, latest_review_id=review["id"])
    event(conn, project_id, "review.submitted", actor, review["id"], status=status, scope="artifact",
          artifact_id=artifact["id"], review_id=review["id"])
    return review


def artifact_content(payload):
    filename = field(payload, "filename", 160, True)
    if any(character in filename for character in ('/', '\\', '"', ':')) or min(map(ord, filename)) < 32 or filename in (".", ".."):
        raise ValueError("Укажите имя файла без пути и управляющих символов")
    mime_type = field(payload, "mime_type", 120) or mimetypes.guess_type(filename)[0] or "text/plain"
    if mime_type not in UPLOAD_TYPES:
        raise ValueError("Формат файла не поддерживается")
    encoded = field(payload, "content", 4 * ((MAX_UPLOAD + 2) // 3), True)
    try:
        content = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise ValueError("Вложение должно быть закодировано в base64") from exc
    if not content or len(content) > MAX_UPLOAD:
        raise ValueError("Допустимый размер файла — до 1 МиБ")
    signature = FILE_SIGNATURES.get(mime_type)
    if ((signature and not content.startswith(signature))
            or (mime_type == "image/webp" and not (content.startswith(b"RIFF") and content[8:12] == b"WEBP"))
            or (mime_type == "video/mp4" and content[4:8] != b"ftyp")
            or (mime_type == "image/avif" and (content[4:8] != b"ftyp" or b"avif" not in content[8:32]))):
        raise ValueError("Содержимое файла не соответствует указанному формату")
    return filename, mime_type, content


def artifact_links(conn, project_id, payload, existing=None):
    requested = {key: (existing or {}).get(key) for key in ("stage_id", "variant_id", "run_id")}
    requested.update({key: payload[key] for key in requested if key in payload})
    if "stage_id" not in payload and ("variant_id" in payload or "run_id" in payload):
        requested["stage_id"] = None  # infer the stage when its parent is reassigned
    links = scope_links(conn, project_id, requested)
    links.pop("artifact_id")
    run_id = linked(conn, project_id, "run", requested["run_id"])
    if run_id:
        run = record(conn, "run", run_id, project_id)
        if links["stage_id"] and run["stage_id"] and links["stage_id"] != run["stage_id"]:
            raise ValueError("Запуск принадлежит другому этапу")
        if links["variant_id"] and run.get("variant_id") and links["variant_id"] != run["variant_id"]:
            raise ValueError("Запуск принадлежит другому варианту")
        links["stage_id"] = links["stage_id"] or run["stage_id"]
        links["variant_id"] = links["variant_id"] or run.get("variant_id")
    return {**links, "run_id": run_id}


def metadata_updates(payload):
    values = {key: field(payload, key, limit, required=key == "title")
              for key, limit in (("title", 140), ("description", 4000), ("license", 120)) if key in payload}
    if "tags" in payload:
        values["tags"] = sequence(payload["tags"], "tags", 12, 72)
    return values


def artifact_upload(conn, project, payload, actor, previous=None):
    project_id = project["id"]
    filename, mime_type, content = artifact_content(payload)
    if previous and (previous.get("archived_at") or previous.get("superseded_by")):
        raise ValueError("Новую версию можно создать из текущего неархивного артефакта")
    links = artifact_links(conn, project_id, payload, previous)
    previous_version = previous.get("version", 1) if previous else 0
    values = {key: previous[key] for key in ("title", "description", "tags", "license") if previous and key in previous}
    values.update(metadata_updates({key: value for key, value in payload.items() if key != "title" or value != ""}))
    artifact = artifact_data(conn, project_id, content, filename=filename, mime_type=mime_type,
                             artifact_type=field(payload, "type", 32) or (previous or {}).get("type") or "attachment",
                             provenance=f"upload:{actor}", actor=actor, **links,
                             version=previous_version + 1,
                             parent_artifact_id=previous["id"] if previous else None,
                             **{"title": filename, **values})
    if previous:
        change(conn, "artifact", previous, superseded_by=artifact["id"])
    name = "artifact.versioned" if previous else "artifact.uploaded"
    event(conn, project_id, name, actor, artifact["id"], artifact_id=artifact["id"],
          parent_artifact_id=artifact["parent_artifact_id"], checksum=artifact["checksum"])
    return artifact


def artifact_version(conn, project, payload, actor):
    previous = record(conn, "artifact", payload.get("artifact_id"), project["id"])
    return artifact_upload(conn, project, payload, actor, previous)


def artifact_update(conn, project, payload, actor):
    project_id = project["id"]
    artifact = record(conn, "artifact", payload.get("artifact_id"), project_id)
    if artifact.get("archived_at"):
        raise ValueError("Сначала восстановите артефакт из архива")
    updates = metadata_updates(payload)
    if any(key in payload for key in ("stage_id", "variant_id", "run_id")):
        updates.update(artifact_links(conn, project_id, payload, artifact))
    updated = change(conn, "artifact", artifact, **updates)
    event(conn, project_id, "artifact.updated", actor, artifact["id"], artifact_id=artifact["id"])
    return updated


def archive_item(conn, project, payload, actor, kind, archived):
    project_id = project["id"]
    item = record(conn, kind, payload.get(f"{kind}_id"), project_id)
    if bool(item.get("archived_at")) == archived:
        raise ValueError("Наработка уже находится в этом состоянии")
    if actor == "hermes" and archived and item.get("review_status") == "approved":
        raise PermissionError("Архивирование утверждённой версии требует решения владельца Playground")
    updated = change(conn, kind, item, archived_at=now() if archived else None)
    name = "archived" if archived else "restored"
    event(conn, project_id, f"{kind}.{name}", actor, item["id"], **{f"{kind}_id": item["id"]})
    return updated


def archive_action(kind, archived):
    def apply(conn, project, payload, actor):
        return archive_item(conn, project, payload, actor, kind, archived)
    return apply


def variant_create(conn, project, payload, actor):
    project_id = project["id"]
    run_id = linked(conn, project_id, "run", payload.get("run_id"))
    run = record(conn, "run", run_id, project_id) if run_id else None
    experiment_id = linked(conn, project_id, "experiment", payload.get("experiment_id"))
    if run and experiment_id and run["experiment_id"] != experiment_id:
        raise ValueError("Запуск принадлежит другому эксперименту")
    if run:
        experiment_id = run["experiment_id"]
    experiment = record(conn, "experiment", experiment_id, project_id) if experiment_id else None
    stage_id = linked(conn, project_id, "stage", payload.get("stage_id"))
    if experiment and experiment["stage_id"]:
        if stage_id and stage_id != experiment["stage_id"]:
            raise ValueError("Эксперимент принадлежит другому этапу")
        stage_id = experiment["stage_id"]
    parent = linked(conn, project_id, "variant", payload.get("parent_variant_id"))
    previous = record(conn, "variant", parent, project_id) if parent else None
    if "stage_id" not in payload and not stage_id:
        stage_id = previous["stage_id"] if previous else project["current_stage_id"]
    visuals = {key: linked(conn, project_id, "artifact", payload.get(key))
               for key in ("preview_id", "screenshot_id")}
    for ident in filter(None, visuals.values()):
        asset = record(conn, "artifact", ident, project_id)
        if (asset["stage_id"] and stage_id and asset["stage_id"] != stage_id) or asset.get("archived_at"):
            raise ValueError("Превью принадлежит другому этапу или находится в архиве")
    variant = new_item(conn, "variant", project_id, title=field(payload, "title", 140, True),
                       description=field(payload, "description"), label=field(payload, "label", 20), actor=actor,
                       stage_id=stage_id, run_id=run_id, experiment_id=experiment_id, parent_variant_id=parent,
                       version=(previous or {}).get("version", 0) + 1, review_status="draft", review_scores={}, **visuals)
    for ident in dict.fromkeys(filter(None, visuals.values())):
        asset = record(conn, "artifact", ident, project_id)
        if not asset["variant_id"] and (not asset["run_id"] or asset["run_id"] == run_id):
            change(conn, "artifact", asset, variant_id=variant["id"], stage_id=stage_id)
    event(conn, project_id, "variant.created", actor, variant["id"], variant_id=variant["id"])
    return variant


def board_item_update(conn, project, payload, actor, kind):
    project_id = project["id"]
    item = record(conn, kind, payload.get(f"{kind}_id"), project_id)
    if item.get("archived_at"):
        raise ValueError("Сначала восстановите наработку из архива")
    updates = metadata_updates(payload)
    if "stage_id" in payload:
        stage_id = linked(conn, project_id, "stage", payload["stage_id"])
        if stage_id != item["stage_id"]:
            if kind == "variant" and (item.get("run_id") or item.get("experiment_id") or
               any(asset["variant_id"] == item["id"] for asset in items(conn, "artifact", project_id))):
                raise ValueError("Смена этапа затронет связанный запуск или артефакты")
            if kind == "reference":
                links = scope_links(conn, project_id, {**item, "stage_id": stage_id})
                stage_id = links["stage_id"]
            updates["stage_id"] = stage_id
    result = change(conn, kind, item, **updates)
    event(conn, project_id, f"{kind}.updated", actor, item["id"], **{f"{kind}_id": item["id"]})
    return result


def board_order(conn, project_id):
    known = list(conn.execute("SELECT kind,id FROM records WHERE project_id=? AND kind IN ('variant','reference','artifact') ORDER BY rowid",
                              (project_id,)))
    keys = [f"{row['kind']}:{row['id']}" for row in known]
    saved = conn.execute("SELECT ordering FROM board_orders WHERE project_id=?", (project_id,)).fetchone()
    return list(dict.fromkeys([*(json.loads(saved[0]) if saved else []), *keys]))


def board_reorder(conn, project, payload, actor):
    project_id = project["id"]
    order = sequence(payload.get("order"), "order", limit=5000, item_limit=112)
    current = board_order(conn, project_id)
    selected = set(order)
    if not order or len(order) != len(selected) or selected.difference(current):
        raise ValueError("Порядок должен содержать уникальные наработки этого проекта")
    moved = iter(order)
    updated = [next(moved) if key in selected else key for key in current]
    conn.execute("""INSERT INTO board_orders(project_id,ordering) VALUES (?,?)
        ON CONFLICT(project_id) DO UPDATE SET ordering=excluded.ordering""", (project_id, encode(updated)))
    event(conn, project_id, "board.reordered", actor, project_id, count=len(order))
    return {"project_id": project_id, "board_order": updated}


def active_promotion(conn, project_id, target_id, slot):
    row = conn.execute("SELECT promotion_id FROM installations WHERE project_id=? AND target_id=? AND slot=?",
                       (project_id, target_id, slot)).fetchone()
    return row[0] if row else None


def variant_slot(conn, project_id, variant_id):
    variant = record(conn, "variant", variant_id, project_id)
    while variant.get("parent_variant_id"):
        variant = record(conn, "variant", variant["parent_variant_id"], project_id)
    return variant["id"]


def devils_preview(version):
    error = "Для карты «Чертей» требуется утверждённый зарегистрированный прототип INFERNUM"
    variant_id = version["variant_id"]
    allowed = {
        DEVILS_VARIANT: (DEVILS_PREVIEW, DEVILS_PREVIEW_SHA256),
        DEVILS_DEMOLITION_VARIANT: (DEVILS_DEMOLITION_PREVIEW, DEVILS_DEMOLITION_SHA256),
    }
    if variant_id not in allowed or (version["project_id"], version["stage_id"], version["scope"]) != (
            DEVILS_PROJECT, "p7", "direction"):
        raise ValueError(error)
    preview_id, preview_checksum = allowed[variant_id]
    if (preview_id not in version["artifact_ids"]
            or version["artifact_checksums"].get(preview_id) != preview_checksum):
        raise ValueError(error)
    artifact = next((item for item in version.get("artifact_snapshot", []) if item["id"] == preview_id), None)
    expected = {"project_id": DEVILS_PROJECT, "variant_id": variant_id, "stage_id": "p7",
                "type": "preview", "mime_type": "text/html", "preview_profile": "infernum-operations",
                "checksum": preview_checksum}
    if not artifact or artifact.get("trusted") is not True or any(artifact.get(key) != value for key, value in expected.items()):
        raise ValueError(error)
    return artifact


def promotion_files(conn, version):
    artifacts = version.get("artifact_snapshot") or [record(conn, "artifact", key, version["project_id"])
                                                     for key in version["artifact_ids"]]
    if any(item["checksum"] != version["artifact_checksums"][item["id"]] for item in artifacts):
        raise ValueError("Контрольная сумма артефакта отличается от утверждённой версии")
    files = {}
    for item in artifacts:
        name = item["filename"]
        if name in files:
            name = f"{item['id']}/{name}"
        files[name] = {"artifact_id": item["id"], "checksum": item["checksum"], "size": item["size"],
                       "mime_type": item["mime_type"], "type": item["type"], "trusted": item["trusted"],
                       "license": item["license"], "provenance": item["provenance"]}
    return files


def file_changes(previous, files):
    changes = []
    for name in sorted(previous.keys() | files.keys()):
        before = previous.get(name, {}).get("checksum")
        after = files.get(name, {}).get("checksum")
        if before == after:
            status = "unchanged"
        elif before and after:
            status = "updated"
        else:
            status = "added" if after else "removed"
        changes.append({"filename": name, "status": status, "before": before, "after": after})
    return changes


def promotion_request(conn, project, payload, actor):
    project_id = project["id"]
    version = record(conn, "approved_version", payload.get("approved_version_id"), project_id)
    target_id = payload.get("target_id")
    if target_id not in tuple(target["id"] for target in TARGETS):
        raise ValueError("Цель интеграции для Playground не зарегистрирована")
    if target_id == DEVILS_TARGET:
        devils_preview(version)
        slot = DEVILS_SLOT
    elif version["variant_id"]:
        slot = variant_slot(conn, project_id, version["variant_id"])
    else:
        asset = record(conn, "artifact", version["artifact_id"], project_id)
        while asset.get("parent_artifact_id"):
            asset = record(conn, "artifact", asset["parent_artifact_id"], project_id)
        slot = f"artifact:{asset['id']}"
    current = active_promotion(conn, project_id, target_id, slot)
    previous_files = record(conn, "promotion", current, project_id)["files"] if current else {}
    files = promotion_files(conn, version)
    checks = [
        {"name": "Версия", "ok": bool(files), "detail": "Список файлов зафиксирован при утверждении"},
        {"name": "Содержимое", "ok": any(item["type"] not in ("screenshot", "moodboard") for item in files.values()),
         "detail": "Пакет содержит материал для переноса: компонент, исходник, данные или документацию"},
        {"name": "Размер", "ok": sum(item["size"] for item in files.values()) <= 48 * MAX_UPLOAD,
         "detail": "Локальный пакет до 48 МиБ"},
        {"name": "Назначение", "ok": True, "detail": "Карта приложения «Черти»" if target_id == DEVILS_TARGET
         else "Локальное версионированное хранилище Playground"},
    ]
    status = "ready" if all(check["ok"] for check in checks) else "failed"
    promotion = new_item(conn, "promotion", project_id, title=version["title"],
                         approved_version_id=version["id"], target_id=target_id, slot=slot,
                         status=status, package_id=None, changes=file_changes(previous_files, files),
                         checks=checks, files=files, previous_promotion_id=current)
    if version["integration_status"] not in ("staged", "promoted"):
        change(conn, "approved_version", version, integration_status=status)
    event(conn, project_id, "promotion.requested", actor, promotion["id"], promotion_id=promotion["id"],
          approved_version_id=version["id"], target_id=target_id, status=status)
    return promotion


def integration_package(conn, project, promotion, version):
    output = io.BytesIO()
    run = record(conn, "run", version["run_id"], project["id"]) if version["run_id"] else None
    guidance = (
        "Проверьте SHA-256 по списку файлов и оцените применимость зависимостей перед переносом. "
        "Файлы находятся в files/. Загрузите пакет в изолированное окружение целевого приложения. "
        "Для локального отката используйте журнал Playground."
    )
    with zipfile.ZipFile(output, mode="w") as archive:
        archive.writestr("playground-package.json", encode({
            "format": 1, "project": project["title"], "project_id": project["id"],
            "target_id": promotion["target_id"], "version": version, "files": promotion["files"],
            "dependencies": run["context"]["skills"] if run else [],
            "run_logs": run["logs"] if run else [], "changes": promotion["changes"],
            "checks": promotion["checks"], "instructions": guidance,
        }))
        archive.writestr("READ-ME.txt", guidance)
        for filename, entry in sorted(promotion["files"].items()):
            content = blob(conn, entry["checksum"])
            if checksum(content) != entry["checksum"]:
                raise ValueError(f"Контрольная сумма файла не совпадает: {filename}")
            archive.writestr(f"files/{filename}", content)
    return output.getvalue()


def promotion_stage(conn, project, payload, actor):
    project_id = project["id"]
    promotion = record(conn, "promotion", payload.get("promotion_id"), project_id)
    if promotion["status"] != "ready":
        raise ValueError("Подготовить можно только проверенную заявку")
    version = record(conn, "approved_version", promotion["approved_version_id"], project_id)
    try:
        package = integration_package(conn, project, promotion, version)
    except ValueError as exc:
        event(conn, project_id, "promotion.failed", actor, promotion["id"], promotion_id=promotion["id"], error=str(exc))
        return change(conn, "promotion", promotion, status="failed", error=str(exc))
    artifact = artifact_data(conn, project_id, package, filename=f"playground-{version['id']}.zip",
                             mime_type="application/zip", artifact_type="package", title=promotion["title"],
                             stage_id=version["stage_id"], provenance=f"promotion:{promotion['id']}")
    if version["integration_status"] != "promoted":
        change(conn, "approved_version", version, integration_status="staged")
    event(conn, project_id, "promotion.staged", actor, promotion["id"], promotion_id=promotion["id"], package_id=artifact["id"])
    return change(conn, "promotion", promotion, status="staged", package_id=artifact["id"], package_checksum=artifact["checksum"])


def promotion_promote(conn, project, payload, actor):
    project_id = project["id"]
    promotion = record(conn, "promotion", payload.get("promotion_id"), project_id)
    if promotion["status"] != "staged":
        raise ValueError("Сначала подготовьте и проверьте пакет")
    current = active_promotion(conn, project_id, promotion["target_id"], promotion["slot"])
    if current != promotion["previous_promotion_id"]:
        raise ValueError("Целевая версия изменилась. Создайте новый diff перед переносом.")
    package = record(conn, "artifact", promotion["package_id"], project_id)
    if checksum(blob(conn, package["checksum"])) != promotion["package_checksum"]:
        raise ValueError("Контрольная сумма staged-пакета изменилась")
    version = record(conn, "approved_version", promotion["approved_version_id"], project_id)
    if promotion["target_id"] == DEVILS_TARGET:
        devils_preview(version)
    conn.execute("""INSERT INTO installations(project_id,target_id,slot,promotion_id) VALUES (?,?,?,?)
        ON CONFLICT(project_id,target_id,slot) DO UPDATE SET promotion_id=excluded.promotion_id""",
        (project_id, promotion["target_id"], promotion["slot"], promotion["id"]))
    change(conn, "approved_version", version, integration_status="promoted")
    event(conn, project_id, "promotion.completed", actor, promotion["id"], promotion_id=promotion["id"],
          target_id=promotion["target_id"], package_id=package["id"], checksum=package["checksum"])
    return change(conn, "promotion", promotion, status="promoted")


def promotion_revert(conn, project, payload, actor):
    project_id = project["id"]
    promotion = record(conn, "promotion", payload.get("promotion_id"), project_id)
    key = (project_id, promotion["target_id"], promotion["slot"])
    if promotion["status"] != "promoted" or active_promotion(conn, *key) != promotion["id"]:
        raise ValueError("Откатить можно активную версию цели")
    previous = promotion["previous_promotion_id"]
    if previous:
        conn.execute("UPDATE installations SET promotion_id=? WHERE project_id=? AND target_id=? AND slot=?", (previous, *key))
    else:
        conn.execute("DELETE FROM installations WHERE project_id=? AND target_id=? AND slot=?", key)
    reverted = change(conn, "promotion", promotion, status="reverted")
    version = record(conn, "approved_version", promotion["approved_version_id"], project_id)
    active_ids = {row[0] for row in conn.execute("SELECT promotion_id FROM installations WHERE project_id=?", (project_id,))}
    still_active = any(item["id"] in active_ids and item["approved_version_id"] == version["id"]
                       for item in items(conn, "promotion", project_id))
    change(conn, "approved_version", version, integration_status="promoted" if still_active else "reverted")
    event(conn, project_id, "promotion.reverted", actor, promotion["id"], promotion_id=promotion["id"], restored_promotion_id=previous)
    return reverted


ACTIONS = {
    "project.create": project_create, "stage.add": stage_add, "stage.update": stage_update, "stage.activate": stage_activate,
    "requirement.add": requirement_add, "reference.add": reference_add, "comment.add": comment_add,
    "proposal.submit": proposal_submit, "proposal.resolve": proposal_resolve, "skill_set.add": skill_set_add,
    "experiment.create": experiment_create, "run.queue": run_queue, "run.cancel": run_cancel, "run.retry": run_retry,
    "review.submit": review_submit, "artifact.upload": artifact_upload, "artifact.update": artifact_update,
    "artifact.version": artifact_version, "variant.create": variant_create, "board.reorder": board_reorder,
    "variant.update": lambda conn, project, payload, actor: board_item_update(conn, project, payload, actor, "variant"),
    "reference.update": lambda conn, project, payload, actor: board_item_update(conn, project, payload, actor, "reference"),
    "promotion.request": promotion_request, "promotion.stage": promotion_stage,
    "promotion.promote": promotion_promote, "promotion.revert": promotion_revert,
    **{f"{kind}.{op}": archive_action(kind, op == "archive")
       for kind in BOARD_KINDS for op in ("archive", "restore")},
}


def seed_project(conn):
    project = new_item(conn, "project", None, key="infernum", title="INFERNUM", type="game-interface",
                       description="Изометрический город для наблюдения за работой Hermes и модулей Workbench.",
                       current_stage_id="p0",
                       goals=["Показать службы, агентов и их связи внутри оригинального инфернального города.",
                              "Выбрать направление по результатам четырёх вариантов и оценке владельца."],
                       constraints=["Здание соответствует службе, центральный замок — Hermes.",
                                    "Юнит представляет LLM или экземпляр работы, ранг I–III — уровень размышлений.",
                                    "Строительство означает предложение. Управление production требует отдельного действия.",
                                    "Изометрия, спокойная ретро-палитра, туман на границах. Без боя и экономики."],
                       criteria=["Стиль и ретро-атмосфера", "Читаемость и точность системной семантики",
                                 "Управление мышью и касанием", "Реализуемость и производительность"])
    event(conn, "infernum", "project.created", "system", "infernum", project_id=project["id"])
    for index, (title, description, depends_on) in enumerate(STAGES):
        stage_id = f"p{index}"
        new_item(conn, "stage", "infernum", key=stage_id, title=title, description=description,
                 code=stage_id.upper(), depends_on=list(depends_on), status="planned" if index else "active",
                 criteria=[description])
    for index, (title, description) in enumerate((
        ("Семантика системы", "Hermes — замок. Службы — здания с уникальными силуэтами. Движение означает обмен событиями."),
        ("Сопоставимость", "Четыре самостоятельные композиции. Один сценарий, одинаковые состояния и размеры снимков."),
        ("Мобильное управление", "Касание для выбора, перемещение и приближение, компактный информационный свиток."),
        ("Безопасное наблюдение", "Концепты используют сценарий P0. Запрос строительства и развёртывание службы — самостоятельные операции."),
    ), 1):
        new_item(conn, "requirement", "infernum", key=f"p0-req-{index}", title=title, description=description,
                 stage_id="p0", actor="system")


def manifest_value(conn, project_id, kind, value, **defaults):
    entry = {**defaults, **value}
    key = entry.pop("id")
    return new_item(conn, kind, project_id, key=key, **entry)


def fixture_artifacts(conn, assets_root, variant, run_id, stage_id):
    outputs = []
    authorship = {"actor": variant["actor"]} if "actor" in variant else {}
    for entry in variant["artifacts"]:
        file_path = (assets_root / entry["path"]).resolve()
        if not file_path.is_relative_to(assets_root) or file_path.stat().st_size > MAX_TRUSTED_FILE:
            raise ValueError("Файл концепта выходит за пределы зарегистрированного набора")
        filename = entry.get("filename") or file_path.name
        content = file_path.read_bytes()
        profile = {"preview_profile": entry["preview_profile"]} if "preview_profile" in entry else {}
        outputs.append(artifact_data(conn, "infernum", content, filename=filename,
                                     mime_type=entry.get("mime_type") or mimetypes.guess_type(filename)[0] or "text/plain",
                                     artifact_type=entry["type"], title=entry["title"], key=entry["id"],
                                     stage_id=stage_id, variant_id=variant["id"], run_id=run_id,
                                     trusted=True, license=entry.get("license", ""),
                                     provenance=entry.get("provenance") or entry["path"],
                                     step_skill_id=entry.get("step_skill_id"), **authorship, **profile))
    return outputs


def output_links(outputs):
    return {f"{kind}_id": next((item["id"] for item in outputs if item["type"] == kind), None)
            for kind in ("preview", "screenshot", "moodboard", "details", "component")}


def register_manifest(conn, path, *, initial=True):
    manifest = json.loads(path.read_text(encoding="utf-8-sig"))
    project = record(conn, "project", "infernum")
    stage_id = manifest.get("stage_id", "p0")
    record(conn, "stage", stage_id, "infernum")
    for entry in manifest.get("skills", []):
        manifest_value(conn, "infernum", "skill", entry)
    for entry in manifest.get("references", []):
        manifest_value(conn, "infernum", "reference", entry, stage_id=stage_id, actor="system", artifact_id=None)
    for fixture in manifest["variants"]:
        key = fixture["id"]
        run_id = f"{key}-run"
        parent_id = fixture.get("parent_variant_id")
        parent = record(conn, "variant", parent_id, "infernum") if parent_id else None
        review_id = None
        if parent and fixture.get("link_parent_review"):
            review_id = next((entry["id"] for entry in reversed(items(conn, "review", "infernum"))
                              if entry.get("variant_id") == parent_id and entry["status"] == "revision_requested"
                              and entry.get("scope") == "direction"), None)
        version = fixture.get("version", (parent["version"] + 1) if parent else 1)
        actor = fixture.get("actor", "system")
        authorship = {"actor": actor} if "actor" in fixture else {}
        skill_ids = linked_many(conn, "infernum", "skill", fixture["skill_ids"])
        skill_set = new_item(conn, "skill_set", "infernum", key=f"{key}-skills", title=fixture["title"],
                             description=fixture["description"], version=1, skill_ids=skill_ids)
        seed = fixture.get("seed", 120)
        parameters = {**manifest.get("parameters", {}), **fixture.get("parameters", {})}
        experiment = new_item(conn, "experiment", "infernum", key=f"{key}-experiment", title=fixture["title"],
                              description=fixture["description"], stage_id=stage_id, parent_variant_id=parent_id, review_id=review_id,
                              skill_set_id=skill_set["id"], skill_ids=skill_ids, input_ids=fixture.get("input_ids", []),
                              reference_ids=fixture.get("reference_ids", []), seed=seed, parameters=parameters,
                              executor="local", fixture_variant_id=key, version=1, **authorship)
        outputs = fixture_artifacts(conn, path.resolve().parent, fixture, run_id, stage_id)
        manifest_value(conn, "infernum", "variant",
                       {name: value for name, value in fixture.items() if name not in ("artifacts", "link_parent_review")},
                       stage_id=stage_id, experiment_id=experiment["id"], run_id=run_id, parent_variant_id=parent_id,
                       review_status="review", review_scores={}, version=version, **output_links(outputs))
        at = now()
        steps = [{"id": skill_id, "title": record(conn, "skill", skill_id)["title"], "skill_id": skill_id,
                  "result_ids": [item["id"] for item in outputs if item["step_skill_id"] == skill_id]}
                 for skill_id in skill_ids]
        context = run_context(conn, project, experiment, seed, parameters)
        context["executor"] = {"id": "repository-import", "version": 1}
        import_message = ("Импортированы и проверены файлы выполненного раунда P0." if initial
                          else f"Импортированы файлы выполненного эксперимента {stage_id.upper()}.")
        new_item(conn, "run", "infernum", key=run_id, title=fixture["title"], stage_id=stage_id,
                 experiment_id=experiment["id"], status="succeeded", seed=seed, parameters=parameters,
                 skill_ids=skill_ids, started_at=fixture.get("started_at"), finished_at=fixture.get("finished_at"),
                 duration_ms=fixture.get("duration_ms"), cost=fixture.get("cost"), imported_at=at,
                 context=context, retry_of=None, error="", variant_id=key, steps=steps, step_index=len(steps),
                 result_ids=[item["id"] for item in outputs],
                 logs=[{"at": at, "step": "import", "message": import_message}],
                 **authorship)
        event(conn, "infernum", "run.completed", actor, run_id, run_id=run_id, experiment_id=experiment["id"],
              variant_id=key, artifact_ids=[item["id"] for item in outputs], source="repository-import",
              next_actions=["review.submit", "run.retry"])
    if initial:
        stage = record(conn, "stage", stage_id, "infernum")
        if stage["status"] == "active":
            change(conn, "stage", stage, status="review")


def organize_infernum_catalog(conn):
    project_id = "infernum"
    project = record(conn, "project", project_id)
    variants = items(conn, "variant", project_id)
    approved = {entry.get("variant_id") for entry in items(conn, "approved_version", project_id)}
    for variant in variants:
        key = variant["id"]
        if key not in INFERNUM_MAP_STUDIES or variant["stage_id"] != "p0" or key in approved:
            continue
        experiment = record(conn, "experiment", variant["experiment_id"], project_id)
        if experiment.get("fixture_variant_id") != key:
            continue
        run = record(conn, "run", variant["run_id"], project_id)
        change(conn, "variant", variant, stage_id="p1")
        change(conn, "experiment", experiment, stage_id="p1")
        change(conn, "run", run, stage_id="p1")
        for artifact in items(conn, "artifact", project_id):
            if artifact.get("variant_id") == key and artifact.get("stage_id") == "p0":
                change(conn, "artifact", artifact, stage_id="p1")
        event(conn, project_id, "variant.catalog_stage_changed", "system", key,
              variant_id=key, previous_stage_id="p0", stage_id="p1")

    stages = topological_order(items(conn, "stage", project_id))
    stage_rank = {key: index for index, key in enumerate(stages)}
    board_rows = {f"{kind}:{item['id']}": item.get("stage_id")
                  for kind in ("variant", "reference", "artifact") for item in items(conn, kind, project_id)}
    order = sorted(board_order(conn, project_id), key=lambda key: stage_rank.get(board_rows.get(key), len(stages)))
    if order:
        board_reorder(conn, project, {"order": order}, "system")


def fixture_output(conn, run):
    blueprint = run["context"]["experiment"].get("fixture_variant_id")
    if not blueprint:
        return None, []
    project_id = run["project_id"]
    source = record(conn, "variant", blueprint, project_id)
    original = record(conn, "run", source["run_id"], project_id)
    return source, [record(conn, "artifact", key, project_id) for key in original["result_ids"]]


def verify_artifact(conn, artifact):
    if checksum(blob(conn, artifact["checksum"])) != artifact["checksum"]:
        raise ValueError(f"Контрольная сумма файла не совпадает: {artifact['filename']}")


def run_evidence(conn, run, title, filename, data):
    return artifact_data(conn, run["project_id"], encode(data).encode("utf-8"), filename=filename,
                         mime_type="application/json", artifact_type="report", title=title,
                         stage_id=run["stage_id"], run_id=run["id"], provenance=f"local:{run['id']}", actor="runtime")


def finish_outputs(conn, run):
    project_id = run["project_id"]
    context = run["context"]
    experiment = context["experiment"]
    source, source_artifacts = fixture_output(conn, run)
    parent = source["id"] if source else experiment["parent_variant_id"]
    version_number = 1 + sum(item["experiment_id"] == experiment["id"] for item in items(conn, "variant", project_id))
    key = uuid4().hex
    outputs = []
    for item in source_artifacts:
        verify_artifact(conn, item)
        profile = {"preview_profile": item["preview_profile"]} if "preview_profile" in item else {}
        outputs.append(artifact_data(conn, project_id, blob(conn, item["checksum"]), filename=item["filename"],
                                     mime_type=item["mime_type"], artifact_type=item["type"], title=item["title"],
                                     stage_id=run["stage_id"], variant_id=key, run_id=run["id"], trusted=item["trusted"],
                                     license=item["license"], provenance=item["provenance"], source_artifact_id=item["id"],
                                     actor="runtime", **profile))
    report = run_evidence(conn, run, "Отчёт запуска", "experiment-report.json", {
        "id": run["id"], "inputs": context, "completed_steps": run["logs"],
        "execution": "registered-artifact-verification" if source else "workspace-context-validation",
        "results": [{"id": item["id"], "checksum": item["checksum"]} for item in outputs],
        "next_actions": ["review.submit", "experiment.create"],
    })
    for artifact_id in [*run["result_ids"], report["id"]]:
        item = record(conn, "artifact", artifact_id, project_id)
        outputs.append(change(conn, "artifact", item, variant_id=key))
    variant = new_item(conn, "variant", project_id, key=key, title=run["title"],
                       description=("Повторная проверка зарегистрированных артефактов и новый отчёт запуска."
                                    if source else experiment["description"]),
                       label=source["label"] if source else "", parent_variant_id=parent, actor="runtime",
                       experiment_id=run["experiment_id"], run_id=run["id"], stage_id=run["stage_id"],
                       version=version_number, review_status="review", review_scores={},
                       seed=run["seed"], screenshot_seed=source.get("seed") if source else None,
                       skill_ids=run["skill_ids"], **output_links(outputs),
                       **{name: source[name] for name in ("scores", "score_notes", "palette", "principles") if source and name in source})
    at = now()
    result_ids = [item["id"] for item in outputs]
    event(conn, project_id, "run.completed", "runtime", run["id"], run_id=run["id"], experiment_id=run["experiment_id"],
          variant_id=variant["id"], artifact_ids=result_ids, next_actions=["review.submit", "experiment.create"])
    return {"status": "succeeded", "variant_id": variant["id"], "result_ids": result_ids, **run_times(run, at)}, (
        "Файлы исходного варианта проверены и зафиксированы в новой версии." if source
        else "Отчёт по постановке, требованиям, входным файлам и проверкам сохранён."
    )


def run_step(conn, run, step):
    context = run["context"]
    if step["id"] == "inputs":
        for item in context["inputs"]:
            verify_artifact(conn, item)
        return {}, f"Проверено входных файлов: {len(context['inputs'])}. Зафиксирован контекст задания."
    if step["id"] == "outputs":
        return finish_outputs(conn, run)
    skill = next(item for item in context["skills"] if item["id"] == step["skill_id"])
    _, source_artifacts = fixture_output(conn, run)
    evidence = [item for item in source_artifacts if item.get("step_skill_id") == skill["id"]]
    for item in evidence:
        verify_artifact(conn, item)
    artifact = run_evidence(conn, run, f"Материалы шага · {skill['title']}", f"skill-{skill['id']}.json", {
        "skill": skill, "mode": "local-evidence-verification", "registered_outputs": evidence,
        "references": context["references"], "input_ids": [item["id"] for item in context["inputs"]],
    })
    return {"result_ids": [*run["result_ids"], artifact["id"]]}, (
        f"Зафиксирована версия скилла и проверено архивных результатов: {len(evidence)}."
    )


def project_summary(conn, project):
    project_id = project["id"]
    stage_id = project["current_stage_id"]
    stage = record(conn, "stage", stage_id, project_id) if stage_id else {}
    activity = conn.execute("SELECT at FROM events WHERE project_id=? ORDER BY id DESC LIMIT 1", (project_id,)).fetchone()
    image = conn.execute("""SELECT json_extract(data,'$.screenshot_id') FROM records
        WHERE project_id=? AND kind='variant' AND json_extract(data,'$.screenshot_id') IS NOT NULL
        AND json_extract(data,'$.archived_at') IS NULL ORDER BY rowid DESC LIMIT 1""", (project_id,)).fetchone()
    return {**project, "current_stage_status": stage.get("status"), "current_stage_title": stage.get("title"),
            "last_activity_at": max(project["updated_at"], activity[0]) if activity else project["updated_at"],
            "screenshot_id": image[0] if image else None}


class Playground:
    """An isolated SQLite store. Each mutation or runner step is independently durable."""

    def __init__(self, path, *, manifest_path=MANIFEST):
        self.path = Path(path)
        self.manifest_path = Path(manifest_path) if manifest_path else None
        self.schema_ready = False
        self.manifest_ready = False
        self.initializing = Lock()

    def prepare(self):
        """Index trusted bundled assets before the browser or a runner needs them."""
        with self.connection():
            pass

    def initialize(self, conn):
        if not self.schema_ready:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript(SCHEMA)
            self.schema_ready = True
        if self.manifest_ready:
            return
        path = self.manifest_path
        can_import = path is not None and path.is_file()
        manifests = []
        if can_import:
            manifests.append(("p0-manifest", path))
            for suffix, key in MANIFEST_REVISIONS:
                revision = path.with_name(f"{path.stem}-{suffix}{path.suffix}")
                if revision.is_file():
                    manifests.append((key, revision))
        keys = {row[0] for row in conn.execute("SELECT key FROM metadata")}
        organize = any(key == "p2-art-study-manifest" for key, _ in manifests)
        from . import orbit_project
        orbit_seed = path == MANIFEST and orbit_project.available()
        if ("project" not in keys or any(key not in keys for key, _ in manifests)
                or organize and INFERNUM_BOARD_REVISION not in keys
                or orbit_seed and orbit_project.REVISION not in keys):
            conn.execute("BEGIN IMMEDIATE")
            keys = {row[0] for row in conn.execute("SELECT key FROM metadata")}
            if "project" not in keys:
                seed_project(conn)
                conn.execute("INSERT INTO metadata VALUES ('project')")
            for key, manifest in manifests:
                if key not in keys:
                    register_manifest(conn, manifest, initial=key == "p0-manifest")
                    conn.execute("INSERT INTO metadata VALUES (?)", (key,))
            if organize and INFERNUM_BOARD_REVISION not in keys:
                organize_infernum_catalog(conn)
                conn.execute("INSERT INTO metadata VALUES (?)", (INFERNUM_BOARD_REVISION,))
            if orbit_seed and orbit_project.REVISION not in keys:
                orbit_project.register(conn)
                conn.execute("INSERT INTO metadata VALUES (?)", (orbit_project.REVISION,))
            conn.commit()
        self.manifest_ready = self.manifest_path is None or can_import or "p0-manifest" in keys

    @contextmanager
    def connection(self, write=False):
        self.path.mkdir(mode=0o700, parents=True, exist_ok=True)
        conn = sqlite3.connect(self.path / "playground.sqlite", timeout=15, isolation_level=None)
        conn.row_factory = sqlite3.Row
        try:
            if not self.manifest_ready:
                with self.initializing:
                    self.initialize(conn)
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            with conn:
                yield conn
        finally:
            conn.close()

    def state(self, project_id=None):
        with self.connection() as conn:
            projects = [project_summary(conn, item) for item in items(conn, "project")]
            project = project_summary(conn, record(conn, "project", project_id)) if project_id else projects[0]
            project_id = project["id"]
            result = {key: items(conn, kind, None if kind == "skill" else project_id)
                      for kind, key in COLLECTIONS.items()}
            installed = {row[0] for row in conn.execute("SELECT promotion_id FROM installations WHERE project_id=?", (project_id,))}
            for promotion in result["promotions"]:
                promotion["active"] = promotion["id"] in installed
            targets = [target for target in TARGETS if target["id"] != DEVILS_TARGET or project_id == DEVILS_PROJECT]
            result.update(projects=projects, project=project, integration_targets=targets, runtime=RUNTIME,
                          board_order=board_order(conn, project_id), stage_order=topological_order(result["stages"]),
                          events=event_list(conn, 0, project_id, 150, recent=True))
            return result

    def mutate(self, action, payload, actor="owner"):
        if not isinstance(payload, dict) or not isinstance(action, str) or action not in ACTIONS:
            raise ValueError("Незарегистрированное действие Playground")
        if actor not in ("owner", "hermes") or (actor == "hermes" and action not in HERMES_ACTIONS):
            raise PermissionError("Это действие требует решения владельца Playground")
        if actor == "hermes" and action == "review.submit" and payload.get("status") != "review":
            raise PermissionError("Решение по ревью принимает владелец Playground")
        request_id = field(payload, "request_id", 128)
        digest = checksum(encode([action, payload]).encode("utf-8")) if request_id else None
        with self.connection(write=True) as conn:
            if request_id:
                cached = conn.execute("SELECT digest,response FROM requests WHERE actor=? AND id=?", (actor, request_id)).fetchone()
                if cached:
                    if cached["digest"] != digest:
                        raise ValueError("Идентификатор запроса уже связан с другим действием")
                    return json.loads(cached["response"])
            project = None if action == "project.create" else record(conn, "project", payload.get("project_id"))
            result = ACTIONS[action](conn, project, payload, actor)
            if request_id:
                conn.execute("INSERT INTO requests VALUES (?,?,?,?)", (actor, request_id, digest, encode(result)))
            return result

    def artifact(self, artifact_id):
        with self.connection() as conn:
            artifact = record(conn, "artifact", artifact_id)
            return artifact, blob(conn, artifact["checksum"])

    def devils_citadel(self, *, include_content=False):
        with self.connection() as conn:
            ident = active_promotion(conn, DEVILS_PROJECT, DEVILS_TARGET, DEVILS_SLOT)
            if not ident:
                return None
            promotion = record(conn, "promotion", ident, DEVILS_PROJECT)
            if (promotion["target_id"], promotion["slot"], promotion["status"]) != (DEVILS_TARGET, DEVILS_SLOT, "promoted"):
                return None
            version = record(conn, "approved_version", promotion["approved_version_id"], DEVILS_PROJECT)
            artifact = devils_preview(version)
            content = blob(conn, artifact["checksum"]) if include_content else None
            if content is not None and checksum(content) != artifact["checksum"]:
                raise ValueError("Контрольная сумма карты INFERNUM не совпадает с утверждённой версией")
            return artifact, content

    def run(self, project_id, run_id):
        with self.connection() as conn:
            record(conn, "project", project_id)
            return record(conn, "run", run_id, project_id)

    def events(self, after=0, project_id=None, limit=100):
        if type(after) is not int or after < 0 or type(limit) is not int or not 1 <= limit <= 250:
            raise ValueError("Некорректный диапазон событий")
        with self.connection() as conn:
            if project_id is not None:
                record(conn, "project", project_id)
            return event_list(conn, after, project_id, limit)

    def work_once(self):
        with self.connection(write=True) as conn:
            row = conn.execute("""SELECT data FROM records WHERE kind='run'
                AND json_extract(data,'$.status') IN ('queued','running')
                ORDER BY CASE json_extract(data,'$.status') WHEN 'running' THEN 0 ELSE 1 END, rowid LIMIT 1""").fetchone()
            if row is None:
                return False
            run = json.loads(row[0])
            at = now()
            if run["status"] == "queued":
                event(conn, run["project_id"], "run.started", "runtime", run["id"], run_id=run["id"])
                change(conn, "run", run, status="running", started_at=at,
                       logs=[{"at": at, "step": "start", "message": "Локальный исполнитель начал работу."}])
                return True
            step = run["steps"][run["step_index"]]
            conn.execute("SAVEPOINT execute_step")
            try:
                updates, message = run_step(conn, run, step)
            except (ValueError, OSError) as exc:
                conn.execute("ROLLBACK TO execute_step")
                message = str(exc)
                updates = {"status": "failed", "error": message, **run_times(run, at)}
                event(conn, run["project_id"], "run.failed", "runtime", run["id"], run_id=run["id"], error=message)
            conn.execute("RELEASE execute_step")
            change(conn, "run", run, **updates, step_index=run["step_index"] + 1,
                   logs=[*run["logs"], {"at": at, "step": step["id"], "message": message}])
            return True
