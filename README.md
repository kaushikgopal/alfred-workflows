# Alfred Workflows

This repository contains [Alfred](https://www.alfredapp.com/) workflows by [Kaushik Gopal](https://kau.sh) (plus customized extensions). For write-ups and tips, see [kau.sh/tags/alfred](https://kau.sh/tags/alfred).

## Workflows

### [World Time](world-time/)

Check current times across 12,900+ cities, convert times between locations, or calculate timezone differences via the `now` keyword.

![World Time pinned locations with day and night indicators](world-time/images/world-clock-now.png)

**Examples:**
- `now` — Show local time and pinned locations.
- `now in chennai` / `now in sf` / `now in jfk` — Search for a city, nickname, airport code, or timezone code.
- `now 5pm ldn in sf` — Convert 5:00 PM London to San Francisco time.
- `now +2h30m` — Add 2 hours and 30 minutes to your local timezone.
- `now in Berlin +12 hours +4 days` — Run natural date math across timezones.
- `now diff sf to chennai` — Calculate a relative time or timezone difference.

![Date math with World Time for Berlin](world-time/images/world-clock-now-in-berlin.png)

![Converting 5pm London to San Francisco](world-time/images/world-clock-convert-ldn-sf.jpg)

![Time difference between Chennai and San Francisco](world-time/images/world-clock-diff-chennai-sf.jpg)

**Actions:**
- `↩` Copy the formatted summary.
- `⌘↩` Copy the time only.
- `⌥↩` Copy the ISO 8601 timestamp.
- `⌃↩` Copy the Unix timestamp.
- `⌘L` Display the result in Alfred Large Type.

World Time runs offline on macOS JavaScript (JXA) with no external dependencies. Set the keyword, pinned locations, time format, and live refresh in the workflow's Configuration.

- [Download the workflow](https://github.com/kaushikgopal/alfred-workflows/releases/tag/world-time-v1.0.0)
- [Source and full usage guide](world-time/README.md)

### [Emoji Search](emoji-search/)

Search emojis, curated symbols, and Unicode characters by name, tag, glyph, or code point via the `emoji` keyword. Results appear in Grid View or List View.

![Emoji Search Grid View searching by tag](emoji-search/images/emoji-search.png)

**Examples:**
- Search by name or tag (e.g., `sad`, `arrow`) to find a character.
- Search for `U+017E` to find a character by its Unicode code point.

**Actions:**
- `↩` Paste the selected character into the frontmost app.

Includes 86 curated symbols and 2,500+ Unicode characters. Configure the keyword, view style (Grid View or List View), or a Hotkey in Alfred. Builds on the original Emoji Search workflow by iAli, with curated symbols and Unicode block search.

- [Download the workflow](https://github.com/kaushikgopal/alfred-workflows/releases/tag/emoji-search-v26.1)
- [Source and full usage guide](emoji-search/README.md)

### Other Workflows

- **[App Uninstaller](app-uninstaller/README.md)** — Cleanly uninstall macOS apps and leftover files via an Alfred 6 native UI ([Download](https://github.com/kaushikgopal/alfred-workflows/releases/tag/app-uninstaller-v1.0.0)).
- **[Media Optimize & Convert](media-optimize-convert/README.md)** — Non-destructive image and video optimization and conversion via Alfred 6 Universal Actions ([Download](https://github.com/kaushikgopal/alfred-workflows/releases/tag/media-optimize-convert-v1.0.0)).
- **[Pseudo XML Surround Snippet](pseudo-xml-surround/README.md)** — Prompt for XML-like tags and paste a block while preserving your clipboard ([Download](https://github.com/kaushikgopal/alfred-workflows/releases/tag/pseudo-xml-surround-v1.0.0)).
- **[XDG Base Directories](xdg-base-directories/README.md)** — Quickly look up and paste `$XDG_*` environment variable names ([Download](https://github.com/kaushikgopal/alfred-workflows/releases/tag/xdg-base-directories-v1.0.0)).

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
