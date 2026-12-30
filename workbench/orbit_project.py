"""Repository-owned ORBIT project and self-contained Playground preview."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "static" / "orbit"
REVISION = "orbit-project-v1"
SCRIPTS = ("adapter.js", "layout.js", "renderer.js", "orbit.js", "demo-bootstrap.js")
DOCUMENTS = (
    ("orbit-mapping-document", "Маппинг INFERNUM → ORBIT", "orbit-mapping", "orbit-mapping.md"),
    ("orbit-architecture-document", "Архитектура и план реализации", "orbit-mapping", "orbit-architecture.md"),
    ("orbit-layout-document", "Математика орбит и оценка раскладки", "orbit-layout", "orbit-layout.md"),
    ("orbit-qa-document", "Проверка интеграции и производительности", "orbit-qa", "orbit-qa.md"),
)
STAGES = (
    ("orbit-mapping", "Mapping & Architecture", "Семантическое соответствие и общий контракт.", ()),
    ("orbit-visual", "Visual Projection", "Геометрическая карта и инспекторы.", ("orbit-mapping",)),
    ("orbit-motion", "Motion & Supernova", "Потоки, жизненный цикл и анимации.", ("orbit-visual",)),
    ("orbit-layout", "Adaptive Layout", "Детерминированные орбиты, оценки и реконфигурация.", ("orbit-mapping",)),
    ("orbit-qa", "Integration & QA", "Авторизованный экран, Playground и регрессия.", ("orbit-motion", "orbit-layout")),
)


def available():
    files = [ASSETS / name for name in (*SCRIPTS, "orbit.css", "layout-worker.js")]
    files.extend(ROOT / "docs" / name for _, _, _, name in DOCUMENTS)
    return all(path.is_file() for path in files)


def text(name):
    return (ASSETS / name).read_text(encoding="utf-8")


def demo_html():
    """Inline exactly the same renderer, adapter and layout as the live app.

    Playground previews have an opaque origin and no access to backend APIs.
    The only worker code is the repository's layout implementation and handler.
    """
    worker = text("layout.js") + "\n" + text("layout-worker.js")
    scripts = "\n".join(f"<script>{text(name)}</script>" for name in SCRIPTS)
    return ("<!doctype html>\n<html lang='ru'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width, initial-scale=1'>"
            "<title>ORBIT · демонстрационный прототип</title>"
            "<style>html,body{margin:0;height:100%;font-family:Inter,Segoe UI,sans-serif}"
            "*{box-sizing:border-box}[hidden]{display:none!important}"
            "#orbit-demo{height:100%;min-height:0}button,input,select{font:inherit}\n"
            f"{text('orbit.css')}</style></head><body><main id='orbit-demo'></main>"
            f"<script id='orbit-worker-source' type='text/plain'>{worker}</script>\n"
            f"{scripts}</body></html>").encode("utf-8")


def register(conn):
    from .playground import artifact_data, event, new_item

    # A prior owner-created project with the reserved id must never be overwritten.
    if conn.execute("SELECT 1 FROM records WHERE kind='project' AND id='orbit'").fetchone():
        return
    new_item(conn, "project", None, key="orbit", title="ORBIT", type="game-interface",
             description="Орбитальная карта существующих служб Hermes и их направленных каналов.",
             current_stage_id="orbit-qa", goals=["Наблюдать систему Workbench", "Исследовать визуальные орбиты и рост"],
             constraints=["Общий источник данных с INFERNUM", "Демонстрационная топология изолирована", "Визуальные настройки отдельны"],
             criteria=["Точность данных", "Читаемость", "Доступность", "Стабильный рост", "Производительность"])
    event(conn, "orbit", "project.created", "system", "orbit", project_id="orbit")
    for index, (ident, title, description, dependencies) in enumerate(STAGES):
        new_item(conn, "stage", "orbit", key=ident, title=title, description=description,
                 code=f"O{index}", depends_on=list(dependencies),
                 status="review", criteria=[description])
    for ident, title, stage, filename in DOCUMENTS:
        artifact_data(conn, "orbit", (ROOT / "docs" / filename).read_bytes(), filename=filename,
                      mime_type="text/markdown", artifact_type="report" if stage == "orbit-qa" else "docs",
                      title=title, key=ident, stage_id=stage, actor="system",
                      provenance=f"docs/{filename}")
    artifact_data(conn, "orbit", (ASSETS / "renderer.js").read_bytes(), filename="renderer.js",
                  mime_type="text/javascript", artifact_type="code", title="Canvas renderer ORBIT",
                  key="orbit-renderer-source", stage_id="orbit-visual", actor="system",
                  provenance="static/orbit/renderer.js")
    preview = artifact_data(conn, "orbit", demo_html(), filename="orbit-demo.html", mime_type="text/html",
                            artifact_type="preview", title="ORBIT · живая демонстрация", key="orbit-live-preview",
                            stage_id="orbit-motion", variant_id="orbit-interactive", trusted=True,
                            preview_profile="orbit-demo", actor="system", provenance="static/orbit/ (repository bundle)")
    screenshot_id = None
    if (ASSETS / "demo-cover.png").is_file():
        screenshot_id = artifact_data(conn, "orbit", (ASSETS / "demo-cover.png").read_bytes(),
                                      filename="demo-cover.png", mime_type="image/png", artifact_type="screenshot",
                                      title="ORBIT · карта демо", key="orbit-demo-cover", stage_id="orbit-motion",
                                      variant_id="orbit-interactive", actor="system", provenance="Chromium capture")['id']
    new_item(conn, "variant", "orbit", key="orbit-interactive", title="ORBIT · Сверхновая",
             description="Интерактивная демонстрационная система. Добавление модуля, орбитальный рост и инспекторы.",
             stage_id="orbit-motion", preview_id=preview["id"], screenshot_id=screenshot_id,
             details_id="orbit-architecture-document", parent_variant_id=None, version=1,
             experiment_id=None, run_id=None, review_status="review", review_scores={}, actor="system",
             principles=["Геометрические модули", "Независимые направленные каналы", "Плавные подтверждённые добавления"])
    new_item(conn, "reference", "orbit", key="orbit-demo-reference", title="Интерактивный референс ORBIT",
             description="Демо с контролируемой топологией и анимацией сверхновой.", stage_id="orbit-motion",
             variant_id="orbit-interactive", artifact_id=preview["id"], url="", actor="system", tags=["ORBIT", "Демо"])
    event(conn, "orbit", "variant.created", "system", "orbit-interactive", variant_id="orbit-interactive",
          artifact_ids=[preview["id"]], source="repository-import")
