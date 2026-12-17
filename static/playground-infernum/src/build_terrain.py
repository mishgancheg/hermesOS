"""Bundle Terrain Lab with its versioned assets and isolated worker source."""

import json

from build_adaptive import ROOT, SOURCE, b64, javascript, read


TERRAIN_ENGINE = ("terrain-geography.js", "terrain-hydrology.js", "terrain-world.js", "terrain-decor.js",
                  "adaptive-quality.js", "adaptive-engine.js", "terrain-city.js")


def build():
    fonts = ROOT.parent / "devils-art"
    art = SOURCE / "terrain-art"
    catalog = json.loads((art / "catalog.json").read_text(encoding="utf-8"))
    assets = {path.stem: f"data:image/webp;base64,{b64(path)}"
              for path in sorted((SOURCE / "rework-art").glob("*.webp")) if path.stem != "terrain"}
    assets["terrainAtlas"] = f"data:image/webp;base64,{b64(art / 'terrain-atlas.webp')}"
    prefix = f"const TERRAIN_CATALOG = {javascript(catalog)};\n"
    engine = "\n".join(read(name) for name in TERRAIN_ENGINE)
    worker = javascript(prefix + engine + "\n" + read("adaptive-worker.js") + "\n" + read("terrain-worker.js"))
    browser = "\n".join((engine, f"const ADAPTIVE_WORKER_SOURCE = {worker};", read("adaptive-session.js"),
                          read("terrain-session.js"), read("terrain-renderer.js"), read("terrain-lab.js")))
    style = (read("district-city.css") + "\n" + read("terrain-lab.css")).replace("@@FONT@@", b64(fonts / "press-start-2p.ttf"))
    template = read("terrain-lab.html")
    license_text = (fonts / "OFL-PressStart2P.txt").read_text(encoding="utf-8").replace("<!--", "").replace("-->", "")
    preview = (template.replace("@@CSS@@", style)
               .replace("@@ASSETS@@", prefix + f"const images = {javascript(assets)};")
               .replace("@@SOURCE@@", browser))
    (ROOT / "terrain-lab.html").write_text(preview + "\n<!--\n" + license_text + "\n-->\n", encoding="utf-8")


if __name__ == "__main__":
    build()
