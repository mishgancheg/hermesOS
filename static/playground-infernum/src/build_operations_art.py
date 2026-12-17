"""Prepare the original Operations portal sprite and visual reference sheet."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
from shutil import copyfile
from statistics import median

from PIL import Image, ImageOps

from build_p3_art import keep_subject, trimmed


ART = Path(__file__).resolve().parent / "operations-art"
SOURCES = ART / "source"
PORTAL_SIZE = (144, 124)
PORTAL_ANCHOR = (72, 123)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def sprite(path):
    with Image.open(path) as raw:
        image = raw.convert("RGBA")
    alpha = image.getchannel("A")
    w, h = image.size
    boundary = [alpha.getpixel(point) for point in [(0, 0), (w-1, 0), (0, h-1), (w-1, h-1)]]
    matte = max(32, min(205, round(median(boundary)) + 27))
    isolated = keep_subject(trimmed(image, cutoff=matte))
    isolated = ImageOps.contain(isolated, (PORTAL_SIZE[0]-4, PORTAL_SIZE[1]-3), Image.Resampling.NEAREST)
    finished = Image.new("RGBA", PORTAL_SIZE)
    finished.alpha_composite(isolated, ((finished.width - isolated.width) // 2, PORTAL_ANCHOR[1] + 1 - isolated.height))
    return finished


def render():
    sprite(SOURCES / "internet.png").save(ART / "internet.webp", lossless=True, method=6)
    with Image.open(SOURCES / "references.png") as original:
        sheet = original.convert("RGB")
        sheet.thumbnail((1200, 680), Image.Resampling.LANCZOS)
        sheet.save(ART / "references.webp", quality=86, method=6)
    catalog = {
        "version": 1,
        "portal": {"id": "internet", "file": "internet.webp", "size": PORTAL_SIZE,
                   "anchor": PORTAL_ANCHOR, "drawSize": [88, 76], "footprint": [3, 3]},
        "references": {"file": "references.webp", "size": sheet.size,
                       "panels": ["agent-roles", "settlement-frontier", "operations-journal"]},
        "sha256": {file: digest(ART / file) for file in ("internet.webp", "references.webp")},
        "sources": {file: digest(SOURCES / file) for file in ("internet.png", "references.png")},
    }
    (ART / "catalog.json").write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")


def verify():
    catalog = json.loads((ART / "catalog.json").read_text(encoding="utf-8"))
    assert {file:digest(ART / file) for file in catalog["sha256"]} == catalog["sha256"]
    assert {file:digest(SOURCES / file) for file in catalog["sources"]} == catalog["sources"]
    with Image.open(ART / "internet.webp") as portal:
        assert portal.size == PORTAL_SIZE
        alpha = portal.getchannel("A")
        assert all(alpha.getpixel(point) == 0 for point in [(0, 0), (143, 0), (0, 123), (143, 123)])
        assert alpha.getbbox()[3] == PORTAL_ANCHOR[1] + 1
    with Image.open(ART / "references.webp") as sheet:
        assert sheet.size == tuple(catalog["references"]["size"])
    print("Operations art: portal alpha, baseline, map dimensions and asset hashes verified.")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--portal", type=Path)
    parser.add_argument("--references", type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if not args.verify:
        if bool(args.portal) != bool(args.references):
            parser.error("--portal and --references must be supplied together")
        if args.portal:
            SOURCES.mkdir(parents=True, exist_ok=True)
            copyfile(args.portal, SOURCES / "internet.png")
            copyfile(args.references, SOURCES / "references.png")
        render()
    verify()
