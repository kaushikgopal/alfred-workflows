# Define Word (with Phonetic "Sounds Like" Search)

A fork of [Patrick Sy's Define Word](https://github.com/zeitlings/alfred-workflows#15-define-word---a-better-dictionary) (MIT) that keeps the exact `def` experience—macOS local dictionaries, QuickLook previews with Dark Mode, `sd` dictionary picker, `synd` thesaurus—while adding **phonetic "sounds like" search** with both online API and offline fallback.

## What's Added

- **Same `def` keyword:** Type `def jirraf`, `def flem`, `def newmonia`, or `def faze`.
  - When macOS Dictionary has exact matches (e.g. `def faze`), local definitions appear first and sound-alike words (`phase`, `fez`) appear right below.
  - When macOS Dictionary has no match (e.g. `def jirraf`, `def flem`), phonetic matches move to the top and are hydrated with local macOS Dictionary definitions + QuickLook HTML previews (`⌘Y` / `⇧`).
- **Online + Offline:**
  - **Online:** Queries the free, keyless [Datamuse API](https://www.datamuse.com/api/) (`sl=<query>&md=d`) in parallel with `./DefineWord` (450 ms timeout, 24h local cache).
  - **Offline fallback:** Automatically falls back to a zero-dependency **Double Metaphone** index built once from macOS's `/usr/share/dict/words` and cached in `alfred_workflow_cache`, then hydrates top candidates via `./DefineWord` so offline phonetic matches still show real Oxford definitions and QuickLook previews.
- **Same shortcuts:**
  - `↩` Open in macOS Dictionary.app
  - `⌘↩` Paste word into frontmost app
  - `⌘Y` / `⇧` QuickLook preview
  - `⌘C` Copy plain-text definition
  - `⌘L` Large Type
  - `⌃` Show source dictionary / phonetic source

## Requirements

- macOS with Alfred 5+ and Node.js 22+ (`brew install node`; falls back cleanly to plain `./DefineWord` if `node` is missing).

## Install

Download [`define-word.alfredworkflow`](https://github.com/kaushikgopal/alfred-workflows/releases/latest/download/define-word.alfredworkflow) and double-click to import it into Alfred.

Or package locally from this repo:

```fish
./scripts/pack.sh define-word
```

## Attribution

Forked from [Define Word](https://github.com/zeitlings/alfred-workflows#15-define-word---a-better-dictionary) by Patrick Sy (`zeitlings`), licensed under the MIT License.
