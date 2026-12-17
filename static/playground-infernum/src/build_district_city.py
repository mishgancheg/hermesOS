"""Bundle the district map as a standalone Playground preview."""

import json

from build_rework import ART, NAMES, ROOT, SOURCE, b64


def build():
    assets = {name: "data:image/webp;base64," + b64(ART / f"{name}.webp")
              for name in (*NAMES, "terrain")}
    fonts = ROOT.parent / "devils-art"
    style = (SOURCE / "district-city.css").read_text(encoding="utf-8")
    style = style.replace("@@FONT@@", b64(fonts / "press-start-2p.ttf"))
    scripts = [(SOURCE / name).read_text(encoding="utf-8")
               for name in ("district-terrain.js", "district-city.js")]
    template = (SOURCE / "district-city.html").read_text(encoding="utf-8")
    preview = (template.replace("@@CSS@@", style)
               .replace("@@ASSETS@@", "const images = " + json.dumps(assets) + ";")
               .replace("@@SOURCE@@", "\n".join(scripts)))
    license_path = fonts / "OFL-PressStart2P.txt"
    license_text = license_path.read_text(encoding="utf-8").replace("<!--", "").replace("-->", "")
    (ROOT / "a-districts.html").write_text(preview + "\n<!--\n" + license_text + "\n-->\n", encoding="utf-8")


if __name__ == "__main__":
    build()
