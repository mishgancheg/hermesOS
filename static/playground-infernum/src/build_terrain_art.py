"""Pack, verify and illustrate the original terrain atlas for Terrain Lab."""

import argparse
import hashlib
import json
from pathlib import Path
from shutil import copyfile

from PIL import Image, ImageDraw, ImageFont, ImageOps

HERE = Path(__file__).resolve().parent
ART = HERE / "terrain-art"
SOURCES = ART / "source"
DIM = 96
PAD = 2
MATERIALS = {
    "steppe": ("Пепельная земля", "Пористый обсидиан", "Треснувший базальт"),
    "forest": ("Грибная почва", "Фиолетовый мицелий", "Сплетённые корни"),
    "mountain": ("Сланцевые уступы", "Стенка ущелья", "Каменная осыпь"),
    "lava": ("Лавовое русло", "Корка бассейна", "Горячие трещины"),
}
PROPS = (
    ("mushroom-canopy", "Лесной зонтик", "forest", 116, (2.1, 2.0), True),
    ("mushroom-shelves", "Ярусный гриб", "forest", 99, (1.7, 1.6), True),
    ("mushroom-colony", "Грибная колония", "forest", 64, (.85, .85), False),
    ("violet-crystal", "Фиолетовые кристаллы", "forest", 70, (1.05, 1.05), True),
    ("monolith", "Пепельный монолит", "steppe", 81, (1.2, 1.05), True),
    ("dead-tree", "Сухое дерево", "steppe", 100, (1.4, 1.35), True),
    ("ruin", "Каменная руина", "steppe", 130, (2.15, 2), True),
    ("cinder-grass", "Обугленная трава", "steppe", 49, (.55, .50), False),
    ("basalt-columns", "Базальтовые колонны", "mountain", 113, (1.7, 1.8), True),
    ("scree", "Глыбы и осыпь", "mountain", 70, (.9, .75), False),
    ("cave-arch", "Арка ущелья", "mountain", 127, (2.3, 1.9), True),
    ("dry-roots", "Сухие корни", "forest", 62, (.85, .75), False),
)
HYDRO = (
    ("bank-steppe", "Обсидиановый берег", "steppe", 92, (0, 0), False),
    ("bank-forest", "Обугленный мицелий", "forest", 93, (0, 0), False),
    ("bank-mountain", "Уступ лавового берега", "mountain", 101, (0, 0), False),
    ("fall-1", "Широкая струя лавопада", "lava", 39, (0, 0), False),
    ("fall-2", "Импульс и брызги", "lava", 39, (0, 0), False),
    ("lava-island", "Остров корки озера", "lava", 85, (0, 0), False),
)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def split(image, columns, rows, col, row, edge=0):
    left = round(col * image.width / columns)
    right = round((col + 1) * image.width / columns)
    top = round(row * image.height / rows)
    bottom = round((row + 1) * image.height / rows)
    return image.crop((left + edge, top + edge, right - edge, bottom - edge))


def lerp(a, b, weight):
    return tuple(round(x + (y - x) * weight) for x, y in zip(a, b, strict=True))


def smooth(value):
    unit = min(1, max(0, value))
    return unit * unit * (3 - 2 * unit)


def periodic(swatch):
    """Move source discontinuities inward and quilt them over with real grain."""
    square = Image.new("RGB", (DIM, DIM))
    period = DIM - 1
    half = period / 2
    for y in range(DIM):
        primary_y = (y + period // 2) % period
        fill_y = (y + period // 4) % period
        blend_y = smooth((abs((y % period) - half) - 4) / 15)
        for x in range(DIM):
            primary_x = (x + period // 2) % period
            fill_x = (x + period // 4) % period
            blend_x = smooth((abs((x % period) - half) - 4) / 15)
            body = lerp(swatch.getpixel((fill_x, primary_y)), swatch.getpixel((primary_x, primary_y)), blend_x)
            patch = lerp(swatch.getpixel((fill_x, fill_y)), swatch.getpixel((primary_x, fill_y)), blend_x)
            square.putpixel((x, y), lerp(patch, body, blend_y))
    return square


def wrap_swatches(swatch, reference):
    """Share periodic, fully textured boundary strips among material variants."""
    square = Image.new("RGB", (DIM, DIM))
    east = DIM - 1
    for y in range(DIM):
        for x in range(DIM):
            weight = smooth(min(x, east - x, y, east - y) / 13)
            shade = lerp(reference.getpixel((x, y)), swatch.getpixel((x, y)), weight)
            square.putpixel((x, y), shade)
    return square.convert("RGBA")


def entry(key, label, biome, role, sprite, width, footprint=(0, 0), blocking=False):
    return dict(id=key, label=label, role=role, biome=biome,
                anchor=[sprite.width / 2, sprite.height - 1], drawWidth=width,
                height=round(width * sprite.height / sprite.width, 3),
                footprint=footprint, blocking=blocking)


def swatches(path):
    result = []
    with Image.open(path) as atlas:
        for col, (biome, names) in enumerate(MATERIALS.items()):
            family = [periodic(split(atlas, 4, 3, col, row, 12).convert("RGB")
                               .resize((DIM, DIM), Image.Resampling.NEAREST)) for row in range(3)]
            for row, name in enumerate(names):
                icon = wrap_swatches(family[row], family[0])
                result.append((entry(f"{biome}-{row + 1}", name, biome, "material", icon, 46), icon))
    return result


def cut_props(path, definitions, columns, role):
    result = []
    with Image.open(path) as raw:
        atlas = raw.convert("RGBA")
        for i, (key, label, biome, draw_width, footprint, blocking) in enumerate(definitions):
            icon = split(atlas, columns, len(definitions) // columns, i % columns, i // columns)
            mask = icon.getchannel("A")
            bounds = mask.point(lambda alpha: 255 if alpha >= 55 else 0).getbbox()
            if not bounds or bounds == (0, 0, icon.width, icon.height):
                raise ValueError(f"{key} lacks an isolated alpha silhouette")
            icon = icon.crop(bounds)
            icon.thumbnail((120, 132), Image.Resampling.NEAREST)
            icon.putalpha(icon.getchannel("A").point(lambda alpha: 0 if alpha < 20 else alpha))
            result.append((entry(key, label, biome, role, icon, draw_width, footprint, blocking), icon))
    return result


def extrude(atlas, tile, x, y):
    w, h = tile.size
    atlas.paste(tile.resize((w + 2 * PAD, h + 2 * PAD), Image.Resampling.NEAREST), (x - PAD, y - PAD))
    atlas.paste(tile, (x, y))
    atlas.paste(tile.crop((0, 0, 1, h)).resize((PAD, h)), (x - PAD, y))
    atlas.paste(tile.crop((w - 1, 0, w, h)).resize((PAD, h)), (x + w, y))
    atlas.paste(tile.crop((0, 0, w, 1)).resize((w, PAD)), (x, y - PAD))
    atlas.paste(tile.crop((0, h - 1, w, h)).resize((w, PAD)), (x, y + h))


def pack(items):
    atlas = Image.new("RGBA", (780, 720))
    for i, (metadata, image) in enumerate(items):
        x, y = 130 * (i % 6) + PAD, 144 * (i // 6) + PAD
        extrude(atlas, image, x, y)
        metadata["rect"] = [x, y, image.width, image.height]
    return atlas


def write_catalog(items):
    atlas = pack(items)
    atlas_path = ART / "terrain-atlas.webp"
    atlas.save(atlas_path, lossless=True, method=6)
    collection = {biome: [f"{biome}-{i}" for i in range(1, 4)] for biome in MATERIALS}
    collection["slope"] = ["mountain-2", "mountain-3"]
    catalog = dict(
        version=1, atlas={"width":atlas.width,"height":atlas.height,"sha256":digest(atlas_path)},
        entries=[metadata for metadata, _ in items], materials=collection,
        animations={"lavapad":["fall-1","fall-2"],"lavaMaterials":["lava-1","lava-2","lava-3"]},
        sourceChecksums={path.name:digest(path) for path in sorted(SOURCES.glob("*.png"))},
    )
    (ART / "catalog.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return atlas, catalog


def cropped(atlas, spec):
    x, y, w, h = spec["rect"]
    return atlas.crop((x, y, x + w, y + h))


def make_contact(atlas, catalog):
    sheet = Image.new("RGB", (1060, 1060), "#151116")
    draw = ImageDraw.Draw(sheet)
    font_dir = HERE.parents[1] / "devils-art"
    font = ImageFont.truetype(str(font_dir / "press-start-2p.ttf"), 10)
    small = ImageFont.truetype(str(font_dir / "press-start-2p.ttf"), 8)
    draw.rectangle((8, 8, 1051, 1051), outline="#6b4c42")
    draw.text((28, 29), "INFERNUM · ЛАНДШАФТ · АТЛАС 01", fill="#edc994", font=font)
    for index, key in enumerate(MATERIALS):
        x = 28 + index * 257
        draw.text((x, 69), key.upper(), fill="#e1af83", font=font)
        for row, identifier in enumerate(catalog["materials"][key]):
            spec = next(item for item in catalog["entries"] if item["id"] == identifier)
            texture = cropped(atlas, spec).crop((0, 0, DIM, 83))
            sheet.paste(texture, (x, 93 + 87 * row))
            sheet.paste(texture, (x + DIM, 93 + 87 * row))
            draw.rectangle((x, 93 + 87 * row, x + 191, 176 + 87 * row), outline="#43303b")
            draw.text((x + 195, 106 + 87 * row), str(row + 1), fill="#cfad88", font=small)
    by_id = {spec["id"]:spec for spec in catalog["entries"]}
    draw.text((28, 364), "ПЕРЕХОДЫ МАТЕРИАЛОВ И ТЁМНЫЙ БЕРЕГ", fill="#edc994", font=font)
    for index, (first, second) in enumerate((
        ("forest-2", "steppe-1"), ("steppe-3", "mountain-3"),
        ("forest-1", "mountain-2"), ("mountain-2", "lava-2"),
    )):
        x = 28 + index * 257
        a = cropped(atlas, by_id[first]).resize((190, 62))
        b = cropped(atlas, by_id[second]).resize((190, 62))
        alpha = Image.new("L", a.size)
        for px in range(alpha.width):
            for py in range(alpha.height):
                wave = 94 + ((17 * py + 11 * (py // 7)) % 33 - 16)
                alpha.putpixel((px, py), round(255 * smooth((px - wave + 23) / 46)))
        mix = Image.composite(b, a, alpha)
        sheet.paste(mix, (x, 391), mix)
        draw.text((x, 465), f"{first.split('-')[0]} / {second.split('-')[0]}", fill="#b89082", font=small)
    draw.text((28, 508), "ПРИРОДНЫЕ ОБЪЕКТЫ · ЛАВОВЫЕ ФОРМЫ", fill="#edc994", font=font)
    for index, spec in enumerate(item for item in catalog["entries"] if item["role"] != "material"):
        x, y = 28 + (index % 6) * 170, 536 + (index // 6) * 165
        draw.rectangle((x, y, x + 153, y + 149), fill="#1e171f", outline="#48363e")
        sprite = ImageOps.contain(cropped(atlas, spec), (129, 117), Image.Resampling.NEAREST)
        sheet.paste(sprite, (x + (153 - sprite.width)//2, y + 122 - sprite.height), sprite)
        draw.text((x + 7, y + 132), spec["id"], fill="#debfa1", font=small)
    sheet.save(HERE.parent / "terrain-contact.png", optimize=True)


def edges(image):
    n = image.width - 1
    return [
        tuple(image.getpixel((0, y)) for y in range(n + 1)),
        tuple(image.getpixel((n, y)) for y in range(n + 1)),
        tuple(image.getpixel((x, 0)) for x in range(n + 1)),
        tuple(image.getpixel((x, n)) for x in range(n + 1)),
    ]


def verify():
    catalog = json.loads((ART / "catalog.json").read_text(encoding="utf-8"))
    location = ART / "terrain-atlas.webp"
    assert digest(location) == catalog["atlas"]["sha256"]
    atlas = Image.open(location).convert("RGBA")
    sprites = {spec["id"]:cropped(atlas, spec) for spec in catalog["entries"]}
    assert len(sprites) == 30
    for biome in MATERIALS:
        family = [edges(sprites[key]) for key in catalog["materials"][biome]]
        for strips in family:
            assert strips[0] == strips[1] and strips[2] == strips[3]
        assert family[0] == family[1] == family[2]
    for spec in catalog["entries"]:
        sprite = sprites[spec["id"]]
        assert sprite.getbbox() and sprite.width > 0 and sprite.height > 0
        assert 0 <= spec["anchor"][0] < sprite.width and 0 <= spec["anchor"][1] < sprite.height
        if spec["role"] != "material":
            assert sprite.getchannel("A").getextrema()[0] == 0
    assert {key:digest(SOURCES / key) for key in catalog["sourceChecksums"]} == catalog["sourceChecksums"]
    print("Terrain art: 30 packed entries, shared opposite/cross-variant edges, alpha, anchors and hashes checked.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--surfaces", type=Path)
    parser.add_argument("--objects", type=Path)
    parser.add_argument("--hydro", type=Path)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    if not args.verify:
        supplied = (args.surfaces, args.objects, args.hydro)
        if any(supplied):
            if not all(supplied):
                parser.error("--surfaces, --objects and --hydro must be supplied together")
            SOURCES.mkdir(parents=True, exist_ok=True)
            for key, path in zip(("surfaces", "objects", "hydro"), supplied, strict=True):
                copyfile(path, SOURCES / f"{key}.png")
        items = swatches(SOURCES / "surfaces.png")
        items.extend(cut_props(SOURCES / "objects.png", PROPS, 4, "prop"))
        items.extend(cut_props(SOURCES / "hydro.png", HYDRO, 3, "hydro"))
        make_contact(*write_catalog(items))
    verify()
