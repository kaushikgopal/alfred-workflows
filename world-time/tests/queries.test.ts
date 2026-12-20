// Query table for the `now …` keyword.
//
// Each case is [query, expected answer] or [query, expected answer, { todo }].
// The query is what you type after `now`. The answer is a standard value that
// does not depend on display preferences:
//
//   moment     ISO 8601 with offset         2026-12-29T09:00:00-08:00
//   date       ISO calendar date            2026-12-29
//   span       count · ISO date or range    16 days · 2026-12-25
//   diff       sentence                     Tokyo is 17h ahead of Los Angeles
//   no result  ✗ + first row title          ✗ No place called "x"
//
// Grammar the cases describe:
//
//   now <moment> [in|to <place>]
//   moment   = [date] [time] [place] [± duration …]
//   date     = today · tomorrow · friday · next fri · last fri · Dec 25 · 12/25 · 2026-12-25
//   time     = 5pm · 14:30 · noon
//   duration = N s|m|h|d|w|mo|y
//
//   - Start from now. A date you type replaces today; a time replaces the clock.
//   - A place before the math is the source clock; `in|to <place>` is where you see it.
//   - d, w, mo, and y move the calendar and keep the wall-clock time. s, m, and h are exact.
//   - A date without a year means this year. `until` rolls forward, `since` rolls back.
//   - A bare weekday means today or later; `next` means after today; `last` means before today.
//
// `todo` marks a case the parser does not support yet. node --test reports it
// as a todo instead of failing the run. Delete the flag once it passes.
//
// Fixed clock: Wed Dec 9, 2026 9:00 AM in Los Angeles (17:00 UTC).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Case = [query: string, expected: string, flags?: { todo: string }];

const CASES: Case[] = [
  // Current time in a place
  ["", "2026-12-09T09:00:00-08:00"],
  ["tokyo", "2026-12-10T02:00:00+09:00"],
  ["in tokyo", "2026-12-10T02:00:00+09:00"],
  ["time in india", "2026-12-09T22:30:00+05:30"],
  ["jfk", "2026-12-09T12:00:00-05:00"],
  ["nice", "2026-12-09T18:00:00+01:00"],

  // A time on a clock
  ["5pm", "2026-12-09T17:00:00-08:00"],
  ["noon in london", "2026-12-09T20:00:00Z"],
  ["5pm in tokyo", "2026-12-10T10:00:00+09:00"],
  ["5pm tokyo", "2026-12-10T00:00:00-08:00"],
  ["5pm ldn in sf", "2026-12-09T09:00:00-08:00"],
  ["14:30 tokyo to chennai", "2026-12-10T11:00:00+05:30"],
  ["5pm tomorrow in tokyo", "2026-12-11T10:00:00+09:00"],
  ["tomorrow 5pm in tokyo", "2026-12-11T10:00:00+09:00"],
  ["9am next friday in ldn", "2026-12-11T17:00:00Z"],
  ["5pm friday in tokyo", "2026-12-12T10:00:00+09:00"],

  // Math from now: every spelling means the same thing
  ["+20 days", "2026-12-29T09:00:00-08:00"],
  ["+20days", "2026-12-29T09:00:00-08:00"],
  ["+ 20 days", "2026-12-29T09:00:00-08:00"],
  ["+20d", "2026-12-29T09:00:00-08:00"],
  ["in 20 days", "2026-12-29T09:00:00-08:00"],
  ["20 days from now", "2026-12-29T09:00:00-08:00"],
  ["20 days", "2026-12-29T09:00:00-08:00"],
  ["now +20 days", "2026-12-29T22:30:00+05:30"], // `now` is the place prefix Nowrangapur, India
  ["+2h30m", "2026-12-09T11:30:00-08:00"],
  ["3 hours ago", "2026-12-09T06:00:00-08:00"],
  ["2 weeks ago", "2026-11-25T09:00:00-08:00"],
  ["-2w", "2026-11-25T09:00:00-08:00"],
  ["tokyo + 4 hours", "2026-12-10T06:00:00+09:00"],
  ["+2 days in tokyo", "2026-12-12T02:00:00+09:00"],

  // DST gaps have no instant; folds choose the earlier occurrence.
  ["2026-03-08 2:30am sf in london", "✗ Nonexistent local time (2026-03-08 02:30:00 America/Los_Angeles)"],
  ["2026-03-07 2:30am sf +1 day in london", "✗ Nonexistent local time (2026-03-08 02:30:00 America/Los_Angeles)"],
  ["2026-11-01 1:30am sf in london", "2026-11-01T08:30:00Z"],
  ["2026-10-25 1:30am london in sf", "2026-10-24T17:30:00-07:00"],

  // Calendar units keep the wall-clock time
  ["+100 days", "2027-03-19T09:00:00-07:00"],
  ["+1 month", "2027-01-09T09:00:00-08:00"],
  ["+1mo", "2027-01-09T09:00:00-08:00"],
  ["1 month from now", "2027-01-09T09:00:00-08:00"],
  ["in 1 year", "2027-12-09T09:00:00-08:00"],

  // Math from a date or time you type
  ["jan 1 +20 days", "2026-01-21"],
  ["jan 1 +20days", "2026-01-21"],
  ["jan 1 + 20 days", "2026-01-21"],
  ["20 days after jan 1", "2026-01-21"],
  ["jan 1 2027 +20d", "2027-01-21"],
  ["dec 25 -3 days", "2026-12-22"],
  ["3 days before dec 25", "2026-12-22"],
  ["tomorrow +2 days", "2026-12-12"],
  ["next friday + 1 week", "2026-12-18"],
  ["jan 31 +1 mo", "2026-02-28"],
  ["5pm + 2h", "2026-12-09T19:00:00-08:00"],
  ["5pm tokyo + 2 days", "2026-12-12T00:00:00-08:00"],
  // Date math shown in another zone: a place turns date rows into clock rows
  // A date without a time keeps the current clock (9:00 AM local)
  ["dec 25 in tokyo", "2026-12-26T02:00:00+09:00"],
  ["jan 1 +20 days in tokyo", "2026-01-22T02:00:00+09:00"],
  ["9am jan 1 +20 days in tokyo", "2026-01-22T02:00:00+09:00"],
  ["jan 1 9am tokyo +20 days", "2026-01-20T16:00:00-08:00"],

  // Dates
  ["today", "2026-12-09"],
  ["tomorrow", "2026-12-10"],
  ["dec 25", "2026-12-25"],
  ["jan 1", "2026-01-01"],
  ["12/22/2026", "2026-12-22"],
  ["22/12/2026", "2026-12-22"],
  ["2026-12-22", "2026-12-22"],
  ["Dec 22 2026", "2026-12-22"],
  ["22 Dec 2026", "2026-12-22"],
  ["next friday", "2026-12-11"],
  ["next wednesday", "2026-12-16"],
  ["friday", "2026-12-11"],
  ["wednesday", "2026-12-09"],
  ["this friday", "2026-12-11"],
  ["last friday", "2026-12-04"],

  // Countdowns and spans
  ["until dec 25", "16 days · 2026-12-25"],
  ["until jan 1", "23 days · 2027-01-01"],
  ["since jan 1", "342 days · 2026-01-01"],
  ["days between jan 1 and jul 4", "184 days · 2026-01-01..2026-07-04"],
  ["days left in month", "22 days · 2026-12-31"],
  ["end of year", "22 days · 2026-12-31"],
  ["hours left in today", "15 hours · 2026-12-09"],
  ["until jan 1 + 20 days", "43 days · 2027-01-21"],
  ["days between today and +90d", "90 days · 2026-12-09..2027-03-09"],

  // Time differences
  ["diff tokyo", "Tokyo is 17h ahead of Los Angeles"],
  ["diff sf to chennai", "Chennai is 13h 30m ahead of San Francisco"],

  // Timestamps
  ["2026-03-15T14:30:00Z in chennai", "2026-03-15T20:00:00+05:30"],
  ["1700000000 in tokyo", "2023-11-15T07:13:20+09:00"],

  // No result
  ["next door", '✗ No place called "next door"'],
  ["feb 30", "✗ Invalid calendar date (2/30)"],
];

// ---------------------------------------------------------------------------

const workflowDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../workflow");

function loadCommonJs(file: string): any {
  const mod: { exports: unknown } = { exports: {} };
  new Function("module", "exports", fs.readFileSync(path.join(workflowDir, file), "utf8"))(mod, mod.exports);
  return mod.exports;
}

const tz = loadCommonJs("lib/tz.js");
const sun = loadCommonJs("lib/sun.js");
const parser = loadCommonJs("lib/parser.js");
const alfred = loadCommonJs("lib/alfred.js");
const placeIndex = loadCommonJs("lib/places.js").createPlaceIndex(
  JSON.parse(fs.readFileSync(path.join(workflowDir, "data/places.json"), "utf8"))
);

const NOW = new Date("2026-12-09T17:00:00Z");
const CONFIG = {
  localTz: "America/Los_Angeles",
  timeFormat: "12h",
  pinnedLocations: "London, Tokyo",
  liveRefresh: true,
};

interface Item {
  title: string;
  subtitle: string;
  arg?: string;
  valid: boolean;
  mods?: { alt?: { arg: string } };
}

// Reads the standard answer from the first result row.
function answer(query: string): string {
  const { items } = alfred.evaluateQuery(query, NOW, CONFIG, placeIndex, {
    tz,
    sun,
    parser,
    noSuggestions: true,
  }) as { items: Item[] };
  const [first, second] = items;
  if (!first) return "✗ no rows";
  if (!first.valid) return `✗ ${first.title}`;
  const alt = first.mods?.alt?.arg;
  if (alt && /^\d{4}-\d{2}-\d{2}T/.test(alt)) return alt;
  if (alt) return `${first.arg} · ${alt}`;
  if (second?.subtitle.startsWith("ISO 8601")) return second.arg ?? "";
  return first.arg ?? first.title;
}

for (const [query, expected, flags] of CASES) {
  test(`now ${query}`.trim(), { todo: flags?.todo }, () => {
    assert.equal(answer(query), expected);
  });
}

test("DST gaps and half-hour folds", () => {
  // Historical offsets with seconds (LMT) are valid local times, not gaps.
  assert.equal(tz.resolveWallClock({ year: 1900, month: 1, day: 1, hour: 12, minute: 0 }, "Europe/Paris")?.toISOString(), "1900-01-01T11:50:39.000Z");
  assert.equal(tz.resolveWallClock({ year: 1900, month: 1, day: 1, hour: 12, minute: 0 }, "Asia/Kolkata")?.toISOString(), "1900-01-01T06:38:50.000Z");
  assert.equal(tz.resolveWallClock({ year: 2026, month: 10, day: 4, hour: 2, minute: 15 }, "Australia/Lord_Howe"), null);
  assert.equal(
    tz.resolveWallClock({ year: 2026, month: 4, day: 5, hour: 1, minute: 45 }, "Australia/Lord_Howe").toISOString(),
    "2026-04-04T14:45:00.000Z",
  );
});
