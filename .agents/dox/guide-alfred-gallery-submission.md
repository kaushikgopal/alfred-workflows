# Alfred Gallery Submission Guide & Forum Drafts

This guide covers publishing releases from `kaushikgopal/alfred-workflows` and submitting the 6 selected workflows to the [Alfred Gallery](https://alfred.app).

---

## 1. Before Tagging a Release

1. **Capture 1–2 clean screenshots** per workflow (just the Alfred window with transparent shadow—no cluttered desktop wallpaper; `⌘⇧4` then `Space` and click the Alfred window).
2. Save them in `<slug>/images/` and reference them in `<slug>/README.md` under `## Usage` using `![Description](images/screenshot.png)`.
3. Commit and push your changes to `master`.

---

## 2. Publish GitHub Releases

Pushing a tag matching `<slug>-v<version>` triggers `.github/workflows/release.yml`, which lints `info.plist`, checks that the tag matches `info.plist`'s `version`, runs `npm run typecheck` and `npm test`, packs `<Name>.alfredworkflow`, and publishes a GitHub Release.

```fish
# Tag and push any (or all) of the 5 git-complete workflows:
git tag world-time-v1.0.0
git tag app-uninstaller-v1.0.0
git tag media-optimize-convert-v1.0.0
git tag pseudo-xml-surround-v1.0.0
git tag xdg-base-directories-v1.0.0

git push origin world-time-v1.0.0 app-uninstaller-v1.0.0 media-optimize-convert-v1.0.0 pseudo-xml-surround-v1.0.0 xdg-base-directories-v1.0.0
```

### Special Case: `emoji-search`

`emoji-search` uses generated `.svg` icons for both emojis (`Apple Color Emoji`) and Unicode symbols (`4,467` SVGs total, omitted from git and generated at release time by `generate-unicode.py --render-icons`).

Pushing `emoji-search-v26.1` triggers `.github/workflows/release.yml` automatically, or you can build locally:

```fish
python3 emoji-search/workflow/generate-unicode.py --render-icons
./scripts/pack.sh emoji-search "Emoji Search.alfredworkflow"
```

---

## 3. Post on the Alfred Forum

Post each workflow in **Share your Workflows** (and/or **Submitting Workflows for the Alfred Gallery**) on [alfredforum.com](https://www.alfredforum.com). Start with `world-time`, `app-uninstaller`, and `media-optimize-convert` as your flagship submissions.

### Draft 1: World Time

> **Title:** World Time — Instant offline world clock & timezone converter (zero dependencies)
>
> **Repo & Download:** https://github.com/kaushikgopal/alfred-workflows/tree/master/world-time  
> **Release:** https://github.com/kaushikgopal/alfred-workflows/releases/tag/world-time-v1.0.0
>
> ## Usage
>
> Check current times across 12,900+ cities, convert times between locations, or calculate timezone differences via the `now` keyword.
>
> - `now` — Local time + pinned locations
> - `now in chennai` / `now in sf` / `now in jfk` — Cities, countries, states, IATA airports, and timezone codes
> - `now 5pm ldn in sf` / `now 5pm tomorrow in tokyo` — Natural time & date conversions
> - `now +2h30m` / `now diff sf to chennai` — Relative offsets and timezone diffs
> - `↩` Copy summary · `⌘↩` Copy time only · `⌥↩` Copy ISO 8601 · `⌃↩` Copy Unix timestamp · `⌘L` Large Type
>
> Runs natively on macOS JXA with **zero external dependencies** (no Python, Node.js, or Homebrew required). Keyword, pinned locations, 12h/24h/seconds format, and live refresh are all configurable in Workflow Configuration.
>
> *(Attach `world-time/images/world-clock-now.png`, `world-clock-now-in-chennai.png`, `world-clock-now-in-berlin.png`)*

---

### Draft 2: App Uninstaller

> **Title:** App Uninstaller — Cleanly uninstall macOS apps & leftovers natively in Alfred 6
>
> **Repo & Download:** https://github.com/kaushikgopal/alfred-workflows/tree/master/app-uninstaller  
> **Release:** https://github.com/kaushikgopal/alfred-workflows/releases/tag/app-uninstaller-v1.0.0
>
> ## Usage
>
> Search installed macOS applications and inspect their leftover files (preferences, caches, containers, launch agents, extensions) via the `uninstall` keyword, or select any `.app` via the Universal Action.
>
> - Native Alfred 6 review UI (`.alfredui`) showing every discovered item with category, path, size, and match reason
> - Automatically detects running apps (**Quit app first**) and Homebrew Cask installs (**Unlink Homebrew Cask**)
> - Moves selected items safely to macOS **Trash** via Finder (reversible); blocks SIP-protected system apps and Alfred itself
> - Zero third-party uninstaller apps or unsigned binaries
>
> *(Attach `app-uninstaller/images/uninstall.png`)*

---

### Draft 3: Media Optimize & Convert

> **Title:** Media Optimize & Convert — Non-destructive image & video optimization & format conversion via Alfred 6 Universal Actions
>
> **Repo & Download:** https://github.com/kaushikgopal/alfred-workflows/tree/master/media-optimize-convert  
> **Release:** https://github.com/kaushikgopal/alfred-workflows/releases/tag/media-optimize-convert-v1.0.0
>
> ## Usage
>
> Optimize or convert selected image or video files via Alfred Universal Actions:
>
> - **Optimize:** Fast, non-destructive optimization saving collision-safe copies beside originals (skips already-optimal files).
> - **Convert:** Raycast-style searchable format list inside Alfred (`↩︎` convert immediately, `⌘↩` lossless, `⌥↩` Alfred 6 UI with quality, metadata toggle, and `⌘P` size preview, `?` for shortcuts).
> - Uses built-in macOS `sips` for JPEG/PNG/HEIC/AVIF/TIFF/GIF; optional Homebrew `webp`, `ffmpeg` (WebM/MP4/MOV/GIF/animated WebP), `imagemagick`, and `oxipng` (clearly reported if missing, never auto-installed).
>
> *(Attach `media-optimize-convert/images/media-convert.png`)*

---

### Draft 4: Pseudo XML Surround Snippet

> **Title:** Pseudo XML Surround Snippet — Prompt for XML-like tags and paste a block while preserving clipboard
>
> **Repo & Download:** https://github.com/kaushikgopal/alfred-workflows/tree/master/pseudo-xml-surround  
> **Release:** https://github.com/kaushikgopal/alfred-workflows/releases/tag/pseudo-xml-surround-v1.0.0
>
> ## Usage
>
> Insert a matching `<tag>…</tag>` block (or separate opening and closing tags) with your cursor placed inside via the `xml;;` keyword, or expand inline via the `xml;;` and `xmlb;;` Snippet Triggers.
>
> - Saves and restores your previous clipboard automatically via native JXA (zero dependencies).
> - Keyword is configurable in Workflow Configuration.
>
> *(Attach `pseudo-xml-surround/images/pseudo-xml-demo.png`)*

---

### Draft 5: XDG Base Directories

> **Title:** XDG Base Directories — Quickly look up and paste `$XDG_*` environment variable names
>
> **Repo & Download:** https://github.com/kaushikgopal/alfred-workflows/tree/master/xdg-base-directories  
> **Release:** https://github.com/kaushikgopal/alfred-workflows/releases/tag/xdg-base-directories-v1.1.0
>
> ## Usage
>
> Browse and paste standard XDG Base Directory variable names (`$XDG_CONFIG_HOME`, `$XDG_DATA_HOME`, `$XDG_CACHE_HOME`, `$XDG_STATE_HOME`, `$XDG_BIN_HOME`, `$XDG_RUNTIME_DIR`) with their conventional paths via the `xdg` keyword or `xdg;;` Snippet Trigger. Press `⌘↩` on any item to open its directory in Finder (creating it if missing).
>
> - Zero external dependencies; keyword is configurable in Workflow Configuration.
>
> *(Attach `xdg-base-directories/images/xdg-demo.png`)*

---

### Draft 6: Emoji Search (Custom Unicode & Symbol Additions)

> **Title:** Emoji Search — Search emojis, curated symbols, and Unicode characters by name, glyph, or code point
>
> **Repo & Download:** https://github.com/kaushikgopal/alfred-workflows/tree/master/emoji-search  
> **Release:** https://github.com/kaushikgopal/alfred-workflows/releases/tag/emoji-search-v26.1
>
> ## Usage
>
> Search emojis, 86 curated symbols, and 2,500+ Unicode characters (by name, glyph, or code point like `U+017E`) in Grid View or List View via the `emoji` keyword.
>
> - Keyword and Grid/List view style are configurable in Workflow Configuration.
> - *Note:* Builds on the original Emoji Search workflow by iAli (`Kaushik Gopal | iAli`) with curated symbols and Unicode block search.
>
> *(Attach `emoji-search/images/emoji-search.png`)*
