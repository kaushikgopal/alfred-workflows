"use strict";

// Pure Alfred Script Filter evaluator:
//   evaluateQuery(rawQuery, nowDate, config, placeIndex, deps) -> { items, rerun? }

const DEFAULT_PINNED = [
  "San Francisco",
  "New York",
  "London",
  "India",
  "Tokyo",
  "UTC",
];

function parsePinnedConfig(rawPinned) {
  if (typeof rawPinned !== "string" || !rawPinned.trim()) {
    return DEFAULT_PINNED;
  }
  return rawPinned
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// Resolves a parsed moment to an instant. Date and time default to now in `timeZone`;
// calendar shifts (months, days) keep the wall-clock time, exact shifts (ms) are added last.
function resolveMomentInstant(parsed, nowDate, timeZone, tz) {
  const { shift } = parsed;
  if (!parsed.dateSpec && !parsed.time && shift.months === 0 && shift.days === 0) {
    return { ok: true, date: new Date(nowDate.getTime() + shift.ms) };
  }
  const nowParts = tz.getZoneParts(nowDate, timeZone);
  const todayYmd = { year: nowParts.year, month: nowParts.month, day: nowParts.day };
  let ymd = todayYmd;
  if (parsed.dateSpec) {
    const resolved = resolveCountdownDateSpec(parsed.dateSpec, todayYmd, "exact");
    if (!resolved.ok) return resolved;
    ymd = resolved.ymd;
  }
  ymd = shiftYmd(addMonthsClamped(ymd, shift.months), shift.days);
  const time = parsed.time || { hour: nowParts.hour, minute: nowParts.minute, second: nowParts.second };
  const wall = tz.resolveWallClock({ ...ymd, hour: time.hour, minute: time.minute, second: time.second }, timeZone);
  if (!wall) {
    const label = `${formatIsoYmd(ymd)} ${pad2Num(time.hour)}:${pad2Num(time.minute)}:${pad2Num(time.second)} ${timeZone}`;
    return { ok: false, gap: true, label };
  }
  return { ok: true, date: new Date(wall.getTime() + shift.ms) };
}

function formatDayBadge(dayDelta) {
  if (dayDelta === 0) return "";
  return dayDelta > 0 ? ` (+${dayDelta}d)` : ` (${dayDelta}d)`;
}

function makePlaceLabelShort(place) {
  // "Chennai, India" -> "Chennai" for compact hero conversion titles
  const comma = place.label.indexOf(",");
  return comma > 0 ? place.label.slice(0, comma) : place.label;
}

function attachPreview(item, model, deps) {
  const { renderPreviewUrl } = deps;
  if (typeof renderPreviewUrl !== "function") return item;
  try {
    const url = renderPreviewUrl(model);
    if (url) {
      item.quicklookurl = url;
    }
  } catch (_) {
    // Never let preview generation break Script Filter results
  }
  return item;
}

function buildClockItem(date, place, opts, deps) {
  const { tz, sun } = deps;
  const {
    localTz,
    baseTz,
    baseLabel,
    timeFormat,
    nowDate = date,
    isHome = false,
    prefixTitle = "",
  } = opts;

  const refTz = baseTz || localTz;
  const refLabel = baseLabel || "local";

  const timeStr = tz.formatTime(date, place.tz, timeFormat);
  const dateStr = tz.formatShortDate(date, place.tz);
  const abbrev = tz.getZoneAbbrev(date, place.tz);
  const offsetMin = tz.getOffsetMinutes(date, place.tz);
  const utcStr = tz.formatUtcOffset(offsetMin);
  const refOffsetMin = tz.getOffsetMinutes(date, refTz);
  const diffMin = offsetMin - refOffsetMin;
  const dayDelta = tz.getCalendarDayDelta(date, place.tz, refTz);
  const dayBadge = formatDayBadge(dayDelta);
  const flag = isHome ? "🏠" : tz.countryCodeToFlag(place.countryCode);
  const dateSuffix = tz.isDifferentCalendarDay(date, place.tz, nowDate, localTz)
    ? ` · ${tz.formatDateWithYear(date, place.tz)}`
    : "";

  const tzTag =
    abbrev.startsWith("UTC") || abbrev.startsWith("GMT") ? utcStr : `${abbrev} (${utcStr})`;
  const title = `${prefixTitle}${timeStr}${dayBadge} · ${place.label}`;

  let subtitle;
  let contextLine;
  if (isHome && place.tz === localTz) {
    subtitle = `🏠 Local · ${utcStr}${dateSuffix}`;
    contextLine = "🏠 Your time zone";
  } else if (isHome) {
    const relStr = tz.formatRelativeDiff(diffMin, refLabel);
    subtitle = `🏠 Home · ${utcStr} · ${relStr}${dateSuffix}`;
    contextLine = `🏠 Home · ${relStr}`;
  } else if (opts.isLocal) {
    subtitle = `📍 Local · ${utcStr}${dateSuffix}`;
    contextLine = "📍 Local time";
  } else {
    const relStr = tz.formatRelativeDiff(diffMin, refLabel);
    subtitle = `${flag} ${utcStr} · ${relStr}${dateSuffix}`;
    contextLine = relStr;
  }

  const humanCopy = tz.formatHumanDateTime(date, place.tz, timeFormat);
  const isoStr = tz.formatIso8601(date, place.tz);
  const unixStr = String(Math.floor(date.getTime() / 1000));

  const solarPhase =
    sun && typeof sun.getSolarDayPhase === "function"
      ? sun.getSolarDayPhase(place.lat, place.lon, date)
      : null;

  const item = {
    title,
    subtitle,
    arg: humanCopy,
    valid: true,
    icon: {
      path: tz.getDayPhaseIcon(date, place.tz, solarPhase),
    },
    text: {
      copy: humanCopy,
      largetype: `${timeStr}${dayBadge}\n${place.label}\n${dateStr} · ${tzTag}`,
    },
    mods: {
      cmd: {
        valid: true,
        arg: timeStr,
        subtitle: `Copy time only: ${timeStr}`,
      },
      alt: {
        valid: true,
        arg: isoStr,
        subtitle: `Copy ISO 8601: ${isoStr}`,
      },
      ctrl: {
        valid: true,
        arg: unixStr,
        subtitle: `Copy Unix timestamp: ${unixStr}`,
      },
    },
  };

  if (typeof deps.renderPreviewUrl === "function") {
    const solar = sun
      ? sun.getSolarInfo(place.lat, place.lon, place.tz, date, tz)
      : null;
    const iconRel = item.icon.path;
    const iconUrl =
      typeof deps.resolveIconUrl === "function"
        ? deps.resolveIconUrl(iconRel)
        : deps.iconsBaseUrl
          ? `${deps.iconsBaseUrl}/${iconRel.replace(/^icons\//, "")}`
          : "";
    attachPreview(
      item,
      {
        date,
        place,
        contextLine,
        timeStr,
        dayBadge,
        longDate: tz.formatLongDate(date, place.tz),
        flag,
        utcStr,
        abbrev,
        zoneLongName: tz.getZoneLongName(date, place.tz),
        dst: tz.findNextDstChange(date, place.tz),
        solar,
        timeFormat,
        iconUrl,
      },
      deps
    );
  }

  return item;
}

function buildConversionHeroItem(date, fromPlace, toPlace, timeFormat, deps) {
  const { tz, sun } = deps;
  const fromTime = tz.formatTime(date, fromPlace.tz, timeFormat);
  const toTime = tz.formatTime(date, toPlace.tz, timeFormat);
  const fromDate = tz.formatShortDate(date, fromPlace.tz);
  const toDate = tz.formatShortDate(date, toPlace.tz);
  const fromAbbrev = tz.getZoneAbbrev(date, fromPlace.tz);
  const toAbbrev = tz.getZoneAbbrev(date, toPlace.tz);
  const fromShort = makePlaceLabelShort(fromPlace);
  const toShort = makePlaceLabelShort(toPlace);

  const diffMin =
    tz.getOffsetMinutes(date, toPlace.tz) - tz.getOffsetMinutes(date, fromPlace.tz);
  const dayDelta = tz.getCalendarDayDelta(date, toPlace.tz, fromPlace.tz);
  const dayBadge = formatDayBadge(dayDelta);

  const fromFlag = tz.countryCodeToFlag(fromPlace.countryCode);
  const toFlag = tz.countryCodeToFlag(toPlace.countryCode);
  const relStr = tz.formatRelativeDiff(diffMin, fromShort);

  const title = `${fromTime} ${fromShort} → ${toTime}${dayBadge} ${toShort}`;
  const subtitle = `${fromFlag} ${fromDate} (${fromAbbrev}) → ${toFlag} ${toDate} (${toAbbrev}) · ${relStr}`;
  const humanCopy = tz.formatHumanDateTime(date, toPlace.tz, timeFormat);
  const isoStr = tz.formatIso8601(date, toPlace.tz);
  const unixStr = String(Math.floor(date.getTime() / 1000));

  const item = {
    title,
    subtitle,
    arg: humanCopy,
    valid: true,
    icon: { path: "icons/convert.png" },
    text: {
      copy: humanCopy,
      largetype: `${fromTime} ${fromShort}\n↓\n${toTime}${dayBadge} ${toShort}\n${toDate} · ${toAbbrev}`,
    },
    mods: {
      cmd: {
        valid: true,
        arg: toTime,
        subtitle: `Copy target time only: ${toTime}`,
      },
      alt: {
        valid: true,
        arg: isoStr,
        subtitle: `Copy target ISO 8601: ${isoStr}`,
      },
      ctrl: {
        valid: true,
        arg: unixStr,
        subtitle: `Copy Unix timestamp: ${unixStr}`,
      },
    },
  };

  if (typeof deps.renderPreviewUrl === "function") {
    const solar = sun
      ? sun.getSolarInfo(toPlace.lat, toPlace.lon, toPlace.tz, date, tz)
      : null;
    const targetPhase = sun ? sun.getSolarDayPhase(toPlace.lat, toPlace.lon, date) : null;
    const iconRel = tz.getDayPhaseIcon(date, toPlace.tz, targetPhase);
    const iconUrl =
      typeof deps.resolveIconUrl === "function"
        ? deps.resolveIconUrl(iconRel)
        : deps.iconsBaseUrl
          ? `${deps.iconsBaseUrl}/${iconRel.replace(/^icons\//, "")}`
          : "";
    attachPreview(
      item,
      {
        date,
        place: toPlace,
        contextLine: `When it's ${fromTime} in ${fromShort}…`,
        timeStr: toTime,
        dayBadge,
        longDate: tz.formatLongDate(date, toPlace.tz),
        flag: toFlag,
        utcStr: tz.formatUtcOffset(tz.getOffsetMinutes(date, toPlace.tz)),
        abbrev: toAbbrev,
        zoneLongName: tz.getZoneLongName(date, toPlace.tz),
        dst: tz.findNextDstChange(date, toPlace.tz),
        solar,
        timeFormat,
        iconUrl,
      },
      deps
    );
  }

  return item;
}

const GRAMMAR = "now ‹date› ‹time› ‹place› ± ‹duration› in ‹place›";

// One row per grammar shape. The first example is what ⇥ fills in; every example must be a working query.
const GRAMMAR_LADDER = [
  { shape: "‹place›", examples: ["tokyo", "in india", "jfk", "ist"] },
  { shape: "‹time› ‹place› in ‹place›", examples: ["5pm ldn in sf", "9am friday in tokyo", "noon in london"] },
  { shape: "± ‹duration›", examples: ["+20 days", "in 2 weeks", "3 hours ago", "+1mo"] },
  { shape: "‹date› ± ‹duration› in ‹place›", examples: ["jan 1 +20 days", "20 days after jan 1", "jan 1 +20d in tokyo"] },
  { shape: "until · since · between ‹date›", examples: ["until dec 25", "since jan 1", "days between today and +90d"] },
  { shape: "diff ‹place› to ‹place›", examples: ["diff paris", "diff sf to chennai"] },
  { shape: "‹date› · ‹timestamp›", examples: ["12/22/2026", "next friday", "1700000000"] },
];

const CHEAT_SHEET = [
  "WORLD TIME",
  "",
  GRAMMAR,
  "Every part is optional. Anything left out means now, here.",
  "",
  "‹date›      today · tomorrow · friday · next fri · last fri",
  "            Dec 25 · 25 Dec · 12/25 · 2026-12-25",
  "‹time›      5pm · 5:30pm · 14:30 · noon · midnight",
  "‹place›     tokyo · india · jfk · ist · sf",
  "            before the math = the clock you read from",
  "            after in / to   = where you see it",
  "‹duration›  +20d · + 20 days · in 20 days · 20 days from now",
  "            3h ago · 3 days before dec 25 · 20 days after jan 1",
  "            s m h exact · d w mo y keep the clock time",
  "",
  "EXAMPLES",
  "  5pm ldn in sf · 9am friday in tokyo",
  "  +2h30m · tokyo + 4 hours · +1mo",
  "  jan 1 +20 days · jan 1 +20 days in tokyo",
  "",
  "COMMANDS",
  "  until dec 25 · since jan 1 · until jan 1 +20d",
  "  days between jan 1 and jul 4 · days left this month",
  "  diff paris · diff sf to chennai",
  "  2026-03-15T14:30:00Z · 1700000000 in tokyo",
  "",
  "Type now ? to see this again.",
].join("\n");

function buildTipRow(title, subtitle, autocomplete) {
  return {
    title,
    subtitle,
    valid: false,
    autocomplete,
    icon: { path: "icon.png" },
    text: { copy: autocomplete, largetype: CHEAT_SHEET },
  };
}

function buildGrammarRow(subtitle) {
  return buildTipRow(GRAMMAR, subtitle, "?");
}

// Live result of a query for previews, or "" when it does not produce a usable row.
function previewQuery(query, ctx) {
  const previewDeps = { tz: ctx.deps.tz, sun: ctx.deps.sun, parser: ctx.deps.parser, noSuggestions: true };
  try {
    const res = evaluateQuery(query, ctx.nowDate, ctx.config, ctx.placeIndex, previewDeps);
    const first = res.items[0];
    if (!first || first.valid === false) return "";
    // Clock rows: "Dec 29, 2026 (Tue) - 9:00 AM · Los Angeles" instead of a title without the date
    const place = first.title.split(" · ").slice(1).join(" · ");
    const isClock = /^\d{4}-\d{2}-\d{2}T/.test(first.mods?.alt?.arg || "");
    return isClock && place ? `${first.arg} · ${place}` : first.title;
  } catch (_) {
    return "";
  }
}

function buildLadderItems(ctx) {
  return GRAMMAR_LADDER.map((rung) => {
    const [first, ...rest] = rung.examples;
    const preview = previewQuery(first, ctx);
    const parts = [preview ? `${first} → ${preview}` : first];
    if (rest.length > 0) parts.push(rest.join(" · "));
    parts.push("⇥ try");
    return buildTipRow(rung.shape, parts.join(" · "), first);
  });
}

function buildHelpItems(ctx) {
  return [
    buildGrammarRow("Every part is optional; anything left out means now, here · ⇥ on a row tries it · ⌘L cheat sheet"),
    ...buildLadderItems(ctx),
  ];
}

// How the parser read the query, as short labeled pieces: 5pm (time) · tokio (place?)
function describeParsed(parsed, unknown) {
  const pieces = [];
  const place = (q) => (q === unknown ? `${q} (place?)` : `${q} (place)`);
  if (parsed.kind === "moment") {
    if (parsed.dateSpec) pieces.push("date");
    if (parsed.time) pieces.push("time");
    if (parsed.shift && parsed.shift.count > 0) pieces.push("± duration");
    const known = pieces.length ? `${pieces.join(" + ")} ✓` : "";
    return [known, parsed.fromQuery ? place(parsed.fromQuery) : "", parsed.toQuery ? `in ${place(parsed.toQuery)}` : ""]
      .filter(Boolean)
      .join(" · ");
  }
  if (parsed.kind === "diff") {
    return ["diff ✓", parsed.fromQuery ? place(parsed.fromQuery) : "", `to ${place(parsed.toQuery)}`].filter(Boolean).join(" · ");
  }
  if (parsed.kind === "instant") return `timestamp ✓ · in ${place(parsed.toQuery)}`;
  return place(unknown);
}

// Closest place for a mistyped name: drop letters from the end until the index finds a match.
// "tokio" -> "tok" -> Tokyo, "londn" -> "lond" -> London.
function suggestPlace(query, placeIndex) {
  const q = query.trim();
  const minLength = Math.max(3, Math.ceil(q.length * 0.6));
  for (let length = q.length - 1; length >= minLength; length--) {
    const match = placeIndex.resolvePlace(q.slice(0, length));
    if (match) return match;
  }
  return null;
}

function replaceLast(text, find, replacement) {
  const index = text.toLowerCase().lastIndexOf(find.toLowerCase());
  return index < 0 ? text : text.slice(0, index) + replacement + text.slice(index + find.length);
}

function buildNotFoundItems(query, parsed, ctx) {
  const suggestion = suggestPlace(query, ctx.placeIndex);
  const suggestionName = suggestion ? makePlaceLabelShort(suggestion) : "";
  const fixedQuery = suggestion ? replaceLast(ctx.rawQuery.trim(), query, suggestionName) : "";
  const fixedPreview = suggestion ? previewQuery(fixedQuery, ctx) : "";
  const reading = describeParsed(parsed, query);
  const head = {
    title: suggestion ? `No place called "${query}" · did you mean ${suggestionName}?` : `No place called "${query}"`,
    subtitle: suggestion
      ? `Read as: ${reading} · ⇥ ${fixedQuery}${fixedPreview ? ` → ${fixedPreview}` : ""}`
      : `Read as: ${reading} · try a city, country, airport (JFK), or zone (IST) · ⌘L cheat sheet`,
    valid: false,
    icon: { path: "icon.png" },
    text: { copy: query, largetype: CHEAT_SHEET },
  };
  if (suggestion) head.autocomplete = fixedQuery;
  if (ctx.deps.noSuggestions) return [head];
  return [head, ...buildLadderItems(ctx)];
}

// Completions for a partially typed number, e.g. "2" or "2 d" -> "2 days from now".
function numericSuggestions(query) {
  const m = query.trim().match(/^(\d{1,3})(?:\s*(.*))?$/);
  if (!m) return [];
  const n = Number(m[1]);
  const partial = (m[2] || "").toLowerCase();
  const candidates = [`${n} days from now`, `${n} weeks from now`, `${n} hours ago`];
  if (n >= 1 && n <= 12) candidates.push(`${n}pm in Tokyo`);
  candidates.push(`in ${n} hours in London`);
  const typed = `${n} ${partial}`.trim().toLowerCase();
  const filtered = partial
    ? candidates.filter((c) => c.toLowerCase().startsWith(typed) || c.toLowerCase().startsWith(`${n}${partial}`))
    : candidates;
  return filtered.length > 0 ? filtered : candidates;
}

function buildSuggestionItems(query, ctx) {
  return numericSuggestions(query).map((suggestion) => {
    const preview = previewQuery(suggestion, ctx);
    return buildTipRow(
      suggestion,
      preview ? `→ ${preview} · ⇥ to use` : "⇥ to use",
      suggestion
    );
  });
}

function isValidYmd(ymd) {
  if (!ymd || ymd.month < 1 || ymd.month > 12 || ymd.day < 1 || ymd.day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day));
  return (
    d.getUTCFullYear() === ymd.year &&
    d.getUTCMonth() + 1 === ymd.month &&
    d.getUTCDate() === ymd.day
  );
}

function ymdToUtcMs(ymd) {
  return Date.UTC(ymd.year, ymd.month - 1, ymd.day);
}

function shiftYmd(ymd, deltaDays) {
  const d = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function daysBetweenYmd(fromYmd, toYmd) {
  return Math.round((ymdToUtcMs(toYmd) - ymdToUtcMs(fromYmd)) / 86400000);
}

function pad2Num(n) {
  return n < 10 ? "0" + n : String(n);
}

function formatIsoYmd(ymd) {
  return `${ymd.year}-${pad2Num(ymd.month)}-${pad2Num(ymd.day)}`;
}

function formatPrettyYmd(ymd, includeWeekday = false) {
  const opts = {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  };
  if (includeWeekday) {
    opts.weekday = "short";
  }
  return new Intl.DateTimeFormat("en-US", opts).format(new Date(ymdToUtcMs(ymd)));
}

function formatMonthYearYmd(ymd) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    year: "numeric",
  }).format(new Date(ymdToUtcMs(ymd)));
}

function plural(n, singular) {
  return `${n} ${Math.abs(n) === 1 ? singular : singular + "s"}`;
}

// Adds months, clamping to the last day of the target month (Jan 31 + 1 mo = Feb 28).
function addMonthsClamped(ymd, months) {
  if (!months) return ymd;
  const index = ymd.year * 12 + (ymd.month - 1) + months;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { year, month, day: Math.min(ymd.day, lastDay) };
}

function resolveRelativeDateSpec(dateSpec, refYmd) {
  if (dateSpec.kind === "weekday") {
    const dow = new Date(ymdToUtcMs(refYmd)).getUTCDay();
    if (dateSpec.which === "last") {
      return shiftYmd(refYmd, -((dow - dateSpec.weekday + 7) % 7 || 7));
    }
    const ahead = (dateSpec.weekday - dow + 7) % 7;
    return shiftYmd(refYmd, dateSpec.which === "next" ? ahead || 7 : ahead);
  }
  return shiftYmd(refYmd, dateSpec.dayOffset);
}

// todayYmd anchors a shifted date with no base ("+90d"); it defaults to refYmd.
function resolveCountdownDateSpec(dateSpec, refYmd, direction, todayYmd = refYmd) {
  if (dateSpec.kind === "shifted") {
    const base = dateSpec.base
      ? resolveCountdownDateSpec(dateSpec.base, refYmd, direction, todayYmd)
      : { ok: true, ymd: todayYmd };
    if (!base.ok) return base;
    return { ok: true, ymd: shiftYmd(addMonthsClamped(base.ymd, dateSpec.months), dateSpec.days) };
  }
  if (dateSpec.kind === "relative" || dateSpec.kind === "weekday") {
    return { ok: true, ymd: resolveRelativeDateSpec(dateSpec, refYmd) };
  }

  if (dateSpec.year !== null) {
    const candidate = { year: dateSpec.year, month: dateSpec.month, day: dateSpec.day };
    return isValidYmd(candidate)
      ? { ok: true, ymd: candidate }
      : { ok: false, label: formatIsoYmd(candidate) };
  }

  // Implicit year: roll forward for "until", backward for "since", or stay in refYmd.year for "exact"
  if (direction === "exact") {
    const candidate = { year: refYmd.year, month: dateSpec.month, day: dateSpec.day };
    return isValidYmd(candidate)
      ? { ok: true, ymd: candidate }
      : { ok: false, label: `${dateSpec.month}/${dateSpec.day}` };
  }

  const step = direction === "backward" ? -1 : 1;
  for (let offset = 0; offset <= 8; offset++) {
    const year = refYmd.year + step * offset;
    const candidate = { year, month: dateSpec.month, day: dateSpec.day };
    if (!isValidYmd(candidate)) continue;
    const delta = daysBetweenYmd(refYmd, candidate);
    if (direction === "forward" && delta >= 0) return { ok: true, ymd: candidate };
    if (direction === "backward" && delta <= 0) return { ok: true, ymd: candidate };
  }

  return { ok: false, label: `${dateSpec.month}/${dateSpec.day}` };
}

function countWeekdays(fromYmd, toYmd) {
  const delta = daysBetweenYmd(fromYmd, toYmd);
  const absDays = Math.abs(delta);
  if (absDays === 0) return 0;
  const startYmd = delta >= 0 ? fromYmd : toYmd;
  const fullWeeks = Math.floor(absDays / 7);
  const rem = absDays % 7;
  const startDow = new Date(ymdToUtcMs(startYmd)).getUTCDay();
  let extra = 0;
  for (let i = 1; i <= rem; i++) {
    const dow = (startDow + i) % 7;
    if (dow >= 1 && dow <= 5) extra += 1;
  }
  return fullWeeks * 5 + extra;
}

function formatWeeksDays(absDays) {
  const weeks = Math.floor(absDays / 7);
  const days = absDays % 7;
  if (weeks === 0) return plural(days, "day");
  if (days === 0) return plural(weeks, "week");
  return `${plural(weeks, "week")}, ${plural(days, "day")}`;
}

function formatCalendarSpan(startYmd, endYmd) {
  let years = endYmd.year - startYmd.year;
  let months = endYmd.month - startYmd.month;
  let days = endYmd.day - startYmd.day;
  if (days < 0) {
    months -= 1;
    const prevMonthDays = new Date(Date.UTC(endYmd.year, endYmd.month - 1, 0)).getUTCDate();
    days += prevMonthDays;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  const parts = [];
  if (years > 0) parts.push(plural(years, "year"));
  if (months > 0) parts.push(plural(months, "month"));
  if (days > 0 || parts.length === 0) parts.push(plural(days, "day"));
  return parts.join(", ");
}

function formatHoursMinutes(totalMinutes) {
  const abs = Math.abs(totalMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h === 0) return plural(m, "minute");
  if (m === 0) return plural(h, "hour");
  return `${plural(h, "hour")}, ${plural(m, "minute")}`;
}

function buildInvalidDateItem(label) {
  return {
    title: `Invalid calendar date (${label})`,
    subtitle: "Try a valid date like Dec 25, 2026-12-25, or 31 Mar",
    valid: false,
    icon: { path: "icon.png" },
  };
}

function buildCountdownResult(parsed, nowDate, localTz, tz) {
  const nowParts = tz.getZoneParts(nowDate, localTz);
  const todayYmd = { year: nowParts.year, month: nowParts.month, day: nowParts.day };

  // 1. "hours left in today" / "time left in today"
  if (parsed.mode === "left" && parsed.period === "today") {
    const tomorrowYmd = shiftYmd(todayYmd, 1);
    const midnight = tz.wallClockToDate(
      { year: tomorrowYmd.year, month: tomorrowYmd.month, day: tomorrowYmd.day, hour: 0, minute: 0, second: 0 },
      localTz
    );
    const diffMin = Math.max(0, Math.round((midnight.getTime() - nowDate.getTime()) / 60000));
    const primary = formatHoursMinutes(diffMin);
    const hoursDecimal = (diffMin / 60).toFixed(1);
    const title = `${primary} left in today`;
    const subtitle = `Until midnight · ${hoursDecimal} hours · ${formatPrettyYmd(todayYmd, true)}`;
    return {
      shouldRerun: true,
      items: [
        {
          title,
          subtitle,
          arg: primary,
          valid: true,
          icon: { path: "icons/diff.png" },
          text: {
            copy: primary,
            largetype: `${title}\n${subtitle}`,
          },
          mods: {
            cmd: {
              valid: true,
              arg: `${hoursDecimal} hours`,
              subtitle: `Copy decimal hours: ${hoursDecimal} hours`,
            },
            alt: {
              valid: true,
              arg: formatIsoYmd(todayYmd),
              subtitle: `Copy today's date: ${formatIsoYmd(todayYmd)}`,
            },
            ctrl: {
              valid: true,
              arg: String(diffMin),
              subtitle: `Copy total minutes: ${diffMin}`,
            },
          },
        },
      ],
    };
  }

  // 2. Resolve start/end calendar dates for all other countdown modes
  let fromYmd;
  let toYmd;
  let periodLabel = "";

  if (parsed.mode === "left") {
    fromYmd = todayYmd;
    if (parsed.period === "week") {
      const dow = new Date(ymdToUtcMs(todayYmd)).getUTCDay();
      const daysToSunday = dow === 0 ? 0 : 7 - dow;
      toYmd = shiftYmd(todayYmd, daysToSunday);
      periodLabel = "this week";
    } else if (parsed.period === "month") {
      const lastDay = new Date(Date.UTC(todayYmd.year, todayYmd.month, 0)).getUTCDate();
      toYmd = { year: todayYmd.year, month: todayYmd.month, day: lastDay };
      periodLabel = formatMonthYearYmd(todayYmd);
    } else {
      toYmd = { year: todayYmd.year, month: 12, day: 31 };
      periodLabel = String(todayYmd.year);
    }
  } else if (parsed.mode === "until") {
    const resolved = resolveCountdownDateSpec(parsed.target, todayYmd, "forward");
    if (!resolved.ok) {
      return { shouldRerun: false, items: [buildInvalidDateItem(resolved.label)] };
    }
    fromYmd = todayYmd;
    toYmd = resolved.ymd;
  } else if (parsed.mode === "since") {
    const resolved = resolveCountdownDateSpec(parsed.target, todayYmd, "backward");
    if (!resolved.ok) {
      return { shouldRerun: false, items: [buildInvalidDateItem(resolved.label)] };
    }
    fromYmd = resolved.ymd;
    toYmd = todayYmd;
  } else {
    // mode === "between"
    const resFrom = resolveCountdownDateSpec(parsed.from, todayYmd, "exact");
    if (!resFrom.ok) {
      return { shouldRerun: false, items: [buildInvalidDateItem(resFrom.label)] };
    }
    const resTo = resolveCountdownDateSpec(
      parsed.to,
      resFrom.ymd,
      parsed.to.kind === "absolute" && parsed.to.year === null ? "forward" : "exact",
      todayYmd
    );
    if (!resTo.ok) {
      return { shouldRerun: false, items: [buildInvalidDateItem(resTo.label)] };
    }
    fromYmd = resFrom.ymd;
    toYmd = resTo.ymd;
  }

  // Exact hour-level countdown when user explicitly asks for "hours until/since/left in ..."
  if (parsed.unit === "hours" && parsed.mode !== "between") {
    const targetBoundaryYmd = parsed.mode === "left" ? shiftYmd(toYmd, 1) : parsed.mode === "until" ? toYmd : fromYmd;
    const boundaryInstant = tz.wallClockToDate(
      { year: targetBoundaryYmd.year, month: targetBoundaryYmd.month, day: targetBoundaryYmd.day, hour: 0, minute: 0, second: 0 },
      localTz
    );
    const rawMin =
      parsed.mode === "since"
        ? Math.round((nowDate.getTime() - boundaryInstant.getTime()) / 60000)
        : Math.round((boundaryInstant.getTime() - nowDate.getTime()) / 60000);
    const primary = formatHoursMinutes(rawMin);
    const totalHours = Math.round(Math.abs(rawMin) / 60);
    const targetPretty = formatPrettyYmd(parsed.mode === "since" ? fromYmd : toYmd, true);
    let title;
    if (parsed.mode === "left") {
      title = `${primary} left in ${periodLabel}`;
    } else if (parsed.mode === "until") {
      title = rawMin >= 0 ? `${primary} until ${formatPrettyYmd(toYmd)}` : `${primary} since ${formatPrettyYmd(toYmd)}`;
    } else {
      title = rawMin >= 0 ? `${primary} since ${formatPrettyYmd(fromYmd)}` : `${primary} until ${formatPrettyYmd(fromYmd)}`;
    }
    const subtitle = `${plural(totalHours, "hour")} · ${targetPretty}`;
    const targetIso = formatIsoYmd(parsed.mode === "since" ? fromYmd : toYmd);
    return {
      shouldRerun: true,
      items: [
        {
          title,
          subtitle,
          arg: primary,
          valid: true,
          icon: { path: "icons/diff.png" },
          text: {
            copy: primary,
            largetype: `${title}\n${subtitle}`,
          },
          mods: {
            cmd: {
              valid: true,
              arg: `${totalHours} hours`,
              subtitle: `Copy total hours: ${totalHours} hours`,
            },
            alt: {
              valid: true,
              arg: targetIso,
              subtitle: `Copy target date: ${targetIso}`,
            },
            ctrl: {
              valid: true,
              arg: String(totalHours),
              subtitle: `Copy number only: ${totalHours}`,
            },
          },
        },
      ],
    };
  }

  const rawDays = daysBetweenYmd(fromYmd, toYmd);
  const absDays = Math.abs(rawDays);
  const earlierYmd = rawDays >= 0 ? fromYmd : toYmd;
  const laterYmd = rawDays >= 0 ? toYmd : fromYmd;
  const weekdays = countWeekdays(fromYmd, toYmd);
  const weeksDays = formatWeeksDays(absDays);
  const calSpan = formatCalendarSpan(earlierYmd, laterYmd);

  let primaryValue;
  let numericCopy;
  if (parsed.unit === "weeks") {
    primaryValue = weeksDays;
    numericCopy = absDays % 7 === 0 ? String(absDays / 7) : (absDays / 7).toFixed(1);
  } else if (parsed.unit === "months") {
    primaryValue = calSpan;
    numericCopy = String(absDays);
  } else if (parsed.unit === "hours") {
    primaryValue = plural(absDays * 24, "hour");
    numericCopy = String(absDays * 24);
  } else {
    primaryValue = plural(absDays, "day");
    numericCopy = String(absDays);
  }

  let title;
  let targetIso;
  const subtitleParts = [];

  if (parsed.mode === "left") {
    title = `${primaryValue} left in ${periodLabel}`;
    targetIso = formatIsoYmd(toYmd);
    if (absDays >= 7 && parsed.unit !== "weeks") subtitleParts.push(weeksDays);
    if (absDays >= 31 && parsed.unit !== "months") subtitleParts.push(calSpan);
    subtitleParts.push(plural(weekdays, "weekday"));
    subtitleParts.push(`Through ${formatPrettyYmd(toYmd, true)}`);
  } else if (parsed.mode === "until") {
    targetIso = formatIsoYmd(toYmd);
    if (rawDays === 0) {
      title = `Today · ${formatPrettyYmd(toYmd, true)}`;
    } else if (rawDays > 0) {
      title = `${primaryValue} until ${formatPrettyYmd(toYmd)}`;
    } else {
      title = `${primaryValue} ago · ${formatPrettyYmd(toYmd)}`;
    }
    if (absDays >= 7 && parsed.unit !== "weeks") subtitleParts.push(weeksDays);
    if (absDays >= 31 && parsed.unit !== "months") subtitleParts.push(calSpan);
    if (absDays > 0) subtitleParts.push(plural(weekdays, "weekday"));
    subtitleParts.push(formatPrettyYmd(toYmd, true));
  } else if (parsed.mode === "since") {
    targetIso = formatIsoYmd(fromYmd);
    if (rawDays === 0) {
      title = `Today · ${formatPrettyYmd(fromYmd, true)}`;
    } else if (rawDays > 0) {
      title = `${primaryValue} since ${formatPrettyYmd(fromYmd)}`;
    } else {
      title = `${primaryValue} from now · ${formatPrettyYmd(fromYmd)}`;
    }
    if (absDays >= 7 && parsed.unit !== "weeks") subtitleParts.push(weeksDays);
    if (absDays >= 31 && parsed.unit !== "months") subtitleParts.push(calSpan);
    if (absDays > 0) subtitleParts.push(plural(weekdays, "weekday"));
    subtitleParts.push(formatPrettyYmd(fromYmd, true));
  } else {
    // between
    targetIso = `${formatIsoYmd(fromYmd)}..${formatIsoYmd(toYmd)}`;
    title = `${primaryValue} between ${formatPrettyYmd(fromYmd)} and ${formatPrettyYmd(toYmd)}`;
    if (absDays >= 31 && parsed.unit !== "months") subtitleParts.push(calSpan);
    if (absDays >= 7 && parsed.unit !== "weeks") subtitleParts.push(weeksDays);
    if (parsed.unit && parsed.unit !== "days") subtitleParts.push(plural(absDays, "day"));
    subtitleParts.push(plural(weekdays, "weekday"));
  }

  const subtitle = subtitleParts.join(" · ");
  const breakdownCopy =
    absDays >= 31
      ? `${calSpan} (${plural(absDays, "day")}, ${plural(weekdays, "weekday")})`
      : absDays >= 7
        ? `${weeksDays} (${plural(weekdays, "weekday")})`
        : `${plural(absDays, "day")} (${plural(weekdays, "weekday")})`;

  return {
    shouldRerun: false,
    items: [
      {
        title,
        subtitle,
        arg: primaryValue,
        valid: true,
        icon: { path: "icons/diff.png" },
        text: {
          copy: primaryValue,
          largetype: `${title}\n${subtitle}`,
        },
        mods: {
          cmd: {
            valid: true,
            arg: breakdownCopy,
            subtitle: `Copy breakdown: ${breakdownCopy}`,
          },
          alt: {
            valid: true,
            arg: targetIso,
            subtitle: `Copy ISO date: ${targetIso}`,
          },
          ctrl: {
            valid: true,
            arg: numericCopy,
            subtitle: `Copy number only: ${numericCopy}`,
          },
        },
      },
    ],
  };
}

function isoWeek(ymd) {
  // ISO 8601 week: the week with the year's first Thursday is week 1
  const d = new Date(ymdToUtcMs(ymd));
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const weekYear = d.getUTCFullYear();
  const week = Math.ceil(((d.getTime() - Date.UTC(weekYear, 0, 1)) / 86400000 + 1) / 7);
  return { weekYear, week };
}

function formatRfc2822(date, timeZone, tz) {
  const p = tz.getZoneParts(date, timeZone);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(
    new Date(Date.UTC(p.year, p.month - 1, p.day))
  );
  const month = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" }).format(
    new Date(Date.UTC(p.year, p.month - 1, 1))
  );
  const off = tz.getOffsetMinutes(date, timeZone);
  const sign = off < 0 ? "-" : "+";
  const abs = Math.abs(off);
  return `${weekday}, ${pad2Num(p.day)} ${month} ${p.year} ${pad2Num(p.hour)}:${pad2Num(p.minute)}:${pad2Num(p.second)} ${sign}${pad2Num(Math.floor(abs / 60))}${pad2Num(abs % 60)}`;
}

function buildFormatRow(value, label, largetype) {
  return {
    title: value,
    subtitle: `${label} · ↩ to copy`,
    arg: value,
    valid: true,
    icon: { path: "icons/convert.png" },
    text: { copy: value, largetype: largetype || value },
  };
}

function buildDateFormatResult(dateSpec, nowDate, localTz, tz) {
  const nowParts = tz.getZoneParts(nowDate, localTz);
  const todayYmd = { year: nowParts.year, month: nowParts.month, day: nowParts.day };
  const resolved = resolveCountdownDateSpec(dateSpec, todayYmd, "exact");
  if (!resolved.ok) return [buildInvalidDateItem(resolved.label)];
  const ymd = resolved.ymd;

  const longDate = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(ymdToUtcMs(ymd)));
  const iso = formatIsoYmd(ymd);
  const usShort = `${pad2Num(ymd.month)}/${pad2Num(ymd.day)}/${ymd.year}`;
  const euShort = `${pad2Num(ymd.day)}/${pad2Num(ymd.month)}/${ymd.year}`;
  const compact = `${ymd.year}${pad2Num(ymd.month)}${pad2Num(ymd.day)}`;

  const delta = daysBetweenYmd(todayYmd, ymd);
  let relative;
  if (delta === 0) relative = "Today";
  else if (delta === 1) relative = "Tomorrow";
  else if (delta === -1) relative = "Yesterday";
  else if (delta > 0) relative = `In ${plural(delta, "day")}`;
  else relative = `${plural(-delta, "day")} ago`;
  const absDelta = Math.abs(delta);
  const relDetail = [];
  if (absDelta >= 7) relDetail.push(formatWeeksDays(absDelta));
  if (absDelta >= 31) {
    relDetail.push(formatCalendarSpan(delta >= 0 ? todayYmd : ymd, delta >= 0 ? ymd : todayYmd));
  }
  if (absDelta > 0) relDetail.push(plural(countWeekdays(todayYmd, ymd), "weekday"));

  const { weekYear, week } = isoWeek(ymd);
  const dayOfYear = daysBetweenYmd({ year: ymd.year, month: 1, day: 1 }, ymd) + 1;
  const daysInYear = daysBetweenYmd({ year: ymd.year, month: 1, day: 1 }, { year: ymd.year + 1, month: 1, day: 1 });
  const weekLabel = `Week ${week} · Day ${dayOfYear} of ${daysInYear}`;
  const isoWeekStr = `${weekYear}-W${pad2Num(week)}-${new Date(ymdToUtcMs(ymd)).getUTCDay() || 7}`;

  const midnight = tz.wallClockToDate(
    { year: ymd.year, month: ymd.month, day: ymd.day, hour: 0, minute: 0, second: 0 },
    localTz
  );
  const rfc = formatRfc2822(midnight, localTz, tz);
  const unix = String(Math.floor(midnight.getTime() / 1000));

  const summary = `${longDate}\n${relative}\n${weekLabel}`;
  const relRow = buildFormatRow(relative, relDetail.length ? relDetail.join(" · ") : "Relative to today", summary);
  relRow.arg = String(delta);
  relRow.subtitle = `${relDetail.length ? relDetail.join(" · ") + " · " : ""}↩ copies day count (${delta})`;
  relRow.text.copy = String(delta);

  const weekRow = buildFormatRow(weekLabel, `ISO week ${isoWeekStr}`, summary);
  weekRow.arg = isoWeekStr;
  weekRow.subtitle = `ISO week date ${isoWeekStr} · ↩ to copy`;
  weekRow.text.copy = isoWeekStr;

  return [
    buildFormatRow(longDate, "Long date", summary),
    buildFormatRow(iso, "ISO 8601", summary),
    buildFormatRow(usShort, "US short (MM/DD/YYYY)", summary),
    buildFormatRow(euShort, "Day first (DD/MM/YYYY)", summary),
    buildFormatRow(compact, "Compact (YYYYMMDD)", summary),
    relRow,
    weekRow,
    buildFormatRow(rfc, "RFC 2822 (local midnight)", summary),
    buildFormatRow(unix, "Unix epoch seconds (local midnight)", summary),
  ];
}

const US_STATE_ABBREVS = new Set([
  "al", "ak", "az", "ar", "ca", "co", "ct", "de", "fl", "ga",
  "hi", "id", "il", "in", "ia", "ks", "ky", "la", "me", "md",
  "ma", "mi", "mn", "ms", "mo", "mt", "ne", "nv", "nh", "nj",
  "nm", "ny", "nc", "nd", "oh", "ok", "or", "pa", "ri", "sc",
  "sd", "tn", "tx", "ut", "vt", "va", "wa", "wv", "wi", "wy", "dc",
]);

function resolveHomePlace(homeLocation, localTz, placeIndex) {
  const trimmedHome = typeof homeLocation === "string" ? homeLocation.trim() : "";
  if (!trimmedHome || !placeIndex || typeof placeIndex.searchPlaces !== "function") {
    return null;
  }

  let match = null;
  if (trimmedHome.includes(",")) {
    const [leftRaw, rightRaw] = trimmedHome.split(",");
    const left = (leftRaw || "").trim();
    const right = (rightRaw || "").trim().toLowerCase();
    if (left && US_STATE_ABBREVS.has(right)) {
      const candidates = placeIndex.searchPlaces(left, 10).filter((m) => m.countryCode === "US");
      match = candidates.find((m) => m.tz === localTz) || candidates[0] || null;
    }
  }

  if (!match) {
    const candidates = placeIndex.searchPlaces(trimmedHome, 8);
    match = candidates.find((m) => m.tz === localTz) || candidates[0] || null;
  }

  if (!match && trimmedHome.includes(",")) {
    const cityOnly = trimmedHome.split(",")[0].trim();
    if (cityOnly) {
      const candidates = placeIndex.searchPlaces(cityOnly, 8);
      match = candidates.find((m) => m.tz === localTz) || candidates[0] || null;
    }
  }

  if (!match) return null;
  return {
    label: trimmedHome.includes(",") ? trimmedHome : makePlaceLabelShort(match),
    countryCode: match.countryCode || "",
    countryName: match.countryName || "",
    tz: match.tz,
    lat: match.lat,
    lon: match.lon,
  };
}

function makeLocalPlace(localTz, placeIndex) {
  const city = localTz.includes("/") ? localTz.split("/").pop().replace(/_/g, " ") : localTz;
  const coords =
    placeIndex && typeof placeIndex.getCoordsForTz === "function"
      ? placeIndex.getCoordsForTz(localTz)
      : null;
  return {
    label: city,
    countryCode: "",
    countryName: "",
    tz: localTz,
    lat: coords ? coords.lat : null,
    lon: coords ? coords.lon : null,
  };
}

function getPinnedPlaces(config, placeIndex) {
  const names = parsePinnedConfig(config.pinnedLocations);
  const places = [];
  const seen = new Set();
  for (let i = 0; i < names.length; i++) {
    const match = placeIndex.resolvePlace(names[i]);
    if (match) {
      const key = `${match.label}|${match.tz}`;
      if (!seen.has(key)) {
        seen.add(key);
        places.push(match);
      }
    }
  }
  return places;
}

function evaluateQuery(rawQuery, nowDate, config, placeIndex, deps) {
  const { tz, parser } = deps;
  const localTz = config.localTz || tz.getLocalTimeZone();
  const timeFormat = config.timeFormat || "12h";
  const liveRefresh = config.liveRefresh !== false;
  const rerunSeconds =
    timeFormat === "12h_sec" || timeFormat === "24h_sec" ? 1 : 10;

  const rawLocalPlace = makeLocalPlace(localTz, placeIndex);
  const homePlace = resolveHomePlace(config.homeLocation, localTz, placeIndex);
  const homeSameAsLocal = Boolean(homePlace && homePlace.tz === localTz);
  const homeIsSeparate = Boolean(homePlace && !homeSameAsLocal);
  const localPlace = homeSameAsLocal ? homePlace : rawLocalPlace;

  const parsed = parser.parseQuery(rawQuery);
  const items = [];
  const hintCtx = { rawQuery: rawQuery || "", nowDate, config, placeIndex, deps };
  const notFound = (query) => buildNotFoundItems(query, parsed, hintCtx);
  let shouldRerun = false;
  const clockItem = (date, place, extra = {}) =>
    buildClockItem(date, place, { localTz, timeFormat, nowDate, ...extra }, deps);

  function pushLocalAndHome(date) {
    if (homePlace && homeSameAsLocal) {
      items.push(clockItem(date, homePlace, { isHome: true }));
    } else if (homeIsSeparate) {
      items.push(clockItem(date, rawLocalPlace, { isLocal: true }));
      items.push(clockItem(date, homePlace, { isHome: true }));
    } else {
      items.push(clockItem(date, rawLocalPlace, { isHome: true }));
    }
  }

  function pushPinned(date, skipTzs = [], skipHomePin = true) {
    const pinned = getPinnedPlaces(config, placeIndex);
    const homeShort = homePlace ? makePlaceLabelShort(homePlace).toLowerCase() : "";
    for (let i = 0; i < pinned.length; i++) {
      if (skipTzs.includes(pinned[i].tz)) continue;
      if (
        skipHomePin &&
        homePlace &&
        pinned[i].tz === homePlace.tz &&
        makePlaceLabelShort(pinned[i]).toLowerCase() === homeShort
      ) {
        continue;
      }
      items.push(clockItem(date, pinned[i]));
    }
  }

  if (parsed.kind === "pinned") {
    shouldRerun = true;
    pushLocalAndHome(nowDate);
    pushPinned(nowDate);
  } else if (parsed.kind === "help") {
    items.push(...buildHelpItems(hintCtx));
  } else if (parsed.kind === "date") {
    items.push(...buildDateFormatResult(parsed.dateSpec, nowDate, localTz, tz));
  } else if (parsed.kind === "place") {
    const matches = placeIndex.searchPlaces(parsed.placeQuery, 8);
    if (matches.length === 0) {
      const suggestions = deps.noSuggestions ? [] : buildSuggestionItems(parsed.placeQuery, hintCtx);
      if (suggestions.length > 0) {
        items.push(...suggestions, buildGrammarRow("⇥ on a suggestion to use it · now ? for every shape · ⌘L cheat sheet"));
      } else {
        items.push(...notFound(parsed.placeQuery));
      }
    } else {
      shouldRerun = true;
      for (let i = 0; i < matches.length; i++) {
        items.push(clockItem(nowDate, matches[i]));
      }
    }
  } else if (parsed.kind === "countdown") {
    const result = buildCountdownResult(parsed, nowDate, localTz, tz);
    shouldRerun = result.shouldRerun;
    for (let i = 0; i < result.items.length; i++) {
      items.push(result.items[i]);
    }
  } else if (parsed.kind === "diff") {
    shouldRerun = true;
    const fromPlace = parsed.fromQuery
      ? placeIndex.resolvePlace(parsed.fromQuery)
      : localPlace;
    const toPlace = placeIndex.resolvePlace(parsed.toQuery);

    if (parsed.fromQuery && !fromPlace) {
      items.push(...notFound(parsed.fromQuery));
    } else if (!toPlace) {
      items.push(...notFound(parsed.toQuery));
    } else {
      const fromShort = parsed.fromQuery ? makePlaceLabelShort(fromPlace) : localPlace.label;
      const toShort = makePlaceLabelShort(toPlace);
      const diffMin =
        tz.getOffsetMinutes(nowDate, toPlace.tz) -
        tz.getOffsetMinutes(nowDate, fromPlace.tz);
      const relStr = tz.formatRelativeDiff(diffMin, fromShort);
      const toTime = tz.formatTime(nowDate, toPlace.tz, timeFormat);
      const fromTime = tz.formatTime(nowDate, fromPlace.tz, timeFormat);
      const toDate = tz.formatShortDate(nowDate, toPlace.tz);
      const fromDate = tz.formatShortDate(nowDate, fromPlace.tz);
      const toFlag = tz.countryCodeToFlag(toPlace.countryCode);
      const fromFlag = parsed.fromQuery ? tz.countryCodeToFlag(fromPlace.countryCode) : "🏠";

      const summary = `${toShort} is ${relStr}`;
      items.push({
        title: summary,
        subtitle: `${toFlag} ${toTime} (${toDate}) · ${fromFlag} ${fromTime} (${fromDate})`,
        arg: summary,
        valid: true,
        icon: { path: "icons/diff.png" },
        text: {
          copy: summary,
          largetype: `${summary}\n${toShort}: ${toTime} (${toDate})\n${fromShort}: ${fromTime} (${fromDate})`,
        },
      });
      items.push(
        clockItem(nowDate, toPlace, { baseTz: fromPlace.tz, baseLabel: fromShort })
      );
      if (parsed.fromQuery) {
        items.push(clockItem(nowDate, fromPlace));
      } else {
        pushLocalAndHome(nowDate);
      }
    }
  } else if (parsed.kind === "moment") {
    const fromPlace = parsed.fromQuery
      ? placeIndex.resolvePlace(parsed.fromQuery)
      : localPlace;
    const resolved = fromPlace ? resolveMomentInstant(parsed, nowDate, fromPlace.tz, tz) : null;
    if (!fromPlace) {
      items.push(...notFound(parsed.fromQuery));
    } else if (!resolved.ok) {
      items.push(resolved.gap ? {
        title: `Nonexistent local time (${resolved.label})`,
        subtitle: "Clocks skip this time. Choose a different local time.",
        valid: false,
        icon: { path: "icon.png" },
      } : buildInvalidDateItem(resolved.label));
    } else if (!parsed.dateSpec && !parsed.time) {
      // Shift from now: "+2h", "tokyo + 4 hours", "2 days from now in tokyo"
      shouldRerun = true;
      const targetDate = resolved.date;
      if (parsed.toQuery) {
        const matches = placeIndex.searchPlaces(parsed.toQuery, 6);
        if (matches.length === 0) {
          items.push(...notFound(parsed.toQuery));
        } else {
          for (let i = 0; i < matches.length; i++) {
            items.push(clockItem(targetDate, matches[i]));
          }
        }
      } else {
        pushLocalAndHome(targetDate);
        pushPinned(targetDate, [], homeIsSeparate);
      }
    } else {
      // A typed date or time: "5pm ldn in sf", "jan 1 +20 days in tokyo"
      shouldRerun = !parsed.time;
      const instant = resolved.date;
      if (parsed.toQuery) {
        const targets = placeIndex.searchPlaces(parsed.toQuery, 6);
        if (targets.length === 0) {
          items.push(...notFound(parsed.toQuery));
        } else {
          const primaryTarget = targets[0];
          items.push(
            buildConversionHeroItem(instant, fromPlace, primaryTarget, timeFormat, deps)
          );
          const fromShort = parsed.fromQuery ? makePlaceLabelShort(fromPlace) : "local";
          for (let i = 0; i < targets.length; i++) {
            items.push(
              clockItem(instant, targets[i], { baseTz: fromPlace.tz, baseLabel: fromShort })
            );
          }
          if (fromPlace.tz !== localTz && primaryTarget.tz !== localTz) {
            pushLocalAndHome(instant);
          }
        }
      } else if (parsed.fromQuery) {
        // "5pm chennai" -> convert from Chennai to Local (+ pinned)
        items.push(
          buildConversionHeroItem(instant, fromPlace, localPlace, timeFormat, deps)
        );
        pushLocalAndHome(instant);
        items.push(clockItem(instant, fromPlace));
        pushPinned(instant, [fromPlace.tz, localTz]);
      } else {
        // Bare time "5pm" or "14:30 2026-07-01" -> local + pinned (World Clock 'meet' mode!)
        pushLocalAndHome(instant);
        pushPinned(instant, [], homeIsSeparate);
      }
    }
  } else if (parsed.kind === "instant") {
    if (parsed.toQuery) {
      const targets = placeIndex.searchPlaces(parsed.toQuery, 6);
      if (targets.length === 0) {
        items.push(...notFound(parsed.toQuery));
      } else {
        for (let i = 0; i < targets.length; i++) {
          items.push(clockItem(parsed.date, targets[i]));
        }
      }
    } else {
      pushLocalAndHome(parsed.date);
      items.push(
        clockItem(parsed.date, {
          label: "UTC",
          countryCode: "",
          countryName: "",
          tz: "UTC",
        })
      );
      pushPinned(parsed.date, ["UTC", localTz]);
    }
  }

  const response = { items };
  if (liveRefresh && shouldRerun) {
    response.rerun = rerunSeconds;
  }
  return response;
}

const alfredModule = { evaluateQuery, parsePinnedConfig, DEFAULT_PINNED, GRAMMAR_LADDER };

if (typeof module !== "undefined" && module.exports) {
  module.exports = alfredModule;
}
