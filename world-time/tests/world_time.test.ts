import test from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

interface Place {
  label: string;
  countryCode: string;
  countryName: string;
  tz: string;
  lat: number | null;
  lon: number | null;
}

interface PlaceIndex {
  searchPlaces(rawQuery: string, limit?: number): Place[];
  resolvePlace(rawQuery: string): Place | null;
  normalizeQuery(text: string): string;
  getCoordsForTz(tz: string): { lat: number; lon: number } | null;
}

interface AlfredMod {
  valid: boolean;
  arg: string;
  subtitle: string;
}

interface AlfredItem {
  title: string;
  subtitle: string;
  arg?: string;
  autocomplete?: string;
  valid: boolean;
  icon: { path: string };
  quicklookurl?: string;
  text?: { copy: string; largetype: string };
  mods?: {
    cmd?: AlfredMod;
    alt?: AlfredMod;
    ctrl?: AlfredMod;
  };
}

interface AlfredResponse {
  items: AlfredItem[];
  rerun?: number;
}

interface WorldTimeConfig {
  localTz: string;
  timeFormat: "12h" | "24h" | "12h_sec" | "24h_sec";
  homeLocation?: string;
  pinnedLocations: string;
  liveRefresh: boolean;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workflowDir = path.resolve(__dirname, "../workflow");
function loadCommonJs<T>(filePath: string): T {
  const src = fs.readFileSync(filePath, "utf8");
  const mod: { exports: unknown } = { exports: {} };
  const fn = new Function("module", "exports", src);
  fn(mod, mod.exports);
  return mod.exports as T;
}

const tz = loadCommonJs<{
  formatHumanDateTime(date: Date, timeZone: string, timeFormat: string): string;
  findNextDstChange(
    fromDate: Date,
    timeZone: string
  ): { date: Date; shiftMinutes: number; fromAbbrev: string; toAbbrev: string } | null;
}>(path.join(workflowDir, "lib/tz.js"));
const sun = loadCommonJs<{
  getSolarInfo(
    lat: number | null,
    lon: number | null,
    timeZone: string,
    date: Date,
    tz: unknown
  ): {
    sunrise: Date | null;
    sunset: Date | null;
    polar: string | null;
    dayLengthMinutes: number;
    daylightState: string;
    elevation: number;
  } | null;
}>(path.join(workflowDir, "lib/sun.js"));
const preview = loadCommonJs<{
  renderCityDetailHtml(model: unknown, tz: unknown): string;
}>(path.join(workflowDir, "lib/preview.js"));
const weather = loadCommonJs<{
  formatWeatherSummary(
    data: Record<string, unknown>,
    tempUnit?: string
  ): {
    icon: string;
    primaryTemp: string;
    altTemp: string;
    condition: string;
    conditionLine: string;
    airLine: string;
  } | null;
  formatDailyForecast(
    daily: unknown,
    tempUnit?: string
  ): Array<{
    weekday: string;
    dayOfMonth: string;
    icon: string;
    low: string;
    high: string;
    altLow: string;
    altHigh: string;
    leftPct: number;
    widthPct: number;
    tone: string;
  }>;
}>(path.join(workflowDir, "lib/weather.js"));
const places = loadCommonJs<{
  createPlaceIndex(raw: unknown): PlaceIndex;
  placeCacheKey(place: Place): string;
}>(path.join(workflowDir, "lib/places.js"));
const parser = loadCommonJs<{
  parseQuery(rawInput: string): Record<string, unknown>;
}>(path.join(workflowDir, "lib/parser.js"));
const alfred = loadCommonJs<{
  GRAMMAR_LADDER: { shape: string; examples: string[] }[];
  evaluateQuery(
    rawQuery: string,
    nowDate: Date,
    config: WorldTimeConfig,
    placeIndex: PlaceIndex,
    deps: {
      tz: unknown;
      parser: unknown;
      sun?: unknown;
      renderPreviewUrl?: (model: unknown) => string;
    }
  ): AlfredResponse;
}>(path.join(workflowDir, "lib/alfred.js"));

const rawData: unknown = JSON.parse(
  fs.readFileSync(path.join(workflowDir, "data/places.json"), "utf8")
);
const placeIndex = places.createPlaceIndex(rawData);

const deps = { tz, sun, weather, parser };

// Fixed reference instants:
// Winter (Jan 15, 2026 20:00 UTC -> 12:00 PM PST in SF, 1:30 AM Jan 16 IST in Chennai)
const WINTER_NOW = new Date("2026-01-15T20:00:00Z");
// Summer (Jul 15, 2026 19:00 UTC -> 12:00 PM PDT in SF, 12:30 AM Jul 16 IST in Chennai)
const SUMMER_NOW = new Date("2026-07-15T19:00:00Z");

const baseConfig: WorldTimeConfig = {
  localTz: "America/Los_Angeles",
  timeFormat: "12h",
  pinnedLocations: "San Francisco, New York, London, India, Tokyo, UTC",
  liveRefresh: true,
};

test("places: resolves cities, countries, airports, aliases, diacritics, and IANA", () => {
  assert.equal(placeIndex.resolvePlace("chennai")?.tz, "Asia/Kolkata");
  assert.equal(placeIndex.resolvePlace("india")?.tz, "Asia/Kolkata");
  assert.equal(placeIndex.resolvePlace("beijing")?.tz, "Asia/Shanghai");
  assert.equal(placeIndex.resolvePlace("sao paulo")?.tz, "America/Sao_Paulo");
  assert.equal(placeIndex.resolvePlace("sf")?.tz, "America/Los_Angeles");
  assert.equal(placeIndex.resolvePlace("ldn")?.tz, "Europe/London");
  assert.equal(placeIndex.resolvePlace("jfk")?.tz, "America/New_York");
  assert.equal(placeIndex.resolvePlace("maa")?.tz, "Asia/Kolkata");
  assert.equal(placeIndex.resolvePlace("ist")?.tz, "Asia/Kolkata");
  assert.equal(placeIndex.resolvePlace("Asia/Kolkata")?.tz, "Asia/Kolkata");
  assert.equal(placeIndex.resolvePlace("madras")?.tz, "Asia/Kolkata");
  assert.equal(placeIndex.resolvePlace("peking")?.tz, "Asia/Shanghai");
  assert.equal(placeIndex.resolvePlace("tamil nadu")?.tz, "Asia/Kolkata");
});

test("places: prefix typing finds Chennai and Beijing immediately", () => {
  const chen = placeIndex.searchPlaces("chen", 5);
  assert.ok(chen.some((p) => p.label.startsWith("Chennai")));

  const bei = placeIndex.searchPlaces("bei", 5);
  assert.ok(bei.some((p) => p.label.startsWith("Beijing")));
});

test("places: multi-zone country expands major zones", () => {
  const us = placeIndex.searchPlaces("united states", 6);
  const zones = new Set(us.map((p) => p.tz));
  assert.ok(zones.has("America/New_York"));
  assert.ok(zones.has("America/Los_Angeles"));
  assert.ok(zones.has("America/Chicago"));
});

test("places: country-qualified city disambiguates Hyderabad", () => {
  const pk = placeIndex.resolvePlace("hyderabad pakistan");
  assert.equal(pk?.countryCode, "PK");
  assert.equal(pk?.tz, "Asia/Karachi");

  const ind = placeIndex.resolvePlace("hyderabad india");
  assert.equal(ind?.countryCode, "IN");
  assert.equal(ind?.tz, "Asia/Kolkata");
});

test("parser: parses all query forms cleanly", () => {
  assert.deepEqual(parser.parseQuery(""), { kind: "pinned" });
  assert.deepEqual(parser.parseQuery("in chennai"), { kind: "place", placeQuery: "chennai" });
  assert.deepEqual(parser.parseQuery("now in beijing"), { kind: "place", placeQuery: "now in beijing" });
  assert.deepEqual(parser.parseQuery("time in india"), { kind: "place", placeQuery: "india" });

  const H = 3600000;
  const shift = (days: number, ms: number, count = 1) => ({ months: 0, days, ms, count });
  const fromNow = (toQuery: string | null, s: object) => ({
    kind: "moment",
    dateSpec: null,
    time: null,
    fromQuery: null,
    toQuery,
    shift: s,
  });
  assert.deepEqual(parser.parseQuery("+2h30m"), fromNow(null, shift(0, 2.5 * H)));
  assert.deepEqual(parser.parseQuery("in 4 hours in chennai"), fromNow("chennai", shift(0, 4 * H)));
  assert.deepEqual(parser.parseQuery("tokyo + 4 hours"), fromNow("tokyo", shift(0, 4 * H)));
  assert.deepEqual(parser.parseQuery("3 hours ago in london"), fromNow("london", shift(0, -3 * H)));
  assert.deepEqual(
    parser.parseQuery("in Berlin + 8 hours + 2 days + 50 seconds"),
    fromNow("Berlin", shift(2, 8 * H + 50000, 3))
  );
  assert.deepEqual(
    parser.parseQuery("+ 8 hours - 30 minutes + 50 seconds"),
    fromNow(null, shift(0, 8 * H - 30 * 60000 + 50000, 3))
  );
  assert.deepEqual(parser.parseQuery("+ 2 days + 3h in tokyo"), fromNow("tokyo", shift(2, 3 * H, 2)));

  assert.deepEqual(parser.parseQuery("diff paris"), {
    kind: "diff",
    fromQuery: null,
    toQuery: "paris",
  });
  assert.deepEqual(parser.parseQuery("diff london to sf"), {
    kind: "diff",
    fromQuery: "london",
    toQuery: "sf",
  });

  const at = (hour: number, minute: number, dateSpec: object | null, fromQuery: string | null, toQuery: string | null) => ({
    kind: "moment",
    dateSpec,
    time: { hour, minute, second: 0 },
    fromQuery,
    toQuery,
    shift: { months: 0, days: 0, ms: 0, count: 0 },
  });
  assert.deepEqual(parser.parseQuery("5pm ldn in sf"), at(17, 0, null, "ldn", "sf"));
  assert.deepEqual(parser.parseQuery("5pm in chennai"), at(17, 0, null, null, "chennai"));
  assert.deepEqual(parser.parseQuery("14:30 chennai"), at(14, 30, null, "chennai", null));
  assert.deepEqual(
    parser.parseQuery("5pm tomorrow in tokyo"),
    at(17, 0, { kind: "relative", dayOffset: 1 }, null, "tokyo")
  );

  const iso = parser.parseQuery("2026-03-15T14:30:00Z in chennai");
  assert.equal(iso.kind, "instant");
  assert.equal(iso.toQuery, "chennai");
  assert.equal((iso.date as Date).toISOString(), "2026-03-15T14:30:00.000Z");

  const epoch = parser.parseQuery("1700000000 in tokyo");
  assert.equal(epoch.kind, "instant");
  assert.equal(epoch.toQuery, "tokyo");
  assert.equal((epoch.date as Date).getTime(), 1700000000 * 1000);
});

test("alfred: empty query returns local + pinned with live rerun", () => {
  const res = alfred.evaluateQuery("", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(res.rerun, 10);
  assert.equal(res.items.length, 7);
  assert.match(res.items[0].title, /12:00 PM · Los Angeles/);
  assert.equal(res.items[0].subtitle, "🏠 Local · UTC -8");
  assert.equal(res.items[0].icon.path, "icons/day.png");
  // Same-day remote city omits date suffix
  const nyc = res.items.find((i) => i.title.includes("New York"));
  assert.equal(nyc?.subtitle, "🇺🇸 UTC -5 · 3h ahead of local");
});

test("alfred: 'in chennai' shows accurate IST time and next-day badge + date", () => {
  const res = alfred.evaluateQuery("in chennai", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(res.rerun, 10);
  assert.equal(res.items[0].title, "1:30 AM (+1d) · Chennai, India");
  assert.equal(res.items[0].subtitle, "🇮🇳 UTC +5:30 · 13h 30m ahead of local · Jan 16, 2026");
  assert.equal(res.items[0].icon.path, "icons/night.png");
});

test("alfred: DST shift changes SF-Chennai offset between winter (13h30m) and summer (12h30m)", () => {
  const winter = alfred.evaluateQuery("in chennai", WINTER_NOW, baseConfig, placeIndex, deps);
  const summer = alfred.evaluateQuery("in chennai", SUMMER_NOW, baseConfig, placeIndex, deps);
  assert.match(winter.items[0].subtitle, /13h 30m ahead of local/);
  assert.match(summer.items[0].subtitle, /12h 30m ahead of local/);
  assert.equal(summer.items[0].title, "12:30 AM (+1d) · Chennai, India");
});

test("alfred: Raycast-style conversion '5pm ldn in sf' and '5pm in chennai'", () => {
  const ldnToSf = alfred.evaluateQuery("5pm ldn in sf", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(ldnToSf.rerun, undefined);
  assert.equal(ldnToSf.items[0].title, "5:00 PM London → 9:00 AM San Francisco");
  assert.equal(ldnToSf.items[0].icon.path, "icons/convert.png");
  assert.equal(ldnToSf.items[0].mods?.cmd?.arg, "9:00 AM");

  const localToChennai = alfred.evaluateQuery("5pm in chennai", SUMMER_NOW, baseConfig, placeIndex, deps);
  assert.equal(localToChennai.items[0].title, "5:00 PM Los Angeles → 5:30 AM (+1d) Chennai");
});

test("alfred: '5pm chennai' converts Chennai time to local time", () => {
  const res = alfred.evaluateQuery("5pm chennai", SUMMER_NOW, baseConfig, placeIndex, deps);
  assert.equal(res.items[0].title, "5:00 PM Chennai → 4:30 AM Los Angeles");
});

test("alfred: 'diff sf to chennai' computes exact difference", () => {
  const res = alfred.evaluateQuery("diff sf to chennai", SUMMER_NOW, baseConfig, placeIndex, deps);
  assert.equal(res.items[0].title, "Chennai is 12h 30m ahead of San Francisco");
  assert.equal(res.items[0].icon.path, "icons/diff.png");
});

test("alfred: 'in 4 hours in chennai', 'tokyo + 4 hours', and chained math apply offsets", () => {
  const res1 = alfred.evaluateQuery("in 4 hours in chennai", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(res1.items[0].title, "5:30 AM (+1d) · Chennai, India");

  const res2 = alfred.evaluateQuery("tokyo + 4 hours", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(res2.items[0].title, "9:00 AM (+1d) · Tokyo, Japan");

  const cfgSec: WorldTimeConfig = { ...baseConfig, timeFormat: "24h_sec" };
  const res3 = alfred.evaluateQuery(
    "in Berlin + 8 hours + 2 days + 50 seconds",
    WINTER_NOW,
    cfgSec,
    placeIndex,
    deps
  );
  assert.equal(res3.items[0].title, "05:00:50 (+1d) · Berlin, Germany");
  assert.equal(res3.items[0].subtitle, "🇩🇪 UTC +1 · 9h ahead of local · Jan 18, 2026");

  const res4 = alfred.evaluateQuery("+ 2 days", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(res4.items[0].subtitle, "🏠 Local · UTC -8 · Jan 17, 2026");
});

test("alfred: 24h_sec time format enables 1-second rerun and 24-hour clock", () => {
  const cfg: WorldTimeConfig = { ...baseConfig, timeFormat: "24h_sec" };
  const res = alfred.evaluateQuery("in beijing", WINTER_NOW, cfg, placeIndex, deps);
  assert.equal(res.rerun, 1);
  assert.equal(res.items[0].title, "04:00:00 (+1d) · Beijing, China");
});

test("alfred: unknown place explains the reading, suggests a fix, and shows the grammar ladder", () => {
  const res = alfred.evaluateQuery("in atlantisxyz", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(res.rerun, undefined);
  assert.equal(res.items[0].title, 'No place called "atlantisxyz" · did you mean Atlantis?');
  assert.match(res.items[0].subtitle, /^Read as: atlantisxyz \(place\?\) · ⇥ in Atlantis → /);
  assert.equal(res.items[0].autocomplete, "in Atlantis");
  assert.deepEqual(
    res.items.slice(1).map((i) => i.title),
    alfred.GRAMMAR_LADDER.map((rung) => rung.shape)
  );
  assert.ok(res.items.every((i) => i.valid === false));
  for (const item of res.items) {
    assert.match(item.text?.largetype ?? "", /^WORLD TIME\n\nnow ‹date› ‹time› ‹place› ± ‹duration› in ‹place›/);
  }

  // The reading names what parsed and which place failed; the fix keeps the rest of the query
  const conv = alfred.evaluateQuery("jan 1 +20d in londn", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(conv.items[0].title, 'No place called "londn" · did you mean London?');
  assert.match(conv.items[0].subtitle, /^Read as: date \+ ± duration ✓ · in londn \(place\?\) · ⇥ jan 1 \+20d in London → /);
  assert.equal(conv.items[0].autocomplete, "jan 1 +20d in London");

  // No close match: no suggestion, still the ladder
  const none = alfred.evaluateQuery("5pm zzqx", WINTER_NOW, baseConfig, placeIndex, deps);
  assert.equal(none.items[0].title, 'No place called "zzqx"');
  assert.match(none.items[0].subtitle, /^Read as: time ✓ · zzqx \(place\?\) · try a city/);
  assert.equal(none.items[0].autocomplete, undefined);
  assert.equal(none.items.length, 1 + alfred.GRAMMAR_LADDER.length);
});

test("places: includes accurate coordinates for cities and aliases, null for UTC", () => {
  const chennai = placeIndex.resolvePlace("chennai");
  assert.ok(chennai && typeof chennai.lat === "number" && typeof chennai.lon === "number");
  assert.ok(Math.abs(chennai.lat - 13.08) < 0.2);
  assert.ok(Math.abs(chennai.lon - 80.27) < 0.2);

  const sf = placeIndex.resolvePlace("sf");
  assert.ok(sf && typeof sf.lat === "number" && typeof sf.lon === "number");
  assert.ok(Math.abs(sf.lat - 37.77) < 0.2);

  const utc = placeIndex.resolvePlace("utc");
  assert.equal(utc?.lat, null);
  assert.equal(utc?.lon, null);
});

test("sun & dst: computes offline sunrise/sunset and upcoming DST transitions", () => {
  const sf = placeIndex.resolvePlace("sf")!;
  const solar = sun.getSolarInfo(sf.lat, sf.lon, sf.tz, WINTER_NOW, tz);
  assert.ok(solar && solar.sunrise && solar.sunset);
  assert.equal(solar.polar, null);
  // Jan 15 in SF has ~9h 50m daylight
  assert.ok(solar.dayLengthMinutes > 570 && solar.dayLengthMinutes < 610);

  const dstLa = tz.findNextDstChange(WINTER_NOW, "America/Los_Angeles");
  assert.ok(dstLa);
  assert.equal(dstLa.shiftMinutes, 60);
  assert.equal(dstLa.fromAbbrev, "PST");
  assert.equal(dstLa.toAbbrev, "PDT");

  const dstIst = tz.findNextDstChange(WINTER_NOW, "Asia/Kolkata");
  assert.equal(dstIst, null);
});

test("alfred: Enter copies human-readable date/time and modifiers keep time/ISO/Unix", () => {
  const dec1 = new Date("2026-12-01T20:08:00Z");
  const cfg24: WorldTimeConfig = { ...baseConfig, timeFormat: "24h" };
  const res = alfred.evaluateQuery("in london", dec1, cfg24, placeIndex, deps);
  assert.equal(res.items[0].arg, "Dec 1, 2026 (Tue) - 20:08");
  assert.equal(res.items[0].text?.copy, "Dec 1, 2026 (Tue) - 20:08");
  assert.equal(res.items[0].mods?.cmd?.arg, "20:08");
  assert.equal(res.items[0].mods?.alt?.arg, "2026-12-01T20:08:00Z");
  assert.equal(res.items[0].mods?.ctrl?.arg, String(Math.floor(dec1.getTime() / 1000)));
});

test("alfred: attaches Quick Look HTML detail preview with sunrise/sunset and DST", () => {
  const written = new Map<string, string>();
  const res = alfred.evaluateQuery("in chennai", WINTER_NOW, baseConfig, placeIndex, {
    ...deps,
    renderPreviewUrl(model) {
      written.set("preview", preview.renderCityDetailHtml(model, tz));
      return "file:///tmp/preview.html";
    },
  });
  assert.ok(res.items[0].quicklookurl?.startsWith("file:///tmp/"));
  const html = written.values().next().value as string;
  assert.match(html, /Chennai/);
  assert.match(html, /Sun elevation:/);
  assert.match(html, /Day length:/);
  assert.match(html, /Asia\/Kolkata/);

  // Los Angeles changes clocks on March 8, so this reaches the DST weekday line.
  let sfHtml = "";
  const sfRes = alfred.evaluateQuery("in san francisco, united states", WINTER_NOW, baseConfig, placeIndex, {
    ...deps,
    renderPreviewUrl(model) {
      sfHtml = preview.renderCityDetailHtml(model, tz);
      return "file:///tmp/preview.html";
    },
  });
  assert.ok(sfRes.items[0].quicklookurl?.startsWith("file:///tmp/"));
  assert.match(sfHtml, /Clocks spring forward 1h on Sun, Mar 8, 2026/);
});

test("alfred: conversion hero delegates preview rendering", () => {
  let previewRendered = false;
  const res = alfred.evaluateQuery("5pm ldn in sf", WINTER_NOW, baseConfig, placeIndex, {
    ...deps,
    renderPreviewUrl() {
      previewRendered = true;
      return "file:///tmp/conversion.html";
    },
  });
  assert.equal(res.items[0].quicklookurl, "file:///tmp/conversion.html");
  assert.equal(previewRendered, true);
});

test("alfred: solar-aware 5-phase icons distinguish morning, noon, afternoon, evening, and night", () => {
  // San Francisco on Jul 15, 2026 (PDT = UTC-7):
  // 07:00 PDT (14:00Z) -> morning/dawn; 12:30 PDT (19:30Z) -> day; 16:30 PDT (23:30Z) -> afternoon;
  // 20:15 PDT (Jul 16 03:15Z) -> dusk; 23:00 PDT (Jul 16 06:00Z) -> night
  const cases: Array<[string, string]> = [
    ["2026-07-15T14:00:00Z", "icons/dawn.png"],
    ["2026-07-15T19:30:00Z", "icons/day.png"],
    ["2026-07-15T23:30:00Z", "icons/afternoon.png"],
    ["2026-07-16T03:15:00Z", "icons/dusk.png"],
    ["2026-07-16T06:00:00Z", "icons/night.png"],
  ];
  for (const [iso, expectedIcon] of cases) {
    const res = alfred.evaluateQuery("in sf", new Date(iso), baseConfig, placeIndex, deps);
    assert.equal(res.items[0].icon.path, expectedIcon, `expected ${expectedIcon} at ${iso}`);
  }
  // UTC has no coordinates -> falls back cleanly to 5 clock-hour buckets
  const utcAfternoon = alfred.evaluateQuery("in utc", new Date("2026-07-15T15:30:00Z"), baseConfig, placeIndex, deps);
  assert.equal(utcAfternoon.items[0].icon.path, "icons/afternoon.png");
});

test("weather: formats temperature, conditions, AQI, and pollen cleanly", () => {
  const summary = weather.formatWeatherSummary(
    {
      tempC: 16.4,
      feelsLikeC: 14.0,
      weatherCode: 2,
      highC: 19.2,
      lowC: 11.1,
      usAqi: 32,
      pollen: { grass: 28, birch: 4, alder: 0 },
    },
    "F"
  );
  assert.ok(summary);
  assert.equal(summary.primaryTemp, "62°F");
  assert.equal(summary.altTemp, "/16°C");
  assert.equal(summary.condition, "Partly cloudy");
  assert.equal(summary.conditionLine, "Partly cloudy · Feels like 57°");
  assert.equal(summary.airLine, "AQI 32 (Good) · Pollen: Moderate (Grass 28, Birch 4 gr/m³)");

  const sameFeels = weather.formatWeatherSummary(
    { tempC: 16.4, feelsLikeC: 15.2, weatherCode: 0, highC: 20, lowC: 10 },
    "F"
  );
  assert.equal(sameFeels?.conditionLine, "Clear sky");

  const googlePollen = {
    types: [
      { name: "Tree", value: 4, category: "High", inSeason: true },
      { name: "Grass", value: 3, category: "", inSeason: true },
      { name: "Weed", value: 1, category: "Very Low", inSeason: true },
    ],
    plants: [
      { name: "Oak", value: 4 },
      { name: "Juniper", value: 3 },
    ],
  };

  const withGoogle = weather.formatWeatherSummary(
    {
      tempC: 20,
      weatherCode: 0,
      highC: 22,
      lowC: 14,
      usAqi: 25,
      googlePollen,
      pollen: { grass: 0 },
    },
    "F"
  );
  assert.ok(withGoogle);
  assert.equal(
    withGoogle.airLine,
    "AQI 25 (Good) · Pollen: Tree High · Grass Moderate · Weed Very Low (Oak, Juniper)"
  );

  // Off-season normalized types have no active pollen and render "Pollen: None".
  const offSeason = {
    types: [
      { name: "Grass", value: 0, category: "None", inSeason: false },
      { name: "Tree", value: 0, category: "None", inSeason: false },
      { name: "Weed", value: 0, category: "None", inSeason: false },
    ],
    plants: [],
  };
  const withOffSeason = weather.formatWeatherSummary(
    { tempC: 14, weatherCode: 0, usAqi: 35, googlePollen: offSeason },
    "F"
  );
  assert.equal(withOffSeason?.airLine, "AQI 35 (Good) · Pollen: None");
});

test("weather: daily forecast shares one scale across the week", () => {
  const days = weather.formatDailyForecast(
    [
      { date: "2026-12-24", weatherCode: 2, highC: 7, lowC: 1 },
      { date: "2026-12-26", weatherCode: 0, highC: 19, lowC: 3 },
      { date: "2026-12-27", weatherCode: 0, highC: null, lowC: 3 },
    ],
    "F"
  );
  assert.equal(days.length, 2);
  assert.deepEqual(
    days.map((d) => [d.weekday, d.dayOfMonth, d.low, d.high, d.altLow, d.altHigh, d.tone]),
    [
      ["Thu", "24", "34°", "45°", "1°", "7°", "cool"],
      ["Sat", "26", "37°", "66°", "3°", "19°", "mild"],
    ]
  );
  // The week spans 1–19 °C; the warmest day reaches the right edge.
  assert.equal(days[0].leftPct, 0);
  assert.equal(days[1].leftPct + days[1].widthPct, 100);
  assert.ok(days[0].widthPct >= 40);

  assert.deepEqual(weather.formatDailyForecast(undefined, "F"), []);
});

test("preview: renders the forecast under the weather summary only when days exist", () => {
  const render = (forecastDays: unknown) => {
    let html = "";
    alfred.evaluateQuery("in chennai", WINTER_NOW, baseConfig, placeIndex, {
      ...deps,
      renderPreviewUrl(model) {
        const m = model as Record<string, unknown>;
        m.weatherSummary = weather.formatWeatherSummary({ tempC: 28, weatherCode: 0 }, "F");
        m.forecastDays = forecastDays;
        html = preview.renderCityDetailHtml(m, tz);
        return "file:///tmp/preview.html";
      },
    });
    return html;
  };
  const html = render(
    weather.formatDailyForecast([{ date: "2026-12-24", weatherCode: 2, highC: 30, lowC: 22 }], "F")
  );
  assert.match(html, /class="forecast"/);
  assert.ok(html.indexOf("weather-summary") < html.indexOf("fc-row"));
  assert.match(html, /class="weather-badge"/);
  assert.match(html, /class="weather-temp"/);
  assert.match(html, /fc-bar fc-hot/);
  assert.doesNotMatch(render([]), /class="forecast"/);
});

test("alfred: homeLocation replaces local when in same timezone, and shows both when traveling", () => {
  const scCfg: WorldTimeConfig = { ...baseConfig, homeLocation: "Santa Clara, CA" };
  const res = alfred.evaluateQuery("", WINTER_NOW, scCfg, placeIndex, deps);
  assert.match(res.items[0].title, /12:00 PM · Santa Clara, CA/);
  assert.equal(res.items[0].icon.path, "icons/day.png");
  assert.equal(res.items.some((i) => i.title.includes("Los Angeles")), false);

  // Deduplicates San Francisco when it's both homeLocation and in pinnedLocations
  const sfCfg: WorldTimeConfig = { ...baseConfig, homeLocation: "San Francisco" };
  const sfRes = alfred.evaluateQuery("", WINTER_NOW, sfCfg, placeIndex, deps);
  assert.match(sfRes.items[0].title, /12:00 PM · San Francisco/);
  assert.equal(
    sfRes.items.filter((i) => i.title.includes("San Francisco")).length,
    1
  );

  // When traveling to New York, shows Local (New York) AND Home (Santa Clara, CA)
  const travelCfg: WorldTimeConfig = {
    ...baseConfig,
    localTz: "America/New_York",
    homeLocation: "Santa Clara, CA",
  };
  const travelRes = alfred.evaluateQuery("", WINTER_NOW, travelCfg, placeIndex, deps);
  assert.match(travelRes.items[0].title, /3:00 PM · New York/);
  assert.match(travelRes.items[0].subtitle, /📍 Local/);
  assert.match(travelRes.items[1].title, /12:00 PM · Santa Clara, CA/);
  assert.match(travelRes.items[1].subtitle, /🏠 Home · UTC -8 · 3h behind local/);
});

// Runs fetch_meta.js against a local HTTPS server: a curlrc in CURL_HOME routes every
// host to it, so the worker's real curl calls never reach the network.
async function runFetchMeta(
  respond: (url: string) => { status: number; body: string | Buffer },
  seed: (cacheDir: string) => void | Promise<void>,
  cities: Array<Record<string, unknown>>,
  googlePollenApiKey = ""
): Promise<{ cacheDir: string; requests: string[]; cleanup: () => void }> {
  const tmp = fs.mkdtempSync("/tmp/world-time-fetch-test-");
  execFileSync("/usr/bin/openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-days", "1",
    "-keyout", path.join(tmp, "key.pem"), "-out", path.join(tmp, "cert.pem"),
  ], { stdio: "ignore" });
  const requests: string[] = [];
  const server = https.createServer(
    { key: fs.readFileSync(path.join(tmp, "key.pem")), cert: fs.readFileSync(path.join(tmp, "cert.pem")) },
    (req, res) => {
      const url = `https://${req.headers.host}${req.url}`;
      requests.push(url);
      const { status, body } = respond(url);
      res.writeHead(status);
      res.end(body);
    }
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  fs.writeFileSync(path.join(tmp, ".curlrc"), `insecure\nconnect-to = "::127.0.0.1:${port}"\n`);
  const cacheDir = path.join(tmp, "cache");
  fs.mkdirSync(path.join(cacheDir, "images"), { recursive: true });
  await seed(cacheDir);
  let workerFailure: unknown = null;
  try {
    await promisify(execFile)(
      "/usr/bin/osascript",
      ["-l", "JavaScript", path.join(workflowDir, "fetch_meta.js"), cacheDir, JSON.stringify(cities)],
      { env: { ...process.env, CURL_HOME: tmp, google_pollen_api_key: googlePollenApiKey } }
    );
  } catch (error) {
    workerFailure = error;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (workerFailure !== null) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw workerFailure;
  }
  return { cacheDir, requests, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

const photoCity = {
  slug: "testville",
  city: "Testville",
  country: "Nowhere",
  lat: 10,
  lon: 20,
  customPhoto: null as string | null,
  needPhoto: true,
  needWeather: false,
  needGooglePollen: false,
};

const foundPhotoSearch = JSON.stringify({
  query: {
    pages: [
      {
        index: 1,
        coordinates: [{ lat: 10, lon: 20 }],
        thumbnail: { source: "https://upload.wikimedia.org/testville.jpg", width: 420, height: 300 },
      },
    ],
  },
});

test("fetch_meta: failed photo searches leave no .none marker; answered searches keep caching", async () => {
  const empty = '{"batchcomplete":true}';
  // Fail one search request; every other search answers with an empty result.
  const failOnly = (match: string, status: number, body: string) => (url: string) =>
    url.includes(match) ? { status, body } : { status: 200, body: empty };
  const cases: Array<{ name: string; respond: (url: string) => { status: number; body: string }; files: string[] }> = [
    { name: "Wikipedia search HTTP 500", respond: failOnly("en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search", 500, "error"), files: [] },
    { name: "Wikivoyage search malformed JSON", respond: failOnly("en.wikivoyage.org", 200, "<html>not json</html>"), files: [] },
    { name: "nearby search HTTP 500", respond: failOnly("generator=geosearch", 500, "error"), files: [] },
    { name: "nearby search malformed JSON", respond: failOnly("generator=geosearch", 200, "<html>not json</html>"), files: [] },
    { name: "empty result", respond: () => ({ status: 200, body: empty }), files: ["testville.none"] },
    {
      name: "found photo",
      respond: (url) => ({ status: 200, body: url.includes("upload.wikimedia.org") ? "JPEG" : foundPhotoSearch }),
      files: ["testville.jpg"],
    },
  ];
  for (const c of cases) {
    const run = await runFetchMeta(c.respond, () => {}, [photoCity]);
    try {
      assert.deepEqual(fs.readdirSync(path.join(run.cacheDir, "images")), c.files, c.name);
      if (c.name !== "found photo") assert.equal(run.requests.length, 5, c.name);
    } finally {
      run.cleanup();
    }
  }
});
test("fetch_meta: JSON null or non-array pages from a photo search is a failed search, not a worker crash", async () => {
  const empty = '{"batchcomplete":true}';
  const cases: Array<{ name: string; match: string; body: string }> = [
    { name: "Wikipedia search JSON null", match: "en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search", body: "null" },
    { name: "nearby search pages object", match: "generator=geosearch", body: '{"query":{"pages":{}}}' },
  ];
  for (const c of cases) {
    const run = await runFetchMeta(
      (url) => ({ status: 200, body: url.includes(c.match) ? c.body : empty }),
      () => {},
      [photoCity, { ...photoCity, slug: "otherville" }]
    );
    try {
      assert.equal(run.requests.length, 10, c.name);
      assert.deepEqual(fs.readdirSync(path.join(run.cacheDir, "images")), [], c.name);
    } finally {
      run.cleanup();
    }
  }
});
test("fetch_meta: custom photos keep the shared override marker", async () => {
  const city = { ...photoCity };
  const run = await runFetchMeta(
    () => ({ status: 500, body: "unexpected network request" }),
    (cacheDir) => {
      const sourcePath = path.join(cacheDir, "source.jpg");
      fs.writeFileSync(sourcePath, "local photo");
      city.customPhoto = `file://${sourcePath}`;
    },
    [city]
  );
  try {
    const imagesDir = path.join(run.cacheDir, "images");
    assert.deepEqual(fs.readdirSync(imagesDir).sort(), ["testville.jpg", "testville.override"]);
    assert.equal(fs.readFileSync(path.join(imagesDir, "testville.jpg"), "utf8"), "local photo");
    assert.equal(fs.readFileSync(path.join(imagesDir, "testville.override"), "utf8"), city.customPhoto);
    assert.deepEqual(run.requests, []);
  } finally {
    run.cleanup();
  }
});

test("fetch_meta: a photo download that cannot replace the cached photo leaves no temp file", async () => {
  // A non-removable directory at testville.jpg makes the final move fail, the same
  // branch hit when an overlapping fetcher recreates the photo before this one moves.
  const locked = (cacheDir: string) => path.join(cacheDir, "images", "testville.jpg", "locked");
  const run = await runFetchMeta(
    () => ({ status: 200, body: "JPEG" }),
    (cacheDir) => {
      fs.mkdirSync(locked(cacheDir), { recursive: true });
      fs.writeFileSync(path.join(locked(cacheDir), "keep"), "x");
      fs.chmodSync(locked(cacheDir), 0o555);
    },
    [{ ...photoCity, customPhoto: "https://example.com/testville.jpg" }]
  );
  try {
    assert.equal(run.requests.length, 1);
    assert.deepEqual(fs.readdirSync(path.join(run.cacheDir, "images")), ["testville.jpg"]);
  } finally {
    fs.chmodSync(locked(run.cacheDir), 0o755);
    run.cleanup();
  }
});
test("fetch_meta: a recent city lock skips a duplicate batch", async () => {
  const city = { ...photoCity, needWeather: true, needGooglePollen: true };
  const lockContents = "another worker";
  const run = await runFetchMeta(
    () => ({ status: 500, body: "unexpected network request" }),
    (cacheDir) => {
      const lockPath = path.join(cacheDir, ".lock-testville");
      fs.writeFileSync(lockPath, lockContents);
      const now = new Date();
      fs.utimesSync(lockPath, now, now);
    },
    [city],
    "test-key"
  );
  try {
    assert.deepEqual(run.requests, []);
    assert.equal(fs.readFileSync(path.join(run.cacheDir, ".lock-testville"), "utf8"), lockContents);
  } finally {
    run.cleanup();
  }
});

test("fetch_meta: an active lock remains exclusive after its old TTL", async () => {
  let holder: ReturnType<typeof spawn> | undefined;
  const run = await runFetchMeta(
    () => ({ status: 200, body: '{"batchcomplete":true}' }),
    async (cacheDir) => {
      const lockPath = path.join(cacheDir, ".lock-testville");
      fs.writeFileSync(lockPath, "");
      fs.utimesSync(lockPath, new Date(0), new Date(0));
      holder = spawn("/usr/bin/python3", ["-c",
        "import fcntl,sys; f=open(sys.argv[1], 'r+'); fcntl.flock(f, fcntl.LOCK_EX); print('locked', flush=True); sys.stdin.read()",
        lockPath]);
      await new Promise<void>((resolve, reject) => {
        holder!.stdout!.once("data", () => resolve());
        holder!.once("error", reject);
        holder!.once("exit", () => reject(new Error("lock holder exited")));
      });
    },
    [photoCity]
  );
  try {
    assert.deepEqual(run.requests, []);
    assert.equal(fs.readFileSync(path.join(run.cacheDir, ".lock-testville"), "utf8"), "");
  } finally {
    holder?.stdin?.end();
    run.cleanup();
  }
});

test("fetch_meta: an expired legacy lock does not prevent a new fetch", async () => {
  const run = await runFetchMeta(
    () => ({ status: 200, body: '{"batchcomplete":true}' }),
    (cacheDir) => {
      const lockPath = path.join(cacheDir, ".lock-testville");
      fs.writeFileSync(lockPath, "123");
      fs.utimesSync(lockPath, new Date(0), new Date(0));
    },
    [photoCity]
  );
  try {
    assert.equal(run.requests.length, 5);
    assert.equal(fs.readFileSync(path.join(run.cacheDir, "images", "testville.none"), "utf8"), "none\n");
  } finally {
    run.cleanup();
  }
});

test("fetch_meta: a worker never removes a replacement lock", async () => {
  let lockPath = "";
  let replaced = false;
  const run = await runFetchMeta(
    () => {
      if (!replaced) {
        fs.unlinkSync(lockPath);
        fs.writeFileSync(lockPath, "replacement");
        replaced = true;
      }
      return { status: 200, body: '{"batchcomplete":true}' };
    },
    (cacheDir) => { lockPath = path.join(cacheDir, ".lock-testville"); },
    [photoCity]
  );
  try {
    assert.equal(fs.readFileSync(lockPath, "utf8"), "replacement");
  } finally {
    run.cleanup();
  }
});

test("fetch_meta: recent weather, pollen, and no-photo cache entries skip requests", async () => {
  const city = { ...photoCity, needPhoto: true, needWeather: true, needGooglePollen: true };
  const run = await runFetchMeta(
    () => ({ status: 500, body: "unexpected network request" }),
    (cacheDir) => {
      const now = new Date();
      const files = [
        [path.join(cacheDir, "images", "testville.none"), "none"],
        [path.join(cacheDir, "weather", "testville.json"), '{"tempC":20}'],
        [path.join(cacheDir, "pollen", "testville.json"), '{"data":null}'],
      ] as const;
      for (const [file, contents] of files) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, contents);
        fs.utimesSync(file, now, now);
      }
    },
    [city],
    "test-key"
  );
  try {
    assert.deepEqual(run.requests, []);
    assert.equal(fs.readFileSync(path.join(run.cacheDir, "images", "testville.none"), "utf8"), "none");
    assert.equal(fs.readFileSync(path.join(run.cacheDir, "weather", "testville.json"), "utf8"), '{"tempC":20}');
    assert.equal(fs.readFileSync(path.join(run.cacheDir, "pollen", "testville.json"), "utf8"), '{"data":null}');
  } finally {
    run.cleanup();
  }
});

test("fetch_meta: Google Pollen responses match the weather cache and formatter", async () => {
  const pollenCity = { ...photoCity, needPhoto: false, needWeather: false, needGooglePollen: true };
  const body = JSON.stringify({
    dailyInfo: [
      {
        pollenTypeInfo: [
          { displayName: "Tree", indexInfo: { value: 4, category: "High" }, inSeason: true },
          { displayName: "Grass", indexInfo: { value: 3 }, inSeason: true },
          { displayName: "Weed", indexInfo: { value: 1, category: "Very Low" }, inSeason: true },
          { code: "MISC", indexInfo: { value: 0 }, inSeason: false },
          { indexInfo: { value: 2, category: "Low" }, inSeason: true },
        ],
        plantInfo: [
          { displayName: "Alder", indexInfo: { value: 1, category: "Very Low" } },
          { displayName: "Birch", indexInfo: { value: 2, category: "Low" } },
          { displayName: "Oak", indexInfo: { value: 4, category: "High" } },
          { displayName: "Juniper", indexInfo: { value: 3, category: "Moderate" } },
          { displayName: "Ragweed", indexInfo: { value: 5, category: "Very High" } },
        ],
      },
    ],
  });
  const run = await runFetchMeta(() => ({ status: 200, body }), () => {}, [pollenCity], "test-key");
  try {
    assert.equal(run.requests.length, 1);
    const cacheFile = path.join(run.cacheDir, "pollen", "testville.json");
    const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    assert.deepEqual(cached.data, {
      types: [
        { name: "Tree", value: 4, category: "High", inSeason: true },
        { name: "Grass", value: 3, category: "", inSeason: true },
        { name: "Weed", value: 1, category: "Very Low", inSeason: true },
        { name: "MISC", value: 0, category: "", inSeason: false },
      ],
      plants: [
        { name: "Ragweed", value: 5, category: "Very High" },
        { name: "Oak", value: 4, category: "High" },
        { name: "Juniper", value: 3, category: "Moderate" },
      ],
    });

    const summary = weather.formatWeatherSummary({
      tempC: 20,
      weatherCode: 0,
      usAqi: 25,
      googlePollen: cached.data,
    }, "F");
    assert.equal(
      summary?.airLine,
      "AQI 25 (Good) · Pollen: Tree High · Grass Moderate · Weed Very Low · MISC None (Ragweed, Oak, Juniper)"
    );
  } finally {
    run.cleanup();
  }
});

test("fetch_meta: one forecast request caches today's range and the 7-day forecast", async () => {
  const city = { ...photoCity, needPhoto: false, needWeather: true, needGooglePollen: false };
  const forecast = JSON.stringify({
    current: { temperature_2m: 5, apparent_temperature: 3, weather_code: 2, relative_humidity_2m: 70, wind_speed_10m: 9 },
    daily: {
      time: ["2026-12-24", "2026-12-25"],
      weather_code: [2, 0],
      temperature_2m_max: [7, 16],
      temperature_2m_min: [1, 5],
    },
  });
  const run = await runFetchMeta(
    (url) => ({ status: 200, body: url.includes("api.open-meteo.com/v1/forecast") ? forecast : "{}" }),
    () => {},
    [city]
  );
  try {
    const forecastRequests = run.requests.filter((u) => u.includes("/v1/forecast"));
    assert.equal(forecastRequests.length, 1);
    assert.match(forecastRequests[0], /forecast_days=7/);
    assert.equal(run.requests.length, 2, "forecast plus air quality, nothing extra");
    const cached = JSON.parse(fs.readFileSync(path.join(run.cacheDir, "weather", "testville.json"), "utf8"));
    assert.equal(cached.highC, 7);
    assert.equal(cached.lowC, 1);
    assert.deepEqual(cached.daily, [
      { date: "2026-12-24", weatherCode: 2, highC: 7, lowC: 1 },
      { date: "2026-12-25", weatherCode: 0, highC: 16, lowC: 5 },
    ]);
  } finally {
    run.cleanup();
  }
});

test("fetch_meta: failed Google Pollen requests cache nothing; answered responses keep caching", async () => {
  const pollenCity = { ...photoCity, needPhoto: false, needGooglePollen: true };
  const offSeason = '{"dailyInfo":[{"pollenTypeInfo":[{"code":"GRASS","displayName":"Grass","inSeason":false}]}]}';
  const expired = '{"fetchedAt":1,"data":{"types":[{"name":"Grass","value":3,"category":"Moderate","inSeason":true}],"plants":[]}}';
  const cases: Array<{ name: string; status: number; body: string; seed?: string; cached: unknown }> = [
    { name: "HTTP 500", status: 500, body: "error", cached: null },
    { name: "malformed JSON", status: 200, body: "<html>not json</html>", cached: null },
    { name: "HTTP 500 keeps expired data", status: 500, body: "error", seed: expired, cached: JSON.parse(expired) },
    { name: "answered without types", status: 200, body: "{}", cached: { data: null } },
    {
      name: "off-season",
      status: 200,
      body: offSeason,
      cached: { data: { types: [{ name: "Grass", value: 0, category: "None", inSeason: false }], plants: [] } },
    },
  ];
  for (const c of cases) {
    const run = await runFetchMeta(
      () => ({ status: c.status, body: c.body }),
      (cacheDir) => {
        if (!c.seed) return;
        const file = path.join(cacheDir, "pollen", "testville.json");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, c.seed);
        fs.utimesSync(file, new Date(0), new Date(0));
      },
      [pollenCity],
      "test-key"
    );
    try {
      assert.equal(run.requests.length, 1, c.name);
      const file = path.join(run.cacheDir, "pollen", "testville.json");
      const cached = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
      if (cached && !c.seed) delete cached.fetchedAt;
      assert.deepEqual(cached, c.cached, c.name);
    } finally {
      run.cleanup();
    }
  }
});



test("clear_cache.sh removes cached data but preserves lock files and unrelated files", () => {
  const tmpCache = fs.mkdtempSync("/tmp/world-time-cache-test-");
  try {
    for (const sub of ["images", "weather", "pollen", "previews"]) {
      fs.mkdirSync(path.join(tmpCache, sub), { recursive: true });
      fs.writeFileSync(path.join(tmpCache, sub, "sample.txt"), "x");
    }
    fs.writeFileSync(path.join(tmpCache, ".schema_version"), "2");
    fs.writeFileSync(path.join(tmpCache, ".lock-sample"), "123");
    fs.writeFileSync(path.join(tmpCache, "keep.txt"), "keep");
    const out = execFileSync("./clear_cache.sh", [], {
      cwd: workflowDir,
      encoding: "utf8",
      env: { ...process.env, alfred_workflow_cache: tmpCache },
    });
    assert.equal(out, "Cleared cached photos, weather, and pollen\n");
    for (const sub of ["images", "weather", "pollen", "previews"]) {
      assert.equal(fs.existsSync(path.join(tmpCache, sub)), false);
    }
    assert.equal(fs.existsSync(path.join(tmpCache, ".schema_version")), false);
    assert.equal(fs.readFileSync(path.join(tmpCache, ".lock-sample"), "utf8"), "123");
    assert.equal(fs.readFileSync(path.join(tmpCache, "keep.txt"), "utf8"), "keep");
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});

test("clear_cache.sh reports a failure instead of claiming success", () => {
  const tmpCache = fs.mkdtempSync("/tmp/world-time-cache-fail-");
  const locked = path.join(tmpCache, "weather", "sub");
  fs.mkdirSync(locked, { recursive: true });
  fs.writeFileSync(path.join(locked, "f.json"), "{}");
  fs.chmodSync(locked, 0o500);
  fs.chmodSync(path.dirname(locked), 0o500);
  try {
    const out = execFileSync("./clear_cache.sh", [], {
      cwd: workflowDir,
      env: { ...process.env, alfred_workflow_cache: tmpCache },
      encoding: "utf8",
    });
    assert.equal(out, `Could not clear World Time cache in ${tmpCache}\n`);
  } finally {
    fs.chmodSync(path.dirname(locked), 0o700);
    fs.chmodSync(locked, 0o700);
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});

const travelingHomeConfig: WorldTimeConfig = {
  ...baseConfig,
  localTz: "America/New_York",
  homeLocation: "San Francisco",
  pinnedLocations: "Tokyo, Tokyo, San Francisco, London",
};

const travelingHomeCases: Array<{
  name: string;
  query: string;
  config?: WorldTimeConfig;
  expectedTitles: string[];
  localIndex: number;
  localSubtitle: string;
  homeSubtitle: string;
  rerun?: number;
}> = [
  {
    name: "offset",
    query: "+2h",
    expectedTitles: [
      "5:00 PM · New York",
      "2:00 PM · San Francisco",
      "7:00 AM (+1d) · Tokyo, Japan",
      "10:00 PM · London, United Kingdom",
    ],
    localIndex: 0,
    localSubtitle: "📍 Local · UTC -5",
    homeSubtitle: "🏠 Home · UTC -8 · 3h behind local",
    rerun: 10,
  },
  {
    name: "implicit diff",
    query: "diff paris",
    expectedTitles: [
      "Paris is 6h ahead of New York",
      "9:00 PM · Paris, France",
      "3:00 PM · New York",
      "12:00 PM · San Francisco",
    ],
    localIndex: 2,
    localSubtitle: "📍 Local · UTC -5",
    homeSubtitle: "🏠 Home · UTC -8 · 3h behind local",
    rerun: 10,
  },
  {
    name: "source-only conversion",
    query: "5pm chennai",
    config: {
      ...travelingHomeConfig,
      pinnedLocations: "Tokyo, Tokyo, New York, Chennai, San Francisco, London",
    },
    expectedTitles: [
      "5:00 PM Chennai → 6:30 AM New York",
      "6:30 AM · New York",
      "3:30 AM · San Francisco",
      "5:00 PM · Chennai, India",
      "8:30 PM · Tokyo, Japan",
      "11:30 AM · London, United Kingdom",
    ],
    localIndex: 1,
    localSubtitle: "📍 Local · UTC -5 · Jan 16, 2026",
    homeSubtitle: "🏠 Home · UTC -8 · 3h behind local · Jan 16, 2026",
  },
  {
    name: "remote-to-remote conversion",
    query: "5pm london in tokyo",
    expectedTitles: [
      "5:00 PM London → 2:00 AM (+1d) Tokyo",
      "2:00 AM (+1d) · Tokyo, Japan",
      "2:00 AM (+1d) · Nishi-Tokyo-shi, Japan",
      "12:00 PM · New York",
      "9:00 AM · San Francisco",
    ],
    localIndex: 3,
    localSubtitle: "📍 Local · UTC -5",
    homeSubtitle: "🏠 Home · UTC -8 · 3h behind local",
  },
  {
    name: "bare-time conversion",
    query: "5pm",
    expectedTitles: [
      "5:00 PM · New York",
      "2:00 PM · San Francisco",
      "7:00 AM (+1d) · Tokyo, Japan",
      "10:00 PM · London, United Kingdom",
    ],
    localIndex: 0,
    localSubtitle: "📍 Local · UTC -5",
    homeSubtitle: "🏠 Home · UTC -8 · 3h behind local",
  },
  {
    name: "instant",
    query: "2026-03-15T14:30:00Z",
    config: {
      ...travelingHomeConfig,
      pinnedLocations: "UTC, New York, Tokyo, San Francisco, London",
    },
    expectedTitles: [
      "10:30 AM · New York",
      "7:30 AM · San Francisco",
      "2:30 PM · UTC",
      "11:30 PM · Tokyo, Japan",
      "2:30 PM · London, United Kingdom",
    ],
    localIndex: 0,
    localSubtitle: "📍 Local · UTC -4 · Mar 15, 2026",
    homeSubtitle: "🏠 Home · UTC -7 · 3h behind local · Mar 15, 2026",
  },
];

for (const scenario of travelingHomeCases) {
  test(`alfred: traveling ${scenario.name} shows Local then Home`, () => {
    const res = alfred.evaluateQuery(
      scenario.query,
      WINTER_NOW,
      scenario.config ?? travelingHomeConfig,
      placeIndex,
      deps
    );
    assert.deepEqual(res.items.map((item) => item.title), scenario.expectedTitles);
    assert.equal(res.items[scenario.localIndex].subtitle, scenario.localSubtitle);
    assert.equal(
      res.items[scenario.localIndex + 1].subtitle,
      scenario.homeSubtitle
    );
    assert.equal(res.rerun, scenario.rerun);
  });
}

test("place cache keys preserve full identity, including coordinates and long labels", () => {
  const place: Place = { label: "Ōtsu, Japan", countryCode: "JP", countryName: "Japan", tz: "Asia/Tokyo", lat: 35, lon: 135 };
  const variants = [
    { ...place, label: "Tsu, Japan" },
    { ...place, lat: 36 },
    { ...place, lon: 136 },
    { ...place, countryCode: "XX" },
    { ...place, countryName: "Other" },
    { ...place, tz: "Asia/Seoul" },
    { ...place, label: "a".repeat(100) + "1" },
    { ...place, label: "a".repeat(100) + "2" },
  ];
  const keys = [place, ...variants].map(places.placeCacheKey);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.every((key) => /^[a-z0-9-]{1,80}$/.test(key)));
  assert.equal(places.placeCacheKey(place), keys[0]);
});

test("e2e JXA: colliding city names keep separate previews and cached metadata", () => {
  const cacheDir = fs.mkdtempSync("/tmp/world-time-city-identity-");
  try {
    const env = { ...process.env, fetch_city_extras: "0", temp_unit: "F", alfred_workflow_cache: cacheDir };
    const run = (query: string) => JSON.parse(execFileSync("./world_time.js", [query], { cwd: workflowDir, encoding: "utf8", env })) as AlfredResponse;
    const otsu = run("in otsu").items.find((item) => item.title.includes("Ōtsu"));
    const tsu = run("in tsu").items.find((item) => item.title.includes("Tsu"));
    assert.ok(otsu?.quicklookurl && tsu?.quicklookurl);
    assert.notEqual(otsu.quicklookurl, tsu.quicklookurl);
    assert.match(fs.readFileSync(fileURLToPath(otsu.quicklookurl), "utf8"), /Ōtsu/);
    assert.match(fs.readFileSync(fileURLToPath(tsu.quicklookurl), "utf8"), /Tsu/);
    const weatherDir = path.join(cacheDir, "weather");
    fs.mkdirSync(weatherDir, { recursive: true });
    for (const [url, tempC] of [[otsu.quicklookurl, 11], [tsu.quicklookurl, 29]] as const) {
      const slug = path.basename(fileURLToPath(url), ".html");
      fs.writeFileSync(path.join(weatherDir, `${slug}.json`), JSON.stringify({ tempC, weatherCode: 0 }));
    }
    const otsuAgain = run("in otsu").items.find((item) => item.title.includes("Ōtsu"));
    const tsuAgain = run("in tsu").items.find((item) => item.title.includes("Tsu"));
    assert.ok(otsuAgain?.quicklookurl && tsuAgain?.quicklookurl);
    assert.match(fs.readFileSync(fileURLToPath(otsuAgain.quicklookurl), "utf8"), /52°F/);
    assert.match(fs.readFileSync(fileURLToPath(tsuAgain.quicklookurl), "utf8"), /84°F/);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});


test("e2e JXA: ./world_time.js runs via macOS osascript and returns valid Alfred JSON", () => {
  const queries = ["", "in chennai", "in india", "in beijing", "5pm ldn in sf", "diff paris"];
  for (const q of queries) {
    const out = execFileSync("./world_time.js", q ? [q] : [], {
      cwd: workflowDir,
      encoding: "utf8",
      env: { ...process.env, fetch_city_extras: "0" },
    });
    const parsed = JSON.parse(out) as AlfredResponse;
    assert.ok(Array.isArray(parsed.items), `items array missing for query: ${q}`);
    assert.ok(parsed.items.length > 0, `no items returned for query: ${q}`);
    assert.ok(parsed.items[0].title, `missing title for query: ${q}`);
    if (q !== "diff paris") {
      const ql = parsed.items[0].quicklookurl;
      assert.ok(ql && ql.startsWith("file://"), `missing quicklookurl for query: ${q}`);
      assert.ok(fs.existsSync(fileURLToPath(ql)), `preview HTML file missing for query: ${q}`);
    }
  }
});

test("e2e JXA: preview write failure keeps the clock item and omits Quick Look", () => {
  const tmp = fs.mkdtempSync("/tmp/world-time-preview-failure-");
  const cachePath = path.join(tmp, "not-a-directory");
  fs.writeFileSync(cachePath, "not a directory");
  try {
    const out = execFileSync("./world_time.js", ["in chennai"], {
      cwd: workflowDir,
      encoding: "utf8",
      env: {
        ...process.env,
        fetch_city_extras: "0",
        alfred_workflow_cache: cachePath,
      },
    });
    const parsed = JSON.parse(out) as AlfredResponse;
    assert.ok(parsed.items.length > 0);
    assert.equal(parsed.items[0].valid, true);
    assert.equal(parsed.items[0].quicklookurl, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("e2e JXA: an unreadable schema marker resets weather and pollen caches", () => {
  const tmp = fs.mkdtempSync("/tmp/world-time-schema-reset-");
  const cacheDir = path.join(tmp, "cache");
  const weatherDir = path.join(cacheDir, "weather");
  const pollenDir = path.join(cacheDir, "pollen");
  const imagesDir = path.join(cacheDir, "images");
  const marker = path.join(cacheDir, ".schema_version");
  const staleWeather = path.join(weatherDir, "old.json");
  const stalePollen = path.join(pollenDir, "old.json");
  const image = path.join(imagesDir, "keep.jpg");
  fs.mkdirSync(weatherDir, { recursive: true });
  fs.mkdirSync(pollenDir, { recursive: true });
  fs.mkdirSync(imagesDir, { recursive: true });
  fs.writeFileSync(marker, Buffer.from([0xff]));
  fs.writeFileSync(staleWeather, "stale weather");
  fs.writeFileSync(stalePollen, "stale pollen");
  fs.writeFileSync(image, "cached image");
  try {
    const out = execFileSync("./world_time.js", ["in chennai"], {
      cwd: workflowDir,
      encoding: "utf8",
      env: {
        ...process.env,
        fetch_city_extras: "0",
        alfred_workflow_cache: cacheDir,
      },
    });
    const parsed = JSON.parse(out) as AlfredResponse;
    assert.ok(parsed.items[0].valid);
    assert.equal(fs.readFileSync(marker, "utf8"), "2");
    assert.equal(fs.existsSync(staleWeather), false);
    assert.equal(fs.existsSync(stalePollen), false);
    assert.equal(fs.readFileSync(image, "utf8"), "cached image");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("e2e JXA: foreground reads cached weather and Google pollen", () => {
  const cacheDir = fs.mkdtempSync("/tmp/world-time-cached-meta-");
  const chennai = placeIndex.resolvePlace("chennai");
  assert.ok(chennai);
  const slug = places.placeCacheKey(chennai);
  const weatherFile = path.join(cacheDir, "weather", `${slug}.json`);
  const pollenFile = path.join(cacheDir, "pollen", `${slug}.json`);
  fs.mkdirSync(path.dirname(weatherFile), { recursive: true });
  fs.mkdirSync(path.dirname(pollenFile), { recursive: true });
  fs.writeFileSync(path.join(cacheDir, ".schema_version"), "2");
  fs.writeFileSync(weatherFile, JSON.stringify({ tempC: 20, weatherCode: 0, highC: 23, lowC: 17 }));
  fs.writeFileSync(pollenFile, JSON.stringify({
    fetchedAt: Date.now(),
    data: { types: [{ name: "Grass", value: 3, category: "Moderate" }], plants: [] },
  }));
  try {
    const out = execFileSync("./world_time.js", ["in chennai"], {
      cwd: workflowDir,
      encoding: "utf8",
      env: {
        ...process.env,
        fetch_city_extras: "0",
        google_pollen_api_key: "test-key",
        alfred_workflow_cache: cacheDir,
      },
    });
    const parsed = JSON.parse(out) as AlfredResponse;
    const quicklookUrl = parsed.items[0].quicklookurl;
    assert.ok(quicklookUrl);
    const previewPath = fileURLToPath(quicklookUrl);
    assert.match(fs.readFileSync(previewPath, "utf8"), /Pollen: Grass Moderate/);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("fetch_meta: rejects a path-escaping city slug before writing a local photo", async () => {
  const city = {
    ...photoCity,
    slug: "../../victim",
    customPhoto: "",
    needWeather: false,
    needGooglePollen: false,
  };
  let victimPath = "";
  const run = await runFetchMeta(
    () => ({ status: 500, body: "unexpected network request" }),
    (cacheDir) => {
      const sourcePath = path.join(cacheDir, "source.jpg");
      victimPath = path.join(path.dirname(cacheDir), "victim.jpg");
      fs.writeFileSync(sourcePath, "local photo");
      fs.writeFileSync(victimPath, "keep existing file");
      city.customPhoto = `file://${sourcePath}`;
    },
    [city]
  );
  try {
    assert.equal(fs.readFileSync(victimPath, "utf8"), "keep existing file");
    assert.deepEqual(run.requests, []);
  } finally {
    run.cleanup();
  }
});

test("fetch_meta: skips IPC records with malformed fields before filesystem or network work", async () => {
  const valid = {
    ...photoCity,
    customPhoto: null,
    needWeather: false,
    needGooglePollen: false,
  };
  const malformedPhotoFlag = { ...valid, needPhoto: "false" };
  const malformed: Array<{ name: string; city: Record<string, unknown> }> = [
    { name: "array record", city: [] as unknown as Record<string, unknown> },
    { name: "empty slug", city: { ...valid, slug: "" } },
    { name: "unsafe slug", city: { ...valid, slug: "bad/slug" } },
    { name: "oversized slug", city: { ...valid, slug: "a".repeat(81) } },
    { name: "empty city", city: { ...valid, city: "" } },
    { name: "non-string city", city: { ...valid, city: 42 } },
    { name: "non-string country", city: { ...valid, country: 42 } },
    { name: "non-number latitude", city: { ...valid, lat: "10" } },
    { name: "out-of-range latitude", city: { ...valid, lat: 91 } },
    { name: "non-number longitude", city: { ...valid, lon: "20" } },
    { name: "out-of-range longitude", city: { ...valid, lon: 181 } },
    { name: "non-string custom photo", city: { ...valid, customPhoto: 42, needPhoto: false } },
    { name: "missing custom photo", city: { ...valid, customPhoto: undefined } },
    { name: "non-boolean photo flag", city: malformedPhotoFlag },
    { name: "non-boolean weather flag", city: { ...valid, needWeather: 1 } },
    { name: "non-boolean pollen flag", city: { ...valid, needGooglePollen: "false" } },
    { name: "null record", city: null as unknown as Record<string, unknown> },
  ];
  const observations: Array<Record<string, unknown>> = [];
  for (const c of malformed) {
    try {
      const run = await runFetchMeta(
        () => ({ status: 500, body: "unexpected network request" }),
        () => {},
        [c.city]
      );
      try {
        observations.push({
          name: c.name,
          workerFailed: false,
          requests: run.requests.length,
          cacheEntries: fs.readdirSync(run.cacheDir).sort(),
          imageFiles: fs.readdirSync(path.join(run.cacheDir, "images")),
        });
      } finally {
        run.cleanup();
      }
    } catch (_) {
      observations.push({ name: c.name, workerFailed: true });
    }
  }
  assert.deepEqual(
    observations,
    malformed.map((c) => ({ name: c.name, workerFailed: false, requests: 0, cacheEntries: ["images"], imageFiles: [] }))
  );

  const following = await runFetchMeta(
    () => ({ status: 200, body: '{"batchcomplete":true}' }),
    () => {},
    [malformedPhotoFlag, { ...valid, slug: "following" }]
  );
  try {
    assert.equal(following.requests.length, 5);
    assert.deepEqual(fs.readdirSync(path.join(following.cacheDir, "images")), ["following.none"]);
  } finally {
    following.cleanup();
  }

  const partialCoords = await runFetchMeta(
    () => ({ status: 200, body: '{"batchcomplete":true}' }),
    () => {},
    [{ ...valid, slug: "partial-coords", lat: null }]
  );
  try {
    assert.equal(partialCoords.requests.length, 4);
    assert.deepEqual(fs.readdirSync(path.join(partialCoords.cacheDir, "images")), ["partial-coords.none"]);
  } finally {
    partialCoords.cleanup();
  }

  const firstEight = [
    malformedPhotoFlag,
    ...Array.from({ length: 7 }, (_, i) => ({ ...valid, slug: `valid-${i}`, needPhoto: false })),
    { ...valid, slug: "ninth", needPhoto: true },
  ];
  const noBackfill = await runFetchMeta(
    () => ({ status: 200, body: '{"batchcomplete":true}' }),
    () => {},
    firstEight
  );
  try {
    assert.deepEqual(noBackfill.requests, []);
    assert.deepEqual(fs.readdirSync(path.join(noBackfill.cacheDir, "images")), []);
  } finally {
    noBackfill.cleanup();
  }
});

test("parser: parses countdown, elapsed, between, and left-in-period queries", () => {
  assert.deepEqual(parser.parseQuery("until Dec 25"), {
    kind: "countdown",
    mode: "until",
    target: { kind: "absolute", year: null, month: 12, day: 25 },
    unit: null,
  });
  assert.deepEqual(parser.parseQuery("how many days until Dec 25th"), {
    kind: "countdown",
    mode: "until",
    target: { kind: "absolute", year: null, month: 12, day: 25 },
    unit: "days",
  });
  assert.deepEqual(parser.parseQuery("weeks until 2027-01-01"), {
    kind: "countdown",
    mode: "until",
    target: { kind: "absolute", year: 2027, month: 1, day: 1 },
    unit: "weeks",
  });
  assert.deepEqual(parser.parseQuery("countdown to 31st Mar"), {
    kind: "countdown",
    mode: "until",
    target: { kind: "absolute", year: null, month: 3, day: 31 },
    unit: null,
  });
  assert.deepEqual(parser.parseQuery("days since 2025-06-15"), {
    kind: "countdown",
    mode: "since",
    target: { kind: "absolute", year: 2025, month: 6, day: 15 },
    unit: "days",
  });
  assert.deepEqual(parser.parseQuery("days between Jan 1 and Jul 4"), {
    kind: "countdown",
    mode: "between",
    from: { kind: "absolute", year: null, month: 1, day: 1 },
    to: { kind: "absolute", year: null, month: 7, day: 4 },
    unit: "days",
  });
  assert.deepEqual(parser.parseQuery("days left in this month"), {
    kind: "countdown",
    mode: "left",
    period: "month",
    unit: "days",
  });
  assert.deepEqual(parser.parseQuery("hours left in today"), {
    kind: "countdown",
    mode: "left",
    period: "today",
    unit: "hours",
  });
});

test("alfred: calendar countdown 'until' rolls implicit year forward and computes weeks & weekdays", () => {
  // Monday, Dec 7, 2026 at 09:00 PST (17:00 UTC)
  const dec7 = new Date("2026-12-07T17:00:00Z");

  const xmas = alfred.evaluateQuery("days until Dec 25", dec7, baseConfig, placeIndex, deps);
  assert.equal(xmas.rerun, undefined);
  assert.equal(xmas.items.length, 1);
  assert.equal(xmas.items[0].title, "18 days until Dec 25, 2026");
  assert.equal(xmas.items[0].subtitle, "2 weeks, 4 days · 14 weekdays · Fri, Dec 25, 2026");
  assert.equal(xmas.items[0].arg, "18 days");
  assert.equal(xmas.items[0].mods?.alt?.arg, "2026-12-25");
  assert.equal(xmas.items[0].mods?.ctrl?.arg, "18");

  // Implicit past month/day rolls forward to 2027
  const mar31 = alfred.evaluateQuery("until Mar 31", dec7, baseConfig, placeIndex, deps);
  assert.equal(mar31.items[0].title, "114 days until Mar 31, 2027");
  assert.equal(mar31.items[0].mods?.alt?.arg, "2027-03-31");

  // Weeks unit formatting
  const weeksXmas = alfred.evaluateQuery("weeks until Dec 25", dec7, baseConfig, placeIndex, deps);
  assert.equal(weeksXmas.items[0].title, "2 weeks, 4 days until Dec 25, 2026");
  assert.equal(weeksXmas.items[0].arg, "2 weeks, 4 days");

  // Explicit past date reports "ago"
  const past = alfred.evaluateQuery("until 2026-12-01", dec7, baseConfig, placeIndex, deps);
  assert.equal(past.items[0].title, "6 days ago · Dec 1, 2026");

  // Same day
  const same = alfred.evaluateQuery("until Dec 7", dec7, baseConfig, placeIndex, deps);
  assert.equal(same.items[0].title, "Today · Mon, Dec 7, 2026");
});

test("alfred: calendar 'since' rolls implicit year backward and 'between' computes exact spans", () => {
  const dec7 = new Date("2026-12-07T17:00:00Z");

  // Dec 25 hasn't happened yet in 2026 -> rolls back to 2025-12-25
  const sinceXmas = alfred.evaluateQuery("days since Dec 25", dec7, baseConfig, placeIndex, deps);
  assert.equal(sinceXmas.items[0].title, "347 days since Dec 25, 2025");
  assert.equal(sinceXmas.items[0].mods?.alt?.arg, "2025-12-25");

  // Exact span within year
  const span = alfred.evaluateQuery("days between Jan 1 and Jul 4", dec7, baseConfig, placeIndex, deps);
  assert.equal(span.items[0].title, "184 days between Jan 1, 2026 and Jul 4, 2026");
  assert.equal(span.items[0].subtitle, "6 months, 3 days · 26 weeks, 2 days · 131 weekdays");
  assert.equal(span.items[0].mods?.alt?.arg, "2026-01-01..2026-07-04");

  // Months unit formatting
  const monthsSpan = alfred.evaluateQuery(
    "months between 2026-01-01 and 2026-07-04",
    dec7,
    baseConfig,
    placeIndex,
    deps
  );
  assert.equal(monthsSpan.items[0].title, "6 months, 3 days between Jan 1, 2026 and Jul 4, 2026");

  // Year rollover on implicit "to" date earlier than "from"
  const wrap = alfred.evaluateQuery("between Nov 15 and Jan 10", dec7, baseConfig, placeIndex, deps);
  assert.equal(wrap.items[0].title, "56 days between Nov 15, 2026 and Jan 10, 2027");
});

test("alfred: 'left in' computes remaining days in week/month/year and live hours left in today", () => {
  // Monday, Dec 7, 2026 at 09:00 PST (15 hours left until midnight)
  const dec7 = new Date("2026-12-07T17:00:00Z");

  const todayLeft = alfred.evaluateQuery("hours left in today", dec7, baseConfig, placeIndex, deps);
  assert.equal(todayLeft.rerun, 10);
  assert.equal(todayLeft.items[0].title, "15 hours left in today");
  assert.equal(todayLeft.items[0].arg, "15 hours");
  assert.equal(todayLeft.items[0].mods?.ctrl?.arg, "900");

  const monthLeft = alfred.evaluateQuery("days left in this month", dec7, baseConfig, placeIndex, deps);
  assert.equal(monthLeft.rerun, undefined);
  assert.equal(monthLeft.items[0].title, "24 days left in Dec 2026");
  assert.equal(monthLeft.items[0].mods?.alt?.arg, "2026-12-31");

  const yearLeft = alfred.evaluateQuery("days left in year", dec7, baseConfig, placeIndex, deps);
  assert.equal(yearLeft.items[0].title, "24 days left in 2026");

  const weekLeft = alfred.evaluateQuery("days left in this week", dec7, baseConfig, placeIndex, deps);
  assert.equal(weekLeft.items[0].title, "6 days left in this week");
});

test("alfred: invalid calendar date (Feb 30) returns non-valid error item", () => {
  const dec7 = new Date("2026-12-07T17:00:00Z");
  const bad = alfred.evaluateQuery("until Feb 30", dec7, baseConfig, placeIndex, deps);
  assert.equal(bad.items.length, 1);
  assert.equal(bad.items[0].valid, false);
  assert.match(bad.items[0].title, /Invalid calendar date/);
});

test("e2e JXA: countdown query runs via macOS osascript and returns valid Alfred JSON", () => {
  const stdout = execFileSync(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "./world_time.js", "days between 2026-01-01 and 2026-12-31"],
    {
      cwd: workflowDir,
      encoding: "utf8",
      env: { ...process.env, fetch_city_extras: "0" },
    }
  );
  const parsed = JSON.parse(stdout) as AlfredResponse;
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].title, "364 days between Jan 1, 2026 and Dec 31, 2026");
  assert.equal(parsed.items[0].arg, "364 days");
});

// Wednesday, Dec 9, 2026 at 09:00 PST
const DEC9 = new Date("2026-12-09T17:00:00Z");

test("parser: natural date-math aliases, next <weekday>, standalone dates, and help", () => {
  const fromNow = (days: number, ms: number, toQuery: string | null) => ({
    kind: "moment",
    dateSpec: null,
    time: null,
    fromQuery: null,
    toQuery,
    shift: { months: 0, days, ms, count: 1 },
  });
  assert.deepEqual(parser.parseQuery("2 days from now"), fromNow(2, 0, null));
  assert.deepEqual(parser.parseQuery("30 days from now"), fromNow(30, 0, null));
  assert.deepEqual(parser.parseQuery("2 weeks from now in tokyo"), fromNow(14, 0, "tokyo"));
  assert.deepEqual(parser.parseQuery("in 3 hours from now"), fromNow(0, 3 * 3600000, null));

  const monthLeft = { kind: "countdown", mode: "left", period: "month", unit: "days" };
  for (const q of [
    "days left till end of the month",
    "days left until end of month",
    "days left this month",
    "days until end of month",
    "days till the end of this month",
    "days remaining in the month",
    "how many days left this month",
  ]) {
    assert.deepEqual(parser.parseQuery(q), monthLeft, q);
  }
  assert.deepEqual(parser.parseQuery("end of month"), { ...monthLeft, unit: null });
  assert.deepEqual(parser.parseQuery("end of the year"), { kind: "countdown", mode: "left", period: "year", unit: null });
  assert.deepEqual(parser.parseQuery("days left this week"), { kind: "countdown", mode: "left", period: "week", unit: "days" });
  assert.deepEqual(parser.parseQuery("hours until end of day"), { kind: "countdown", mode: "left", period: "today", unit: "hours" });
  // Existing forms are unchanged
  assert.deepEqual(parser.parseQuery("days left in month"), monthLeft);

  const friday = { kind: "weekday", weekday: 5, which: "next" };
  assert.deepEqual(parser.parseQuery("next friday"), { kind: "date", dateSpec: friday });
  assert.deepEqual(parser.parseQuery("until next fri"), { kind: "countdown", mode: "until", target: friday, unit: null });
  assert.deepEqual(parser.parseQuery("9am next friday in ldn"), {
    kind: "moment",
    dateSpec: friday,
    time: { hour: 9, minute: 0, second: 0 },
    fromQuery: null,
    toQuery: "ldn",
    shift: { months: 0, days: 0, ms: 0, count: 0 },
  });
  // "next" followed by a non-weekday stays a place query
  assert.deepEqual(parser.parseQuery("next door"), { kind: "place", placeQuery: "next door" });

  const dec22 = { kind: "date", dateSpec: { kind: "absolute", year: 2026, month: 12, day: 22 } };
  for (const q of ["12/22/2026", "12/22/26", "2026-12-22", "Dec 22 2026", "December 22nd, 2026", "22 Dec 2026"]) {
    assert.deepEqual(parser.parseQuery(q), dec22, q);
  }
  // Day-first slash dates are accepted only when the first number cannot be a month
  assert.deepEqual(parser.parseQuery("22/12/2026"), dec22);
  assert.deepEqual(parser.parseQuery("03/04/2026"), {
    kind: "date",
    dateSpec: { kind: "absolute", year: 2026, month: 3, day: 4 },
  });
  assert.deepEqual(parser.parseQuery("tomorrow"), { kind: "date", dateSpec: { kind: "relative", dayOffset: 1 } });
  assert.deepEqual(parser.parseQuery("until 12/25"), {
    kind: "countdown",
    mode: "until",
    target: { kind: "absolute", year: null, month: 12, day: 25 },
    unit: null,
  });

  for (const q of ["?", "??", "help", "HELP", "tips"]) {
    assert.deepEqual(parser.parseQuery(q), { kind: "help" }, q);
  }
});

test("alfred: '<dur> from now' and period-end aliases render like their canonical forms", () => {
  const fromNow = alfred.evaluateQuery("2 days from now", DEC9, baseConfig, placeIndex, deps);
  const inDur = alfred.evaluateQuery("in 2 days", DEC9, baseConfig, placeIndex, deps);
  assert.deepEqual(fromNow, inDur);
  assert.equal(fromNow.items[0].subtitle, "🏠 Local · UTC -8 · Dec 11, 2026");

  const canonical = alfred.evaluateQuery("days left in month", DEC9, baseConfig, placeIndex, deps);
  assert.equal(canonical.items[0].title, "22 days left in Dec 2026");
  for (const q of ["days left till end of the month", "days left this month", "days until end of month"]) {
    assert.deepEqual(alfred.evaluateQuery(q, DEC9, baseConfig, placeIndex, deps), canonical, q);
  }
  assert.equal(
    alfred.evaluateQuery("end of year", DEC9, baseConfig, placeIndex, deps).items[0].title,
    "22 days left in 2026"
  );
  assert.equal(
    alfred.evaluateQuery("end of week", DEC9, baseConfig, placeIndex, deps).items[0].title,
    "4 days left in this week"
  );
});

test("alfred: 'next <weekday>' resolves to the next occurrence strictly after today", () => {
  // Today is Wednesday, Dec 9, 2026
  const fri = alfred.evaluateQuery("until next friday", DEC9, baseConfig, placeIndex, deps);
  assert.equal(fri.items[0].title, "2 days until Dec 11, 2026");
  const wed = alfred.evaluateQuery("until next wednesday", DEC9, baseConfig, placeIndex, deps);
  assert.equal(wed.items[0].title, "7 days until Dec 16, 2026");
  const conv = alfred.evaluateQuery("5pm next friday in tokyo", DEC9, baseConfig, placeIndex, deps);
  assert.equal(conv.items[0].title, "5:00 PM Los Angeles → 10:00 AM (+1d) Tokyo");
  assert.match(conv.items[0].subtitle, /Fri, Dec 11/);
});

test("alfred: standalone date returns copyable format rows", () => {
  const expected = [
    "Tuesday, December 22, 2026",
    "2026-12-22",
    "12/22/2026",
    "22/12/2026",
    "20261222",
    "In 13 days",
    "Week 52 · Day 356 of 365",
    "Tue, 22 Dec 2026 00:00:00 -0800",
    String(Date.UTC(2026, 11, 22, 8) / 1000),
  ];
  for (const q of ["12/22/2026", "2026-12-22", "Dec 22 2026", "22 Dec 2026"]) {
    const res = alfred.evaluateQuery(q, DEC9, baseConfig, placeIndex, deps);
    assert.deepEqual(res.items.map((i) => i.title), expected, q);
    assert.equal(res.rerun, undefined, q);
    assert.ok(res.items.every((i) => i.valid && i.arg && i.text?.copy === i.arg), q);
  }

  const res = alfred.evaluateQuery("12/22/2026", DEC9, baseConfig, placeIndex, deps);
  const relRow = res.items[5];
  assert.equal(relRow.arg, "13");
  assert.equal(relRow.subtitle, "1 week, 6 days · 9 weekdays · ↩ copies day count (13)");
  assert.equal(res.items[6].arg, "2026-W52-2");
  assert.equal(res.items[0].text?.largetype, "Tuesday, December 22, 2026\nIn 13 days\nWeek 52 · Day 356 of 365");

  const past = alfred.evaluateQuery("Jan 1 2026", DEC9, baseConfig, placeIndex, deps);
  assert.equal(past.items[5].title, "342 days ago");
  assert.equal(past.items[5].arg, "-342");
  // ISO week-year differs from the calendar year on Jan 1, 2027 (Friday -> 2026-W53)
  const jan1 = alfred.evaluateQuery("2027-01-01", DEC9, baseConfig, placeIndex, deps);
  assert.equal(jan1.items[6].arg, "2026-W53-5");
  assert.equal(
    alfred.evaluateQuery("tomorrow", DEC9, baseConfig, placeIndex, deps).items[5].title,
    "Tomorrow"
  );

  const bad = alfred.evaluateQuery("2/30/2026", DEC9, baseConfig, placeIndex, deps);
  assert.equal(bad.items.length, 1);
  assert.match(bad.items[0].title, /Invalid calendar date/);
});

test("alfred: standalone dates do not shadow existing date queries", () => {
  assert.equal(
    alfred.evaluateQuery("until Dec 25", DEC9, baseConfig, placeIndex, deps).items[0].title,
    "16 days until Dec 25, 2026"
  );
  assert.equal(
    alfred.evaluateQuery("since Jan 1", DEC9, baseConfig, placeIndex, deps).items[0].title,
    "342 days since Jan 1, 2026"
  );
  assert.equal(
    alfred.evaluateQuery("days between 12/1/2026 and 12/22/2026", DEC9, baseConfig, placeIndex, deps).items[0].title,
    "21 days between Dec 1, 2026 and Dec 22, 2026"
  );
  assert.equal(
    alfred.evaluateQuery("5pm Dec 22 2026 in tokyo", DEC9, baseConfig, placeIndex, deps).items[0].title,
    "5:00 PM Los Angeles → 10:00 AM (+1d) Tokyo"
  );
  assert.equal(
    alfred.evaluateQuery("9am 12/22/2026 ldn in sf", DEC9, baseConfig, placeIndex, deps).items[0].title,
    "9:00 AM London → 1:00 AM San Francisco"
  );
  assert.equal(parser.parseQuery("1700000000").kind, "instant");
});

test("alfred: 'now ?' and 'now help' show the grammar and a ladder of live examples", () => {
  for (const q of ["?", "help"]) {
    const res = alfred.evaluateQuery(q, DEC9, baseConfig, placeIndex, deps);
    assert.equal(res.rerun, undefined);
    assert.equal(res.items[0].title, "now ‹date› ‹time› ‹place› ± ‹duration› in ‹place›");
    assert.deepEqual(
      res.items.slice(1).map((i) => i.title),
      alfred.GRAMMAR_LADDER.map((rung) => rung.shape)
    );
    assert.ok(res.items.every((i) => i.valid === false && typeof i.autocomplete === "string" && i.autocomplete));
    assert.match(res.items[0].text?.largetype ?? "", /^WORLD TIME/);
  }

  // Each rung previews its first example live
  const help = alfred.evaluateQuery("help", DEC9, baseConfig, placeIndex, deps);
  assert.equal(
    help.items.find((i) => i.autocomplete === "jan 1 +20 days")?.subtitle,
    "jan 1 +20 days → Wednesday, January 21, 2026 · 20 days after jan 1 · jan 1 +20d in tokyo · ⇥ try"
  );

  // Every example must itself be a working query
  for (const rung of alfred.GRAMMAR_LADDER) {
    for (const example of rung.examples) {
      const res = alfred.evaluateQuery(example, DEC9, baseConfig, placeIndex, deps);
      assert.ok(res.items.length > 0 && res.items[0].valid, `example should work: ${example}`);
    }
  }
});

test("alfred: partial numeric query 'now 2' suggests working completions instead of a dead end", () => {
  const res = alfred.evaluateQuery("2", DEC9, baseConfig, placeIndex, deps);
  const titles = res.items.map((i) => i.title);
  assert.deepEqual(titles.slice(0, 5), [
    "2 days from now",
    "2 weeks from now",
    "2 hours ago",
    "2pm in Tokyo",
    "in 2 hours in London",
  ]);
  assert.deepEqual(titles.slice(5), ["now ‹date› ‹time› ‹place› ± ‹duration› in ‹place›"]);
  assert.ok(!titles.some((t) => /No place called/.test(t)));
  assert.equal(res.items[0].autocomplete, "2 days from now");
  assert.equal(res.items[0].subtitle, "→ Dec 11, 2026 (Fri) - 9:00 AM · Los Angeles · ⇥ to use");
  assert.equal(res.items[3].subtitle, "→ 2:00 PM Los Angeles → 7:00 AM (+1d) Tokyo · ⇥ to use");
  assert.ok(res.items.every((i) => i.valid === false));

  // Suggestions narrow as the user keeps typing ("2 w" is already a full query: 2 weeks from now)
  const narrowed = alfred.evaluateQuery("2 we", DEC9, baseConfig, placeIndex, deps);
  assert.equal(narrowed.items[0].title, "2 weeks from now");
  assert.equal(narrowed.items[1].title, "now ‹date› ‹time› ‹place› ± ‹duration› in ‹place›");

  // No 13pm suggestion
  const big = alfred.evaluateQuery("13", DEC9, baseConfig, placeIndex, deps);
  assert.ok(!big.items.some((i) => /pm in Tokyo/.test(i.title)));
});

test("fetch_meta: runs weather, air quality, pollen, and photo search concurrently across cities", async () => {
  const cities = [
    { ...photoCity, slug: "city-a", city: "CityA", needPhoto: true, needWeather: true, needGooglePollen: true },
    { ...photoCity, slug: "city-b", city: "CityB", needPhoto: true, needWeather: true, needGooglePollen: true },
  ];
  const forecast = JSON.stringify({
    current: { temperature_2m: 20, apparent_temperature: 19, weather_code: 0, relative_humidity_2m: 50, wind_speed_10m: 5 },
    daily: { time: ["2026-12-27"], weather_code: [0], temperature_2m_max: [24], temperature_2m_min: [14] },
  });
  const aq = JSON.stringify({ current: { us_aqi: 25 } });
  const pollen = JSON.stringify({
    dailyInfo: [{ pollenTypeInfo: [{ displayName: "Grass", indexInfo: { value: 2, category: "Low" }, inSeason: true }] }],
  });
  const run = await runFetchMeta(
    (url) => {
      if (url.includes("/v1/forecast")) return { status: 200, body: forecast };
      if (url.includes("/v1/air-quality")) return { status: 200, body: aq };
      if (url.includes("pollen.googleapis.com")) return { status: 200, body: pollen };
      if (url.includes("upload.wikimedia.org")) return { status: 200, body: "JPEG" };
      return { status: 200, body: foundPhotoSearch };
    },
    () => {},
    cities,
    "test-key"
  );
  try {
    assert.equal(run.requests.length, 10);
    // All 8 Wave 1 requests (forecast, AQ, pollen, wiki search for both cities) finish before Wave 2 JPEG downloads.
    const firstDownloadIdx = run.requests.findIndex((u) => u.includes("upload.wikimedia.org"));
    assert.equal(firstDownloadIdx, 8);
    for (const slug of ["city-a", "city-b"]) {
      const w = JSON.parse(fs.readFileSync(path.join(run.cacheDir, "weather", `${slug}.json`), "utf8"));
      assert.equal(w.tempC, 20);
      assert.equal(w.usAqi, 25);
      assert.ok(fs.existsSync(path.join(run.cacheDir, "pollen", `${slug}.json`)));
      assert.equal(fs.readFileSync(path.join(run.cacheDir, "images", `${slug}.jpg`), "utf8"), "JPEG");
    }
  } finally {
    run.cleanup();
  }
});

test("e2e JXA: fast-reruns while metadata fetch is pending, then caps retries", () => {
  const cacheDir = fs.mkdtempSync("/tmp/world-time-fast-rerun-");
  const chennai = placeIndex.resolvePlace("chennai")!;
  const slug = places.placeCacheKey(chennai);
  // Pre-seed a fresh legacy lock so the spawned background worker exits immediately with zero network I/O.
  const lockPath = path.join(cacheDir, `.lock-${slug}`);
  fs.writeFileSync(lockPath, "locked");
  const now = new Date();
  fs.utimesSync(lockPath, now, now);
  try {
    const first = JSON.parse(
      execFileSync("./world_time.js", ["in chennai"], {
        cwd: workflowDir,
        encoding: "utf8",
        env: { ...process.env, fetch_city_extras: "1", alfred_workflow_cache: cacheDir },
      })
    ) as AlfredResponse & { variables?: Record<string, string> };
    assert.equal(first.rerun, 0.8);
    assert.deepEqual(first.variables, { _wt_fetch_query: "in chennai", _wt_fetch_retries: "1" });

    const capped = JSON.parse(
      execFileSync("./world_time.js", ["in chennai"], {
        cwd: workflowDir,
        encoding: "utf8",
        env: {
          ...process.env,
          fetch_city_extras: "1",
          alfred_workflow_cache: cacheDir,
          _wt_fetch_query: "in chennai",
          _wt_fetch_retries: "5",
        },
      })
    ) as AlfredResponse & { variables?: Record<string, string> };
    assert.equal(capped.rerun, 10);
    assert.equal(capped.variables, undefined);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("e2e JXA: help, standalone date, and partial numeric queries return valid Alfred JSON", () => {
  for (const q of ["?", "help", "12/22/2026", "2", "days left this month", "2 days from now"]) {
    const out = execFileSync("./world_time.js", [q], {
      cwd: workflowDir,
      encoding: "utf8",
      env: { ...process.env, fetch_city_extras: "0" },
    });
    const parsed = JSON.parse(out) as AlfredResponse;
    assert.ok(parsed.items.length > 0, q);
  }
});
