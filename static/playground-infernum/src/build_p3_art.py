"""Slice original Citadel Book source sheets and verify the isolated P3 map skin."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
from shutil import copyfile

from PIL import Image, ImageChops, ImageOps, ImageStat

HERE = Path(__file__).resolve().parent
ART = HERE / "p3-art"
SOURCE = ART / "source"
ORIGINAL_BUILDINGS = HERE / "rework-art"
ORIGINAL_TERRAIN = HERE / "terrain-art"
BOOK = (
    ("leather", (0, 0),  "texture", (144, 144)),
    ("paper", (1, 0), "texture", (144, 144)),
    ("spine", (2, 0), "ornament", (100, 260)),
    ("page-edge", (3, 0), "ornament", (260, 100)),
    ("bronze", (4, 0), "ornament", (98, 98)),
    ("engraving", (0, 1), "illustration", (234, 280)),
    ("icon-map", (1, 1), "icon", (64, 64)),
    ("icon-hierarchy", (2, 1), "icon", (64, 64)),
    ("icon-system", (3, 1), "icon", (64, 64)),
    ("icon-build", (4, 1), "icon", (64, 64)),
    ("icon-agents", (0, 2), "icon", (64, 64)),
    ("icon-history", (1, 2), "icon", (64, 64)),
    ("icon-settings", (2, 2), "icon", (64, 64)),
    ("icon-book", (3, 2), "icon", (80, 80)),
    ("roll-end", (4, 2), "ornament", (78, 186)),
)
BUILDINGS = ("hermes", "archive", "models", "drafts", "telegram", "feed")


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def cell(image, grid, coord, margin=0):
    columns, rows = grid
    c, r = coord
    return image.crop((
        round(image.width * c / columns) + margin, round(image.height * r / rows) + margin,
        round(image.width * (c + 1) / columns) - margin, round(image.height * (r + 1) / rows) - margin,
    ))


def trimmed(sprite, cutoff=32):
    alpha = sprite.getchannel("A")
    bounds = alpha.point(lambda value: 255 if value > max(66, cutoff + 5) else 0).getbbox()
    if not bounds:
        raise ValueError("An isolated P3 texture sprite has no alpha silhouette.")
    sprite = sprite.crop(bounds)
    def matte(value):
        if cutoff > 32:
            return max(0, min(255, (value - cutoff) * 7))
        return 0 if value < cutoff else value

    sprite.putalpha(sprite.getchannel("A").point(matte))
    return sprite


def keep_subject(sprite):
    """Remove disconnected matte specks and adjacent cell spill from one building."""
    width, height = sprite.size
    alpha = sprite.getchannel("A").tobytes()
    seen = bytearray(len(alpha))
    largest = []
    for start, value in enumerate(alpha):
        if not value or seen[start]:
            continue
        component = [start]
        seen[start] = 1
        for index in component:
            x, y = index % width, index // width
            neighbors = (
                index + 1 if x + 1 < width else -1, index - 1 if x else -1,
                index + width if y + 1 < height else -1, index - width if y else -1,
            )
            for peer in neighbors:
                if peer < 0 or seen[peer] or not alpha[peer]:
                    continue
                seen[peer] = 1
                component.append(peer)
        if len(component) > len(largest):
            largest = component
    matte = bytearray(len(alpha))
    for index in largest:
        matte[index] = alpha[index]
    sprite.putalpha(Image.frombytes("L", sprite.size, bytes(matte)))
    return sprite.crop(sprite.getchannel("A").getbbox())


def pack(name, art, role):
    path = ART / f"{name}.webp"
    art.save(path, "WEBP", lossless=True, method=6)
    return dict(name=name, file=path.name, role=role, width=art.width, height=art.height, sha256=digest(path))


def texture(image, target, tone):
    gray = ImageOps.grayscale(image)
    safe = gray.crop((gray.width * .15, gray.height * .15, gray.width * .85, gray.height * .85))
    gray = ImageOps.fit(safe, target, Image.Resampling.LANCZOS)
    source_mean = ImageStat.Stat(gray).mean[0]
    reference = tuple(bytes.fromhex(tone))
    return Image.merge("RGB", tuple(gray.point(
        lambda value: max(0, min(255, round(channel + (value - source_mean) * .55)))) for channel in reference))


def book_parts():
    parts = []
    with Image.open(SOURCE / "book.png") as original:
        atlas = original.convert("RGBA")
        for key, coord, role, maximum in BOOK:
            piece = cell(atlas, (5, 3), coord, margin=6)
            if role == "texture":
                surface = texture(piece, maximum, "171210" if key == "leather" else "30251F")
                if key == "paper":
                    parts.append(pack("scroll", texture(piece, maximum, "271B16"), role))
            else:
                surface = trimmed(piece)
                surface.thumbnail(maximum, Image.Resampling.NEAREST)
            parts.append(pack(key, surface, role))
    return parts


def terrain_skin():
    atlas_path = ORIGINAL_TERRAIN / "terrain-atlas.webp"
    catalog = json.loads((ORIGINAL_TERRAIN / "catalog.json").read_text(encoding="utf-8"))
    with Image.open(atlas_path) as source:
        atlas = source.convert("RGBA")
    for spec in catalog["entries"]:
        x, y, w, h = spec["rect"]
        padding = 2
        bounds = (x - padding, y - padding, x + w + padding, y + h + padding)
        patch = atlas.crop(bounds)
        color = patch.convert("RGB")
        factor, warmth, floor = {
            "steppe": (.83, 2, 0),
            "forest": (.72, -2, 0),
            "mountain": (.79, -3, 1),
            "lava": (.75, 4, 0),
        }[spec["biome"]]
        if spec["role"] == "prop":
            factor *= .91
        red, green, blue = color.split()
        color = Image.merge("RGB", (
            red.point(lambda value: max(0, value * factor + warmth)),
            green.point(lambda value: value * factor + floor),
            blue.point(lambda value: max(0, value * factor - warmth)),
        )).convert("RGBA")
        color.putalpha(patch.getchannel("A"))
        atlas.paste(color, bounds[:2])
    return pack("map-terrain", atlas, "atlas")


def building_skin():
    parts = []
    with Image.open(SOURCE / "map.png") as raw:
        atlas = raw.convert("RGBA")
        for index, name in enumerate(BUILDINGS):
            with Image.open(ORIGINAL_BUILDINGS / f"{name}.webp") as reference:
                old = reference.convert("RGBA")
            bounds = old.getchannel("A").getbbox()
            left, top, right, bottom = bounds
            incoming = keep_subject(trimmed(cell(atlas, (3, 2), (index % 3, index // 3)), cutoff=206))
            incoming.thumbnail((right - left, bottom - top), Image.Resampling.NEAREST)
            frame = Image.new("RGBA", old.size)
            frame.alpha_composite(incoming, (left + (right-left-incoming.width)//2, bottom-incoming.height))
            parts.append(pack("map-" + name, frame, "building"))
    return parts


def save():
    items = book_parts() + [terrain_skin()] + building_skin()
    catalog = dict(
        version=1, entries=items,
        sources={path.name:digest(path) for path in sorted(SOURCE.glob("*.png"))},
        originalTerrain=digest(ORIGINAL_TERRAIN / "terrain-atlas.webp"),
    )
    (ART / "catalog.json").write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")


def verify():
    metadata = json.loads((ART / "catalog.json").read_text(encoding="utf-8"))
    assert len(metadata["entries"]) == 23
    assert {name:digest(SOURCE / name) for name in metadata["sources"]} == metadata["sources"]
    assert digest(ORIGINAL_TERRAIN / "terrain-atlas.webp") == metadata["originalTerrain"]
    for entry in metadata["entries"]:
        path = ART / entry["file"]
        assert digest(path) == entry["sha256"]
        with Image.open(path) as piece:
            assert piece.size == (entry["width"], entry["height"])
            if entry["role"] in ("ornament", "building", "icon", "illustration"):
                assert piece.getchannel("A").getextrema()[0] == 0
    with Image.open(ORIGINAL_TERRAIN / "terrain-atlas.webp") as old, Image.open(ART / "map-terrain.webp") as new:
        assert old.size == new.size
        assert not ImageChops.difference(old.getchannel("A"), new.getchannel("A")).getbbox()
    for name in BUILDINGS:
        with Image.open(ORIGINAL_BUILDINGS / f"{name}.webp") as old, Image.open(ART / f"map-{name}.webp") as new:
            assert old.size == new.size
            assert old.getchannel("A").getbbox()[3] == new.getchannel("A").getbbox()[3]
    print("P3 art: 23 pieces, source and binary hashes, alpha and terrain rectangles, building size and foot anchors verified.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--book", type=Path)
    parser.add_argument("--map", type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if not args.verify:
        if bool(args.book) != bool(args.map):
            parser.error("--book and --map must be supplied together")
        if args.book:
            SOURCE.mkdir(parents=True, exist_ok=True)
            copyfile(args.book, SOURCE / "book.png")
            copyfile(args.map, SOURCE / "map.png")
        save()
    verify()
