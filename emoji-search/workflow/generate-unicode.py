#!/usr/bin/env python3
"""Generate static Alfred results; never called by Alfred."""

import argparse
import json
from math import ceil
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unicodedata
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape


# Inclusive Unicode 17.0 Blocks.txt ranges.
BLOCKS = (
    (0x0000, 0x007F, "Basic Latin"),
    (0x0080, 0x00FF, "Latin-1 Supplement"),
    (0x0100, 0x017F, "Latin Extended-A"),
    (0x0180, 0x024F, "Latin Extended-B"),
    (0x0370, 0x03FF, "Greek and Coptic"),
    (0x1E00, 0x1EFF, "Latin Extended Additional"),
    (0x2000, 0x206F, "General Punctuation"),
    (0x2070, 0x209F, "Superscripts and Subscripts"),
    (0x20A0, 0x20CF, "Currency Symbols"),
    (0x2100, 0x214F, "Letterlike Symbols"),
    (0x2150, 0x218F, "Number Forms"),
    (0x2190, 0x21FF, "Arrows"),
    (0x2200, 0x22FF, "Mathematical Operators"),
    (0x2300, 0x23FF, "Miscellaneous Technical"),
    (0x2460, 0x24FF, "Enclosed Alphanumerics"),
    (0x2500, 0x257F, "Box Drawing"),
    (0x2580, 0x259F, "Block Elements"),
    (0x25A0, 0x25FF, "Geometric Shapes"),
    (0x2600, 0x26FF, "Miscellaneous Symbols"),
    (0x2700, 0x27BF, "Dingbats"),
)
SVG_NS = "http://www.w3.org/2000/svg"
ICON_SIZE = 128
MAX_INK = 112


def format_json_array(items):
    lines = ["["]
    for index, item in enumerate(items):
        suffix = "," if index < len(items) - 1 else ""
        lines.append("  " + json.dumps(item, ensure_ascii=False, separators=(",", ":")) + suffix)
    lines.append("]\n")
    return "\n".join(lines)


def load_catalog_parts(directory):
    data_dir = directory / "data"
    symbols = json.loads((data_dir / "symbols.json").read_text(encoding="utf-8"))
    emojis = json.loads((data_dir / "emojis.json").read_text(encoding="utf-8"))
    unicode_path = data_dir / "unicode.json"
    unicode_items = json.loads(unicode_path.read_text(encoding="utf-8")) if unicode_path.is_file() else []
    return symbols, emojis, unicode_items


def generate_items(seen):
    for first, last, block in BLOCKS:
        items = []
        for point in range(first, last + 1):
            char = chr(point)
            if (char in seen or not char.isprintable() or char.isspace()
                    or unicodedata.category(char).startswith("M")):
                continue
            name = unicodedata.name(char, None)
            if name is None:
                continue
            seen.add(char)
            code = f"{point:04X}"
            uid = f"unicode-{code}"
            items.append({
                "uid": uid,
                "title": f"{name.title()} {char}",
                "subtitle": f"U+{code} · {block}",
                "match": f"{name} U+{code} {code} {char}",
                "arg": char,
                "icon": {"path": f"icons/{uid}.svg"},
            })
        yield first, last, block, items


def svg_icon(char, size, view_size, x, y, *, emoji=False):
    if emoji:
        attrs = 'font-family="Apple Color Emoji, -apple-system, sans-serif" font-size="96"'
    else:
        attrs = 'font-family="-apple-system, sans-serif" font-size="96" font-weight="500" fill="#8c8c8c"'
    return (f'<svg xmlns="{SVG_NS}" width="{size}" height="{size}" viewBox="0 0 {view_size} {view_size}">'
            f'<text x="{x:g}" y="{y:g}" text-anchor="middle" {attrs}>{escape(char)}</text></svg>\n')


def is_emoji_svg_item(item):
    return (item["icon"]["path"].endswith(".svg")
            and not item["uid"].startswith("unicode-")
            and not item["uid"].startswith("symbol-"))


def measure_icons(directory, items, svgs):
    cmd = ["swift", "-O"]
    cache = os.environ.get("SWIFT_MODULE_CACHE")
    if cache:
        cmd.extend(["-module-cache-path", cache])
    cmd.append(str(directory / "measure-svg-ink.swift"))
    result = subprocess.run(cmd,
                            input="".join(svgs), capture_output=True, text=True, check=True,
                            encoding="utf-8")
    for item, line in zip(items, result.stdout.splitlines(), strict=True):
        try:
            left, top, right, bottom = map(int, line.split())
        except ValueError:
            raise ValueError(f"{item['uid']}: {line}") from None
        yield left, top, right, bottom


def render_icons(directory, items):
    # The macOS SVG decoder ignores dominant-baseline. Position the visible
    # ink instead, measuring font fallback on a canvas large enough not to clip.
    probe_size = 256
    center = probe_size // 2
    probes = [
        svg_icon(item["arg"], probe_size, probe_size, center, center, emoji=is_emoji_svg_item(item))
        for item in items
    ]
    svgs = []
    for item, (left, top, right, bottom) in zip(items, measure_icons(directory, items, probes)):
        view_size = max(ICON_SIZE, ceil(max(right - left, bottom - top) * ICON_SIZE / MAX_INK))
        x = center + (view_size - left - right) / 2
        y = center + (view_size - top - bottom) / 2
        svgs.append(svg_icon(item["arg"], ICON_SIZE, view_size, x, y, emoji=is_emoji_svg_item(item)))

    for item, (left, top, right, bottom) in zip(items, measure_icons(directory, items, svgs)):
        if (min(left, top, ICON_SIZE - right, ICON_SIZE - bottom) < 4
                or abs(left + right - ICON_SIZE) > 4 or abs(top + bottom - ICON_SIZE) > 4):
            raise ValueError(f"{item['uid']}: SVG ink is off-center or cropped: {left, top, right, bottom}")
    return svgs


def check_icon(path, char):
    root = ET.parse(path).getroot()
    if (root.tag != f"{{{SVG_NS}}}svg" or len(root) != 1
            or root[0].tag != f"{{{SVG_NS}}}text" or len(root[0]) or root[0].text != char):
        raise ValueError("expected an SVG text icon for the result character")


def icon_path(directory, item):
    workflow_root = directory.resolve()
    icons_directory = (workflow_root / "icons").resolve()
    path = (workflow_root / item["icon"]["path"]).resolve()
    try:
        icons_directory.relative_to(workflow_root)
        path.relative_to(icons_directory)
    except ValueError:
        raise ValueError(f"{item['uid']}: icon path must stay under icons/") from None
    return path


def write_svgs(directory, items, svgs, paths):
    with TemporaryDirectory(dir=directory) as staging:
        for item, svg, path in zip(items, svgs, paths):
            if not path.is_file() or path.read_text(encoding="utf-8") != svg:
                candidate = Path(staging) / path.name
                candidate.write_text(svg, encoding="utf-8")
                candidate.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify rows and icon files without writing")
    parser.add_argument("--render-icons", action="store_true",
                        help="render all SVG icons referenced in data/*.json without regenerating Unicode rows")
    args = parser.parse_args()

    directory = Path(__file__).resolve().parent
    symbols, emojis, unicode_items = load_catalog_parts(directory)
    base = symbols + emojis
    items = base + unicode_items

    if args.render_icons:
        svg_items = [item for item in items if item["icon"]["path"].endswith(".svg")]
        try:
            paths = [icon_path(directory, item) for item in svg_items]
            svgs = render_icons(directory, svg_items) if svg_items else []
        except subprocess.CalledProcessError as error:
            parser.error(f"could not measure SVG ink: {error.stderr.strip()}")
        except ValueError as error:
            parser.error(str(error))
        write_svgs(directory, svg_items, svgs, paths)
        print(f"Rendered {len(svg_items)} SVG icons")
        return

    if unicodedata.unidata_version != "17.0.0":
        parser.error(f"expected Unicode 17.0.0, got {unicodedata.unidata_version}")

    if len({item["uid"] for item in items}) != len(items):
        parser.error("duplicate uid in catalog")
    for part in (base, unicode_items):
        if len({item["arg"] for item in part}) != len(part):
            parser.error("duplicate arg in catalog")

    generated = []
    for first, last, block, additions in generate_items({item["arg"] for item in base}):
        print(f"{first:04X}–{last:04X}  {block}: {len(additions)}")
        generated.extend(additions)
    if len({item["uid"] for item in base + generated}) != len(base) + len(generated):
        parser.error("duplicate uid in catalog")
    print(f"{len(base)} existing + {len(generated)} generated = {len(base) + len(generated)}")

    svg_items = [item for item in base + generated if item["icon"]["path"].endswith(".svg")]

    if args.check:
        if unicode_items != generated:
            parser.error("generated results do not match data/unicode.json; rerun without --check")
        for item in svg_items:
            path = item["icon"]["path"]
            try:
                check_icon(directory / path, item["arg"])
            except (OSError, ET.ParseError, ValueError) as error:
                parser.error(f"{path}: {error}")
        return

    unicode_path = directory / "data" / "unicode.json"
    source = unicode_path.read_text(encoding="utf-8") if unicode_path.is_file() else ""
    updated = format_json_array(generated)
    try:
        paths = [icon_path(directory, item) for item in svg_items]
        svgs = render_icons(directory, svg_items) if svg_items else []
    except subprocess.CalledProcessError as error:
        parser.error(f"could not measure SVG ink: {error.stderr.strip()}")
    except ValueError as error:
        parser.error(str(error))

    # Verify every rendering before installing new icons or changing the rows.
    write_svgs(directory, svg_items, svgs, paths)
    with TemporaryDirectory(dir=unicode_path.parent) as staging:
        if updated != source:
            candidate = Path(staging) / unicode_path.name
            candidate.write_text(updated, encoding="utf-8")
            candidate.replace(unicode_path)


if __name__ == "__main__":
    main()
