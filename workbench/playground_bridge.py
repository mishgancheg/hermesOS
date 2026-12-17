"""Owner-scoped Hermes operations and a portable coding-agent handoff."""

import hashlib
import io
import json
import re
from urllib.parse import urlencode
from zipfile import ZIP_DEFLATED, ZipFile

from . import playground_runner
from .playground import HERMES_ACTIONS, clean

SUBMISSIONS = {
    "proposal": "proposal.submit",
    "task": "proposal.submit",
    "requirement": "requirement.add",
    "research": "reference.add",
}
HANDOFF_BYTES = 16 * 1024 * 1024
MAX_EVENT_ID = 2**63 - 1
READ_KINDS = {"project": "projects", "stage": "stages", "variant": "variants", "reference": "references",
              "artifact": "artifacts", "experiment": "experiments", "run": "runs"}
READ_VIEWS = {"variant": "variants", "reference": "references", "artifact": "artifacts",
              "experiment": "experiments", "run": "experiments"}
METADATA = "title description license tags"
ARTIFACT_INPUT = f"{METADATA} filename mime_type content type stage_id variant_id run_id"
WRITE_FIELDS = {
    "project.create": "title description type goals constraints criteria",
    "stage.add": "title description depends_on criteria",
    "stage.update": "stage_id title description depends_on criteria",
    "variant.create": "title description label stage_id experiment_id run_id parent_variant_id preview_id screenshot_id",
    "variant.update": f"variant_id stage_id {METADATA}",
    "reference.add": f"{METADATA} url stage_id variant_id artifact_id",
    "reference.update": f"reference_id stage_id {METADATA}",
    "artifact.upload": ARTIFACT_INPUT,
    "artifact.version": f"artifact_id {ARTIFACT_INPUT}",
    "artifact.update": f"artifact_id {METADATA} stage_id variant_id run_id",
    "comment.add": "text stage_id variant_id artifact_id region",
    "proposal.submit": "title description type stage_id variant_id artifact_id",
    "requirement.add": "title description stage_id",
    "experiment.create": ("title description stage_id parent_variant_id review_id skill_set_id skill_ids "
                          "input_ids reference_ids seed parameters"),
    "review.submit": "variant_id artifact_id status scope text scores",
    "board.reorder": "order",
    **{f"{kind}.{op}": f"{kind}_id" for kind in ("artifact", "variant", "reference") for op in ("archive", "restore")},
}


def project_link(project_id, **params):
    from .dm import APP_URL

    return APP_URL + "?" + urlencode({"app": "playground", "project": project_id, **params})


def read(args):
    if not isinstance(args, dict) or set(args).difference({"project_id", "kind", "id", "limit", "offset", "include_archived"}):
        raise ValueError("Неизвестные параметры чтения Playground")
    kind = args.get("kind", "project")
    if not isinstance(kind, str) or kind not in READ_KINDS:
        raise ValueError("Тип записи Playground не поддерживается")
    project_id = args.get("project_id")
    if project_id is not None or kind != "project":
        project_id = clean(project_id, "project_id", 80)
    limit, offset = args.get("limit", 20), args.get("offset", 0)
    include_archived = args.get("include_archived", False)
    if type(limit) is not int or not 1 <= limit <= 100 or type(offset) is not int or offset < 0 or type(include_archived) is not bool:
        raise ValueError("Некорректные параметры списка Playground")
    data = playground_runner.workspace().state(project_id)
    rows = data[READ_KINDS[kind]]
    if kind == "project" and project_id:
        rows = [data["project"]]
    if kind == "run":
        rows = [{key: value for key, value in run.items() if key != "context"} for run in rows]
    item_id = args.get("id")
    if item_id is not None:
        item_id = clean(item_id, "id", 100)
        rows = [row for row in rows if row["id"] == item_id]
        if not rows:
            raise ValueError("Запись Playground не найдена в этом проекте")
    elif not include_archived:
        rows = [row for row in rows if not row.get("archived_at")]
    listed = []
    for row in rows[offset:offset + limit]:
        params = {kind: row["id"]} if kind in ("stage", "variant", "reference", "artifact") else {}
        if kind in READ_VIEWS:
            params["view"] = READ_VIEWS[kind]
        listed.append({**row, "link": project_link(row["project_id"], **params)})
    return {"items": listed, "next_offset": offset + limit if offset + limit < len(rows) else None}


def write(args):
    if not isinstance(args, dict) or set(args) != {"action", "payload"}:
        raise ValueError("Ожидаются параметры action и payload")
    action, payload = args["action"], args["payload"]
    if not isinstance(action, str) or action not in HERMES_ACTIONS or action not in WRITE_FIELDS:
        raise PermissionError("Операция недоступна инструменту Hermes")
    if not isinstance(payload, dict) or set(payload).difference({"project_id", "request_id", *WRITE_FIELDS[action].split()}):
        raise ValueError("Неподдерживаемые параметры операции Playground")
    clean(payload.get("request_id"), "request_id", 128)
    return playground_runner.workspace().mutate(action, payload, actor="hermes")


def context(args):
    project_id = args.get("project_id")
    state = playground_runner.workspace().state(project_id)
    projects = [{**project, "link": project_link(project["id"])} for project in state["projects"]]
    if not project_id:
        return {"projects": projects}
    return {
        "project": state["project"], "link": project_link(project_id),
        "stages": state["stages"], "requirements": state["requirements"][-20:],
        "decisions": state["decisions"][-20:], "approved_versions": state["approved_versions"][-20:],
        "runs": [{key: run.get(key) for key in ("id", "experiment_id", "status", "error", "variant_id")}
                 for run in reversed(state["runs"][-20:])],
        "open_questions": [item for item in state["proposals"] if item["status"] == "open"][:20],
    }


def submit(args):
    kind = args.get("kind")
    if not isinstance(kind, str) or kind not in SUBMISSIONS:
        raise ValueError("Неизвестный тип предложения Playground")
    payload = {key: args[key] for key in ("project_id", "title", "request_id", "stage_id", "url") if key in args}
    payload.update(description=args.get("text", ""), type=kind)
    action = "proposal.submit" if kind == "research" and not payload.get("url") else SUBMISSIONS[kind]
    return playground_runner.workspace().mutate(action, payload, actor="hermes")


def events(args):
    project_id = args.get("project_id")
    after = args.get("after", 0)
    limit = args.get("limit", 30)
    if type(after) is not int or not 0 <= after <= MAX_EVENT_ID or type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("Неверные границы чтения событий")
    events = playground_runner.workspace().events(after=after, project_id=project_id, limit=limit)
    return {"items": [{**event, "link": project_link(event["project_id"])} for event in events],
            "after": events[-1]["id"] if events else after}


def handoff(queue, project_id, run_id):
    run = queue.run(project_id, run_id)
    context = run.get("context") or {}
    artifacts = context.get("inputs", [])
    result = io.BytesIO()
    total = 0
    with ZipFile(result, "w", ZIP_DEFLATED) as archive:
        inputs = []
        for index, artifact in enumerate(artifacts, 1):
            ident = artifact["id"] if isinstance(artifact, dict) else artifact
            data, content = queue.artifact(ident)
            if hashlib.sha256(content).hexdigest() != data["checksum"]:
                raise ValueError(f"Контрольная сумма файла не совпадает: {data['filename']}")
            total += len(content)
            if total > HANDOFF_BYTES:
                raise ValueError("Входные материалы превышают лимит пакета, 16 МиБ")
            name = data.get("filename") or data.get("name") or "artifact"
            safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", name).strip(".")[:100] or "artifact"
            entry = f"inputs/{index:02d}/{safe_name}"
            archive.writestr(entry, content)
            inputs.append({**data, "file": entry})
        manifest = {"schema_version": 1, "project_id": project_id, "run_id": run_id,
                    "experiment_id": run.get("experiment_id"), "context": context, "inputs": inputs,
                    "execution": "manual_isolated_runtime"}
        archive.writestr("handoff.json", json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False))
        archive.writestr(
            "README.txt",
            "Подготовьте отдельную рабочую директорию исполнителя. Задание, ограничения, скиллы и материалы "
            "указаны в handoff.json. Проверьте происхождение материалов перед исполнением. Возвращайте "
            "результаты в проект как новые артефакты. Сохраните идентификатор run_id для связи с запуском.\n",
        )
    return result.getvalue()
