"""Write the stage manifests from finalized P4–P7 review assets."""

import json

from build_adaptive import ROOT


def artifact(key, title, kind, path, skill, **fields):
    return {"id": key, "title": title, "type": kind, "path": path, "step_skill_id": skill, **fields}


def entry(stage, key, title, label, parent, description, screenshots, extra=()):
    evidence = "p0-browser"
    skill = f"{stage}-citadel-operations"
    outputs = [
        artifact(f"{stage}-operations-preview", f"{label} · Живой прототип", "preview", "citadel-operations.html",
                 skill, preview_profile="infernum-operations", provenance="src/build_citadel.py --operations",
                 license="Оригинальные материалы Workbench. Press Start 2P — SIL OFL 1.1."),
        *(artifact(f"{stage}-operations-{suffix}", name, "screenshot", f"operations-{suffix}.png",
                   evidence, provenance="Chromium · seed 120 · изолированное состояние")
          for suffix, name in screenshots),
        artifact(f"{stage}-operations-notes", "Управление и проверка", "details",
                 "operations-notes.md", skill),
        *(artifact(f"{stage}-operations-{suffix}", name, kind, path, skill, **metadata)
          for suffix, name, kind, path, metadata in extra),
    ]
    return {
        "stage_id": stage,
        "parameters": {"scenario": "citadel-operations", "seed": 120, "review_stage": stage.upper()},
        "skills": [{"id": skill, "title": f"INFERNUM · {label}", "description": description,
                    "version": "1", "url": "operations-notes.md", "license": "Оригинальная реализация Workbench",
                    "install": "Сборка скриптом build_citadel.py --operations.",
                    "dependencies": "Canvas 2D, Книга цитадели и локальный Workbench."}],
        "variants": [{"id": key, "title": f"INFERNUM · {title}", "label": label,
                      "description": description, "actor": "codex", "version": 1,
                      "parent_variant_id": parent, "skill_ids": [skill, evidence, "p0-retro"],
                      "input_ids": ["p3-citadel-preview"], "artifacts": outputs}],
    }


def main():
    p4 = "p4-citadel-system"
    p5 = "p5-citadel-city"
    p6 = "p6-citadel-observation"
    manifests = [
        entry("p4", p4, "Иерархия и журнал системы", "Иерархия и журнал", "p3-citadel-book",
              "Интерактивная схема связей Workbench и журнал событий с фильтрами и переходом к сооружению.",
              [("hierarchy", "Схема направленных связей"), ("mobile", "Иерархия на телефоне")]),
        entry("p5", p5, "Строительство, агенты и город", "Строительство и агенты", p4,
              "Проекты модулей, проверка площадок, реестр доступных юнитов и журнал сохранённых изменений.",
              [("construction", "Каталог строительства и проверенная площадка"),
               ("city-journal", "Журнал после установки"), ("agents", "Демонстрационный состав юнитов")]),
        entry("p6", p6, "Наблюдения Workbench", "Интеграция с Workbench", p5,
              "Авторизованная проекция местных модулей, известных событий и агрегатов маршрутов Workbench.",
              [("hierarchy", "Структура демонстрационных связей"), ("live", "Журнал системы · Локальные наблюдения Workbench")]),
        entry("p7", "p7-citadel-release-candidate", "Кандидат к локальному внедрению", "Проверка и подготовка", p6,
              "Проверенные главы P4–P6, повторное открытие карты, сохранение состояния и сценарий локального отката.",
              [("mobile", "Адаптивное представление")],
              [("guide", "Руководство владельца INFERNUM", "docs", "infernum-owner-guide.html", {"provenance": "Иллюстрированное руководство · Chromium"}),
               ("references", "Будущие сцены · Агенты, граница города и журнал", "image",
                "src/operations-art/references.webp", {"provenance": "Оригинальная графика ImageGen"}),
               ("portal", "Растровый портал Интернет", "image", "src/operations-art/internet.webp",
                {"provenance": "Оригинальная графика ImageGen"})]),
    ]
    for manifest in manifests:
        for variant in manifest["variants"]:
            for item in variant["artifacts"]:
                if not (ROOT / item["path"]).is_file():
                    raise FileNotFoundError(item["path"])
    for manifest in manifests:
        path = ROOT / f"manifest-operations-{manifest['stage_id']}.json"
        path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
