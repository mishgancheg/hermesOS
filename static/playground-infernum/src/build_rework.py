"""Prepare independent pixel assets and build the standalone Ashen Citadel preview."""

import argparse
import base64
import json
from pathlib import Path

from PIL import Image

SOURCE = Path(__file__).parent
ROOT = SOURCE.parent
ART = SOURCE / "rework-art"
NAMES = ("hermes", "archive", "models", "drafts", "telegram", "feed")


def prepare(atlas_path, terrain_path):
    ART.mkdir(exist_ok=True)
    with Image.open(atlas_path) as atlas:
        width, height = atlas.width // 3, atlas.height // 2
        for i, name in enumerate(NAMES):
            x, y = (i % 3) * width, (i // 3) * height
            sprite = atlas.crop((x, y, x + width, y + height)).convert("RGBA")
            bounds = sprite.getchannel("A").point(lambda value: 255 if value > 69 else 0).getbbox()
            sprite = sprite.crop(bounds)
            sprite = sprite.resize((sprite.width // 2, sprite.height // 2), Image.Resampling.NEAREST)
            sprite.save(ART / f"{name}.webp", lossless=True, method=6)
    with Image.open(terrain_path) as terrain:
        texture = terrain.convert("RGB").resize((768, 512), Image.Resampling.NEAREST)
        texture.save(ART / "terrain.webp", lossless=True, method=6)


def b64(path):
    return base64.b64encode(path.read_bytes()).decode("ascii")


def build():
    assets = {name: "data:image/webp;base64," + b64(ART / f"{name}.webp") for name in (*NAMES, "terrain")}
    fonts = ROOT.parent / "devils-art"
    style = (SOURCE / "rework.css").read_text(encoding="utf-8").replace("@@FONT@@", b64(fonts / "press-start-2p.ttf"))
    license_text = (fonts / "OFL-PressStart2P.txt").read_text(encoding="utf-8").replace("<!--", "").replace("-->", "")
    html = ((SOURCE / "rework.html").read_text(encoding="utf-8").replace("@@CSS@@", style)
            .replace("@@ASSETS@@", "const images = " + json.dumps(assets) + ";")
            .replace("@@SOURCE@@", (SOURCE / "rework.js").read_text(encoding="utf-8")))
    (ROOT / "a-rework.html").write_text(html + "\n<!--\n" + license_text + "\n-->\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--atlas", type=Path)
    parser.add_argument("--terrain", type=Path)
    args = parser.parse_args()
    if bool(args.atlas) != bool(args.terrain):
        parser.error("--atlas and --terrain must be supplied together")
    if args.atlas:
        prepare(args.atlas, args.terrain)
    build()
