# World Time

Instant offline world clock and timezone converter for Alfred with zero external dependencies.

Unlike static world-clock workflows where you have to pre-configure every city up front, World Time lets you query any city, country, airport, or timezone on the fly, run natural date math, and glance at day/noon/night indicators for your pinned locations.

## Usage

Check current times across 12,900+ cities, convert times between locations, or calculate timezone differences via the `now` keyword.

![World Time pinned locations with day and night indicators](images/world-clock-now.png)
*[Watch demo video](images/world-clock-now.mp4)*

Type a city directly (e.g., `now in chennai`) to check the time and time-of-day indicator before calling someone across timezones:

![Checking current time in Chennai via now in chenn](images/world-clock-now-in-chennai.png)
*[Watch demo video](images/world-clock-now-in-chennai.mp4)*

Run natural date math (e.g., `now in Berlin +12 hours +4 days`) when scheduling across timezones:

![Date math with World Time for Berlin](images/world-clock-now-in-berlin.png)
*[Watch demo video](images/world-clock-now-in-berlin.mp4)*

Convert a specific time between two cities (e.g., `now 5pm ldn in sf`):

![Converting 5pm London to San Francisco](images/world-clock-convert-ldn-sf.jpg)

Or check the exact time difference between any two locations (e.g., `now diff chennai to sf`):

![Time difference between Chennai and San Francisco](images/world-clock-diff-chennai-sf.jpg)

| Query | Result |
| --- | --- |
| `now` | Local time + your pinned locations |
| `now in chennai` / `now chennai` | Current time in Chennai (12,900+ cities offline) |
| `now in india` / `now in beijing` | Countries, states, regions, and non-IANA cities |
| `now in sf` / `now in jfk` / `now in ist` | Nicknames, airport IATA codes, and timezone codes |
| `now 5pm ldn in sf` | Convert 5:00 PM London to San Francisco |
| `now 14:30 tokyo to chennai` | 24-hour conversion between any two places |
| `now 5pm in chennai` | Convert 5:00 PM local time to Chennai |
| `now 5pm chennai` | Convert 5:00 PM Chennai time to your local time |
| `now 5pm tomorrow in tokyo` | Convert on a relative or specific date (`2026-07-01`, `Dec 25`, `12/25`, `next friday`) |
| `now +2h30m` / `now in 4 hours in chennai` / `now +1mo` | Relative time offsets (`s`, `m`, `h`, `d`, `w`, `mo`, `y`) |
| `now 2 days from now` / `now 2 weeks from now in tokyo` | Natural "from now" phrasing (same as `in 2 days`) |
| `now tokyo + 4 hours` | Add or subtract time on a city's clock |
| `now jan 1 +20 days` / `now 20 days after jan 1` / `now 5pm tokyo + 2 days` | Date math from any date or time, not only from now |
| `now jan 1 +20 days in tokyo` | Date math shown in another time zone |
| `now until Dec 25` / `now days until 2027-01-01` / `now until friday` / `now until jan 1 +20d` | Calendar countdown with weeks and weekdays |
| `now days since Jan 1` / `now days between Jan 1 and Jul 4` / `now days between today and +90d` | Elapsed days or span between two calendar dates |
| `now days left in month` / `now hours left in today` | Remaining days in week/month/year or live hours left today |
| `now days left this month` / `now days until end of the month` / `now end of year` | Same period-end countdowns in everyday phrasing |
| `now 12/22/2026` / `now Dec 22 2026` / `now 22 Dec 2026` / `now friday` / `now last friday` | One date in many copyable formats: long, ISO 8601, US, day-first, `YYYYMMDD`, days from today, ISO week and day of year, RFC 2822, Unix epoch |
| `now diff paris` / `now diff sf to chennai` | Time difference between locations |
| `now 2026-03-15T14:30:00Z in chennai` | ISO 8601 timestamp lookup |
| `now 1700000000 in tokyo` | Unix epoch timestamp lookup |
| `now ?` / `now help` | The grammar plus one row per query shape with a live result; press `⇥` to try a row, `⌘L` for a cheat sheet |

### How a query is read

```
now <date> <time> <place> ± <duration> in <place>
```

Every part is optional, and anything you leave out means now, here.

- **Start from now.** A date you type replaces today. A time you type replaces the current time.
- **Places.** A place before the math is the clock you read from (`5pm tokyo` is 5 PM in Tokyo). A place after `in` or `to` is where you see the result.
- **Durations.** `+20d`, `+20days`, `+ 20 days`, `in 20 days`, `20 days from now`, and plain `20 days` all mean the same thing. `ago` and `before` subtract.
- **Calendar units.** `d`, `w`, `mo`, and `y` move the calendar and keep the clock time, even across daylight saving changes. `jan 31 +1mo` is Feb 28. `s`, `m`, and `h` are exact.
- **Clock changes.** A local time skipped by a clock change is rejected; choose another time. If a local time occurs twice, the earlier occurrence is used.
- **Result.** A date with no time and no place shows date formats. Anything else shows clocks.
- **Dates.** A date without a year means this year; `until` rolls forward and `since` rolls back. `friday` means today or later, `next friday` means after today, and `last friday` means before today.
- **Slash dates** read as `MM/DD/YYYY`. A slash date reads as day-first only when the first number cannot be a month (`22/12/2026`).

Every query in [`tests/queries.test.ts`](tests/queries.test.ts) shows its expected result for a fixed clock.

When a place isn't found, the first row shows how your query was read (`Read as: time ✓ · tokio (place?)`) and suggests the closest place; press `⇥` to fix the query in place. The rows below show each query shape with a live result. Typing a bare number such as `now 2` suggests completions like `2 days from now` and `2pm in Tokyo`, each with a live preview.

- `↩` Copy human-readable date & time (`Dec 1, 2026 (Tue) - 20:08`)
- `⌘↩` Copy time only (`20:08`)
- `⌥↩` Copy ISO 8601 timestamp
- `⌃↩` Copy Unix timestamp
- `⌘Y` / `⇧` Quick Look city detail view (Wikipedia city photo, sunrise/sunset, daylight length, solar elevation, weather, AQI, pollen, and upcoming DST changes)
- `⌘L` Display in Alfred Large Type (on tip rows: the full cheat sheet)

## Setup

Runs natively on macOS JavaScript (JXA) with no external dependencies. Open **Configure Workflow** in Alfred to customize the trigger keyword (`now`), pinned locations, 12h/24h/seconds format, live refresh, temperature unit, background city photos & weather toggle, and an optional **Google Pollen API Key** (falls back to free Open-Meteo pollen where available).

## Install

Download [`world-time.alfredworkflow`](https://github.com/kaushikgopal/alfred-workflows/releases/latest/download/world-time.alfredworkflow) from the latest GitHub Release, then double-click it to import into Alfred.

## Development & Validation

```fish
# Run unit + end-to-end JXA tests
node --test world-time/tests/world_time.test.ts

# Validate plist
plutil -lint world-time/workflow/info.plist

# Rebuild offline place database from GeoNames (optional)
python3 world-time/scripts/build-places.py

# Re-render PNG icons (optional)
swift world-time/scripts/render-icons.swift

# Package importable .alfredworkflow archive
./scripts/pack.sh world-time "World Time.alfredworkflow"
```

Place data is derived from [GeoNames](https://www.geonames.org/) (`cities15000` and `countryInfo`, CC BY 4.0).
