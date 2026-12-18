"""Bundle the playable P3 reference for the isolated Playground iframe."""

import json

from build_adaptive import ROOT, SOURCE, b64, javascript, read
from build_terrain import TERRAIN_ENGINE


def image_url(path):
    return f"data:image/webp;base64,{b64(path)}"


def build(*, operations=False, demolition=False):
    operations = operations or demolition
    assets = SOURCE / "p3-art"
    fonts = ROOT.parent / "devils-art"
    catalog = json.loads((SOURCE / "terrain-art/catalog.json").read_text(encoding="utf-8"))
    ui = json.loads((assets / "catalog.json").read_text(encoding="utf-8"))
    palette = ":root{"
    for entry in ui["entries"]:
        if not entry["name"].startswith("map-"):
            palette += f"--p3-{entry['name']}:url({image_url(assets / entry['file'])});"
    palette += "}"
    font = '@font-face{font-family:"Infernum Bitmap";src:url(data:font/ttf;base64,' + b64(fonts / "press-start-2p.ttf") + ')}'
    operation_styles = ("p4-system.css", "p5-city.css") if operations else ()
    if demolition:
        operation_styles += ("p8-demolition.css",)
    style = "\n".join((palette, font, *(read(name) for name in ("p3-citadel.css", "p3-book.css", *operation_styles))))
    buildings = ("hermes", "telegram", "archive", "drafts", "feed", "models")
    classic = {name: image_url(SOURCE / "rework-art" / f"{name}.webp") for name in buildings}
    classic["terrainAtlas"] = image_url(SOURCE / "terrain-art/terrain-atlas.webp")
    renewed = {name: image_url(assets / f"map-{name}.webp") for name in buildings}
    renewed["terrainAtlas"] = image_url(assets / "map-terrain.webp")
    if operations:
        classic["internet"] = renewed["internet"] = image_url(SOURCE / "operations-art/internet.webp")
    prefix = f"const TERRAIN_CATALOG={javascript(catalog)};\n"
    engine = "\n".join(read(name) for name in (*TERRAIN_ENGINE, "p3-frontier.js"))
    worker = javascript("\n".join((prefix, engine, read("adaptive-worker.js"), read("p3-worker.js"))))
    legacy = read("district-city.js").split("const tower =", 1)[1].split("const assets =", 1)[0]
    districts = "const tower =" + legacy + "\nconst P3_DISTRICTS=sectors, P3_DISTRICT_POSITIONS=positions.district;"
    operation_scripts = ("p4-system.js", "p5-city.js", "p6-operations.js") if operations else ()
    if demolition:
        operation_scripts += ("p8-demolition.js",)
    app = "\n".join((engine, f"const ADAPTIVE_WORKER_SOURCE={worker};", districts,
                     *(read(name) for name in ("adaptive-session.js", "terrain-renderer.js", "p3-preferences.js",
                                               "p3-world-session.js", "p3-map.js", "p3-book.js",
                                               *operation_scripts, "p3-citadel.js"))))
    image_sources = javascript({"classic": classic, "renewed": renewed})
    preview = (read("p3-citadel.html").replace("@@CSS@@", style)
               .replace("@@ASSETS@@", prefix + f"const P3_IMAGES={image_sources};")
               .replace("@@SOURCE@@", app))
    license_text = (fonts / "OFL-PressStart2P.txt").read_text(encoding="utf-8").replace("-->", "")
    if demolition:
        license_text = "\n".join(line.rstrip() for line in license_text.split("\n"))
        filename = "citadel-operations-p8.html"
    else:
        filename = "citadel-operations.html" if operations else "citadel-book.html"
    (ROOT / filename).write_text(preview + "\n<!--\n" + license_text + "\n-->\n", encoding="utf-8", newline="\n" if demolition else None)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--operations", action="store_true")
    parser.add_argument("--demolition", action="store_true")
    args = parser.parse_args()
    build(operations=args.operations, demolition=args.demolition)
