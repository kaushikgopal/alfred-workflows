# Emoji Search (Custom Unicode & Symbol Additions)

Search emojis, curated symbols, and Unicode characters (by name, tags, glyph, or code point) and insert or copy them in Alfred.

Uses a prebuilt tag index instead of calling AI on every query so search stays instant, and extends standard emoji search with curated symbols and 2,500+ Unicode characters.

## Usage

Search emojis, curated symbols, and Unicode characters in List View or Grid View via the `emoji` keyword (or configure a Hotkey in Alfred).

![Emoji Search Grid View searching by tag](images/emoji-search.png)
*[Watch demo video](images/emoji-search.mp4)*

- `↩` Paste the selected character into the frontmost app.
- Open **Configure Workflow** in Alfred to customize the keyword (`emoji`) and switch between **Grid View** and **List View**.

## What is tracked here

- `workflow/info.plist`, `workflow/icon.png`
- `workflow/emoji.js` (includes the 86 curated symbol entries, original emoji entries, and generated Unicode suffix)
- `workflow/generate-unicode.py`, `workflow/measure-svg-ink.swift`, `workflow/render-symbol-icons.swift`
- `workflow/icons/symbol-*.png` (the 86 curated symbol icons that the generator does not recreate)
- `AGENTS.md` (full maintenance and regeneration instructions)

## What is intentionally omitted

- Generated emoji and Unicode SVGs (`icons/*.svg`, 4,467 files) are omitted from git and generated automatically at release time.
- To regenerate all SVG icons locally before packing, run `python3 emoji-search/workflow/generate-unicode.py --render-icons` (or `python3 generate-unicode.py` inside `workflow/` to also rebuild Unicode rows; see `AGENTS.md`).
