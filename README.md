# Alfred Workflows

This repository contains [Alfred](https://www.alfredapp.com/) workflows by [Kaushik Gopal](https://kau.sh) (plus customized extensions). For write-ups and tips, see [kau.sh/tags/alfred](https://kau.sh/tags/alfred).

| Workflow | Trigger | Highlights | Download |
| --- | --- | --- | --- |
| [World Time](#world-time) | `now` | Offline 12,900+ cities, date math, Unix/ISO decoding, zero dependencies | [v1.0.0](https://github.com/kaushikgopal/alfred-workflows/releases/tag/world-time-v1.0.0) |
| [App Uninstaller](#app-uninstaller) | `uninstall` / Universal Action | Alfred 6 UI, 36-location leftover scan, entitlements & Homebrew Cask aware | [v1.0.0](https://github.com/kaushikgopal/alfred-workflows/releases/tag/app-uninstaller-v1.0.0) |
| [Media Optimize & Convert](#media-optimize--convert) | Universal Actions | Selection-aware image & video converter, `⌘P` dry-run size preview, Alfred 6 UI | [v1.0.0](https://github.com/kaushikgopal/alfred-workflows/releases/tag/media-optimize-convert-v1.0.0) |
| [Emoji Search](#emoji-search) | `emoji` / Hotkey | Offline tag + Unicode code-point search across 4,553 items, all-SVG build | [v26.1](https://github.com/kaushikgopal/alfred-workflows/releases/tag/emoji-search-v26.1) |
| [Pseudo XML Surround Snippet](#pseudo-xml-surround-snippet) | `xml;;` / `xmlb;;` | Prompts for tag blocks with cursor inside and lossless rich-clipboard restore | [v1.0.0](https://github.com/kaushikgopal/alfred-workflows/releases/tag/pseudo-xml-surround-v1.0.0) |
| [XDG Base Directories](#xdg-base-directories) | `xdg` / `xdg;;` | `$XDG_*` paste picker, `⌘↩` open/create in Finder, path cheat-sheet | [v1.1.0](https://github.com/kaushikgopal/alfred-workflows/releases/tag/xdg-base-directories-v1.1.0) |

---

## Workflows

### [World Time](world-time/)

Instant offline world clock and timezone converter across 12,900+ cities via the `now` keyword—runs natively on macOS JavaScript (JXA) with zero external dependencies.

![World Time pinned locations with day and night indicators](world-time/images/world-clock-now.png)

**Examples:**
- `now` — Local time and pinned locations with day/noon/night indicators and live ticking clocks (auto-refreshes every 10s, or every 1s with seconds enabled).
- `now in chennai` / `now in sf` / `now in jfk` — Search by city, nickname, airport IATA code, timezone code, country-qualified disambiguation (`hyderabad india` vs. `hyderabad pakistan`), or multi-zone countries.
- `now 5pm ldn in sf` / `now 5pm Dec 25 in tokyo` — Convert times between locations on today, relative days (`tomorrow`), or specific calendar dates.
- `now +2h30m` / `now in Berlin +12 hours +4 days` — Chained `+`/`-` date math across weeks, days, hours, minutes, and seconds.
- `now diff chennai to sf` — Calculate timezone differences between any two places (or against local time).
- `now 1700000000 in tokyo` / `now 2026-03-15T14:30:00Z in chennai` — Decode 10-digit (seconds) or 13-digit (milliseconds) Unix epochs and ISO 8601 timestamps directly.

![Date math with World Time for Berlin](world-time/images/world-clock-now-in-berlin.png)

![Converting 5pm London to San Francisco](world-time/images/world-clock-convert-ldn-sf.jpg)

![Time difference between Chennai and San Francisco](world-time/images/world-clock-diff-chennai-sf.jpg)

**Actions:** `↩` Copy formatted summary · `⌘↩` Copy time only · `⌥↩` Copy ISO 8601 · `⌃↩` Copy Unix timestamp · `⌘L` Large Type.

[Download the workflow](https://github.com/kaushikgopal/alfred-workflows/releases/tag/world-time-v1.0.0) · [Source and full usage guide](world-time/README.md)

---

### [App Uninstaller](app-uninstaller/)

Cleanly uninstall macOS applications and their leftover files directly from Alfred 6 via the `uninstall` keyword or Universal Action—no third-party uninstaller app or unsigned binary required.

![App Uninstaller Alfred 6 UI previewing CleanShot X leftovers](app-uninstaller/images/uninstall.png)

**Highlights:**
- **Reads embedded extensions & entitlements:** Inspects `Contents/PlugIns`, `LoginItems`, `XPCServices`, `Helpers`, and `com.apple.security.application-groups` entitlements to catch sandboxed extension containers that name-only uninstallers miss.
- **36-location scan:** Checks 23 `~/Library` locations (`Containers`, `Group Containers`, `HTTPStorages`, `WebKit`, `Saved Application State`, `SyncedPreferences`, `LaunchAgents`, `QuickLook`, `Spotlight`, etc.) and 13 `/Library` locations (`LaunchDaemons`, `PrivilegedHelperTools`, `Receipts`, `Extensions`, etc.).
- **Safe & reversible:** Strict bundle-ID and exact-name matching avoids touching sibling apps from the same vendor, blocks SIP `/System` apps and Alfred itself, auto-quits running apps, unlinks Homebrew Casks, and moves all selected items to macOS **Trash** via Finder (never `rm -rf`).

**Actions:** `↩` / `⌘↩` Move selected items to Trash · `⌘R` Rescan.

[Download the workflow](https://github.com/kaushikgopal/alfred-workflows/releases/tag/app-uninstaller-v1.0.0) · [Source and full usage guide](app-uninstaller/README.md)

---

### [Media Optimize & Convert](media-optimize-convert/)

Non-destructive image and video optimization and format conversion from Finder via Alfred 6 Universal Actions (**Optimize** and **Convert**).

![Convert and Optimize Media UI in Alfred 6](media-optimize-convert/images/media-convert.png)

**Highlights:**
- **Selection-aware format picker:** Filters valid target formats automatically based on your Finder selection—images (`WebP`, `JPEG`, `PNG`, `AVIF`, `HEIC`, `GIF`, `TIFF`), videos (`VP9 + Opus WebM`, `15fps palette GIF`, `H.264 + AAC MP4/MOV`, `15fps animated WebP`), or mixed batches (`WebP`, `GIF`, `Optimize`).
- **Dry-run size preview (`⌘P`):** Encodes to a temporary folder inside the Alfred 6 UI so you can compare exact byte savings before writing any files.
- **Non-destructive & color-accurate:** Writes collision-safe copies (`name-optimized.ext`, `-2`, `-3`) beside originals, skips files that wouldn't shrink, preserves ICC color profiles (such as Display P3) even when stripping EXIF, preserves animation for GIF → WebP, and flattens transparent PNGs cleanly onto white for JPEG.
- **Smart tool detection:** Uses built-in macOS `sips` plus optional Homebrew `webp`, `ffmpeg`, `imagemagick`, and `oxipng`, reporting the exact `brew install` command if a needed tool is missing.

**Actions:** `↩` Convert immediately · `⌘↩` Convert lossless (when supported) · `⌥↩` Open Alfred 6 UI for custom quality, metadata, and `⌘P` size preview.

[Download the workflow](https://github.com/kaushikgopal/alfred-workflows/releases/tag/media-optimize-convert-v1.0.0) · [Source and full usage guide](media-optimize-convert/README.md)

---

### [Emoji Search](emoji-search/)

Search emojis, curated symbols, and Unicode characters by name, tag, glyph, or code point via the `emoji` keyword (or a custom Hotkey) in Grid View or List View.

![Emoji Search Grid View searching by tag](emoji-search/images/emoji-search.png)

**Highlights:**
- **Zero-latency offline index:** Prebuilt tag, name, and code-point index across **4,553 items** (86 curated symbols, 1,919 emojis, and 2,548 Unicode characters spanning 20 Unicode 17.0 blocks)—no AI calls on query.
- **Lightweight all-SVG icon build (~2.2 MB):** Generates 1,919 full-color `Apple Color Emoji` SVGs and 2,548 Unicode SVGs with AppKit ink-bounds centering so glyphs never clip in Grid View.
- **Examples:** Search by tag (`sad`, `arrow`) or by Unicode code point (`U+017E`). Builds on the original Emoji Search workflow by iAli.

**Actions:** `↩` Paste the selected character into the frontmost app.

[Download the workflow](https://github.com/kaushikgopal/alfred-workflows/releases/tag/emoji-search-v26.1) · [Source and full usage guide](emoji-search/README.md)

---

### [Pseudo XML Surround Snippet](pseudo-xml-surround/)

Prompt for XML-like tag names and paste an opening/closing tag block into the frontmost app with your cursor placed inside, via `xml;;` / `xmlb;;` keywords or inline Snippet Triggers.

![Pseudo XML Surround Snippet prompting for a tag in Alfred](pseudo-xml-surround/images/pseudo-xml-demo.png)

**Highlights:**
- **Lossless rich-clipboard preservation:** Snapshots *every* `NSPasteboardItem` representation (images, rich text, files—not just plain text) into a private named pasteboard and verifies `changeCount` + Alfred's transient marker before restoring, so your clipboard is never clobbered.
- **Two modes:** Single matching tag (`xml;;` → `<tag>\n|\n</tag>`) and asymmetric opening/closing tags (`xmlb;;` → `<tag attr="1">\n|\n</tag>`) with zero external dependencies.

[Download the workflow](https://github.com/kaushikgopal/alfred-workflows/releases/tag/pseudo-xml-surround-v1.0.0) · [Source and full usage guide](pseudo-xml-surround/README.md)

---

### [XDG Base Directories](xdg-base-directories/)

Look up and paste literal `$XDG_*` environment variable names via the `xdg` keyword or inline `xdg;;` Snippet Trigger with zero external dependencies.

![XDG Base Directories list in Alfred](xdg-base-directories/images/xdg-demo.png)

**Highlights:**
- **Built-in XDG spec cheat-sheet:** Every item (`$XDG_BIN_HOME`, `$XDG_CACHE_HOME`, `$XDG_CONFIG_HOME`, `$XDG_DATA_HOME`, `$XDG_RUNTIME_DIR`, `$XDG_STATE_HOME`) displays its conventional default path and purpose right in the subtitle.
- **Open or create in Finder (`⌘↩`):** Jumps straight to the directory in Finder (creating it with `mkdir -p` if missing, honoring custom `XDG_*` env overrides, and notifying cleanly if `$XDG_RUNTIME_DIR` is unset).

**Actions:** `↩` Paste variable name · `⌘↩` Open directory in Finder (create if missing).

[Download the workflow](https://github.com/kaushikgopal/alfred-workflows/releases/tag/xdg-base-directories-v1.1.0) · [Source and full usage guide](xdg-base-directories/README.md)

---

## Installation

Download any `.alfredworkflow` file from [Releases](https://github.com/kaushikgopal/alfred-workflows/releases) and double-click to import into Alfred.

## Legacy Extensions

### Share with Dropbox and goo.gl URL shorterner

+ This places your file in your Dropbox Public folder and shortens the final url with goo.gl.
+ Make sure you key in your correct Dropbox ID
+ I've chosen goo.gl because adding a ".info" at the end of the URL gives you nice tracking stats
+ There's a nice fallback that just spits out your default url if goo.gl fails for some strange reason.

### Magic Mouse Fix Acceleration

* Quick script that kill mouse acceleration and sets sensitivity to acceptable limits
* makes your Magic Mouse behave more like Windows
* see [my blog post](http://journal.kaush.co/475/run-kill-mouse-acceleration-on-login-with-keyboard-maestro) for more details.

### Get Front most Chrome tab's urls in markdown format

Sublime Text is my primary editor of choice for markdown. [Brett Terpstra has these amazing set of useful services](http://brettterpstra.com/projects/markdown-service-tools/)  that allow one to quickly insert the urls from your frontmost tab to an application. Sublime Text for some reason simply doesn't understand this service when installed correctly. It was taking too much time, so i figured i'd port that to an Alfred extension that sort of circumvents platform problems.

It's a simple ruby script that echoes the urls in markdown format to the frontmost application.

All credit for this goes to the amazing [Brett Terpstra](http://brettterpstra.com/projects/markdown-service-tools/).
