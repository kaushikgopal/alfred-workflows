# Emoji Search (Custom Unicode & Symbol Additions)

Search emojis, curated symbols, and Unicode characters (by name, tags, glyph, or code point) and insert or copy them in Alfred.

Uses a prebuilt tag index instead of calling AI on every query so search stays instant, and extends standard emoji search with curated symbols and 2,500+ Unicode characters.

## Usage

Search emojis, curated symbols, and Unicode characters by name, tag, glyph, or code point in Grid View or List View via the `emoji` keyword (or configure a Hotkey in Alfred).

![Emoji Search Grid View searching by tag](images/emoji-search.png)
*[Watch demo video](images/emoji-search.mp4)*

**Examples:**
- Search by name or tag (e.g., `sad`, `arrow`) to find a character.
- Search for `U+017E` to find a character by its Unicode code point.

**Actions:**
- `↩` Paste the selected character into the frontmost app.
- `⌘↩` Open the interactive tag editor for the selected character (type to add tags, `⌥↩` on a tag to remove it; saved to `$alfred_preferences/workflow-data/kau.sh.alfred.emojisearch/custom-tags.json` so edits sync with Alfred Preferences).

## Setup

Includes 86 curated symbols and 2,500+ Unicode characters. Open **Configure Workflow** in Alfred to customize the keyword (`emoji`) and switch between **Grid View** and **List View** (or bind a Hotkey in the workflow editor).

This workflow builds on the original Emoji Search workflow by iAli, adding curated symbols and Unicode block search.

## Install

Download `Emoji Search.alfredworkflow` from [Releases](https://github.com/kaushikgopal/alfred-workflows/releases/tag/emoji-search-v26.1) and double-click to import into Alfred.

## What is tracked here

- `workflow/info.plist`, `workflow/icon.png`
- `workflow/emoji.js`, `workflow/edit_tags.js`, `workflow/save_tags.js`, `workflow/lib/`
- `workflow/data/{symbols,emojis,unicode}.json` (86 curated symbols, 1,919 emojis, and generated Unicode entries)
- `workflow/generate-unicode.py`, `workflow/measure-svg-ink.swift`, `workflow/render-symbol-icons.swift`
- `workflow/icons/symbol-*.png` (the 86 curated symbol icons that the generator does not recreate)
- `AGENTS.md` (full maintenance and regeneration instructions)

## What is intentionally omitted

- Generated emoji and Unicode SVGs (`icons/*.svg`, 4,467 files) are omitted from git and generated automatically at release time.
- To regenerate all SVG icons locally before packing, run `python3 emoji-search/workflow/generate-unicode.py --render-icons` (or `python3 generate-unicode.py` inside `workflow/` to also rebuild Unicode rows; see `AGENTS.md`).
