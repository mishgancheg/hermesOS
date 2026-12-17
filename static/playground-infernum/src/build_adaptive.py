"""Bundle the three INFERNUM experiments for the isolated Playground iframe."""

import base64
import json
from pathlib import Path


SOURCE = Path(__file__).resolve().parent
ROOT = SOURCE.parent
ALGORITHMS = ("a", "b", "c")


def read(name):
    return (SOURCE / name).read_text(encoding="utf-8")


def b64(path):
    return base64.b64encode(path.read_bytes()).decode("ascii")


def javascript(value):
    return json.dumps(value, ensure_ascii=False).replace("<", "\\u003c")


def build():
    fonts = ROOT.parent / "devils-art"
    assets = {path.stem: f"data:image/webp;base64,{b64(path)}"
              for path in sorted((SOURCE / "rework-art").glob("*.webp"))}
    style = (read("district-city.css") + "\n" + read("adaptive-ui.css"))
    style = style.replace("@@FONT@@", b64(fonts / "press-start-2p.ttf"))
    engine = "\n".join(read(name) for name in ("adaptive-quality.js", "adaptive-engine.js"))
    worker = javascript(engine + "\n" + read("adaptive-worker.js"))
    app = "\n".join((engine, f"const ADAPTIVE_WORKER_SOURCE = {worker};",
                     read("adaptive-session.js"), read("adaptive-ui.js")))
    template = read("adaptive-ui.html")
    license_text = (fonts / "OFL-PressStart2P.txt").read_text(encoding="utf-8")
    license_text = license_text.replace("<!--", "").replace("-->", "")
    for algorithm in ALGORITHMS:
        preview = (template.replace("@@MODE@@", javascript(algorithm.upper()))
                   .replace("@@CSS@@", style)
                   .replace("@@ASSETS@@", "const images = " + javascript(assets) + ";")
                   .replace("@@SOURCE@@", app))
        (ROOT / f"adaptive-{algorithm}.html").write_text(
            preview + "\n<!--\n" + license_text + "\n-->\n", encoding="utf-8")


if __name__ == "__main__":
    build()
