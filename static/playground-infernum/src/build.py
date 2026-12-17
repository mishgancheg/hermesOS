"""Build static INFERNUM P0 HTML artifacts with no runtime dependencies."""

import json
from pathlib import Path

SOURCE = Path(__file__).parent
ROOT = SOURCE.parent


def build():
    styles = (SOURCE / "preview.css").read_text(encoding="utf-8")
    script = (SOURCE / "preview.js").read_text(encoding="utf-8")
    configs = json.loads((SOURCE / "directions.json").read_text(encoding="utf-8"))
    for template, suffix in (("preview.html", ".html"), ("component.html", "-component.html")):
        layout = (SOURCE / template).read_text(encoding="utf-8")
        for config in configs:
            data = "const config = " + json.dumps(config, ensure_ascii=False) + ";"
            html = (
                layout.replace("@@EDITION@@", config["edition"])
                .replace("@@TITLE@@", config["title"])
                .replace("@@TERRAIN@@", config["terrain"])
                .replace("@@STYLES@@", styles)
                .replace("@@CONFIG@@", data)
                .replace("@@SCRIPT@@", script)
            )
            (ROOT / (config["edition"] + suffix)).write_text(html, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    build()
