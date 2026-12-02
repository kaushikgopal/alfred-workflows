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

function resolveDateInZone(dateSpec, nowDate, timeZone, tz) {
  const nowParts = tz.getZoneParts(nowDate, timeZone);
  if (!dateSpec) {
    return { year: nowParts.year, month: nowParts.month, day: nowParts.day };
  }
  if (dateSpec.kind === "relative") {
    const shifted = new Date(
      Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + dateSpec.dayOffset)
    );
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
    };
  }
  return {
    year: dateSpec.year || nowParts.year,
    month: dateSpec.month,
    day: dateSpec.day,
  };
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

function slugifyPreviewKey(label, timeZone) {
  return `${label}-${timeZone}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function attachPreview(item, model, deps) {
  const { tz, preview, writePreview, getCityMeta, weather, tempUnit } = deps;
  if (!preview || typeof writePreview !== "function") return item;
  try {
    const slug = slugifyPreviewKey(model.place.label, model.place.tz);
    if (typeof getCityMeta === "function") {
      const meta = getCityMeta(slug, model.place);
      if (meta) {
        if (meta.photoUrl) model.photoUrl = meta.photoUrl;
        if (meta.weather && weather && typeof weather.formatWeatherSummary === "function") {
          model.weatherSummary = weather.formatWeatherSummary(meta.weather, tempUnit);
        }
      }
    }
    const html = preview.renderCityDetailHtml(model, tz);
    const url = writePreview(slug, html);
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

  if (deps.preview && typeof deps.writePreview === "function") {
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

  if (deps.preview && typeof deps.writePreview === "function") {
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

function buildNotFoundItem(query) {
  return {
    title: `No location found for "${query}"`,
    subtitle: "Try a city (Chennai, Beijing), country (India), airport (JFK), or timezone (IST, PST)",
    valid: false,
    icon: { path: "icon.png" },
  };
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
    kind: "home",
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
    kind: "local",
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
  const localPlace = homeSameAsLocal ? homePlace : rawLocalPlace;

  const parsed = parser.parseQuery(rawQuery);
  const items = [];
  let shouldRerun = false;
  const clockItem = (date, place, extra = {}) =>
    buildClockItem(date, place, { localTz, timeFormat, nowDate, ...extra }, deps);

  function pushLocalAndHome(date) {
    if (homePlace && homeSameAsLocal) {
      items.push(clockItem(date, homePlace, { isHome: true }));
    } else if (homePlace) {
      items.push(clockItem(date, rawLocalPlace, { isLocal: true }));
      items.push(clockItem(date, homePlace, { isHome: true }));
    } else {
      items.push(clockItem(date, rawLocalPlace, { isHome: true }));
    }
  }

  function pushPinned(date, skipTzs = []) {
    const pinned = getPinnedPlaces(config, placeIndex);
    const homeShort = homePlace ? makePlaceLabelShort(homePlace).toLowerCase() : "";
    for (let i = 0; i < pinned.length; i++) {
      if (skipTzs.includes(pinned[i].tz)) continue;
      if (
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
  } else if (parsed.kind === "place") {
    shouldRerun = true;
    const matches = placeIndex.searchPlaces(parsed.placeQuery, 8);
    if (matches.length === 0) {
      items.push(buildNotFoundItem(parsed.placeQuery));
    } else {
      for (let i = 0; i < matches.length; i++) {
        items.push(clockItem(nowDate, matches[i]));
      }
    }
  } else if (parsed.kind === "offset") {
    shouldRerun = true;
    const targetDate = new Date(nowDate.getTime() + parsed.deltaMs);
    if (parsed.placeQuery) {
      const matches = placeIndex.searchPlaces(parsed.placeQuery, 6);
      if (matches.length === 0) {
        items.push(buildNotFoundItem(parsed.placeQuery));
      } else {
        for (let i = 0; i < matches.length; i++) {
          items.push(clockItem(targetDate, matches[i]));
        }
      }
    } else {
      items.push(clockItem(targetDate, localPlace, { isHome: true }));
      const pinned = getPinnedPlaces(config, placeIndex);
      for (let i = 0; i < pinned.length; i++) {
        items.push(clockItem(targetDate, pinned[i]));
      }
    }
  } else if (parsed.kind === "diff") {
    shouldRerun = true;
    const fromPlace = parsed.fromQuery
      ? placeIndex.resolvePlace(parsed.fromQuery)
      : localPlace;
    const toPlace = placeIndex.resolvePlace(parsed.toQuery);

    if (parsed.fromQuery && !fromPlace) {
      items.push(buildNotFoundItem(parsed.fromQuery));
    } else if (!toPlace) {
      items.push(buildNotFoundItem(parsed.toQuery));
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
      items.push(
        clockItem(nowDate, fromPlace, { isHome: !parsed.fromQuery })
      );
    }
  } else if (parsed.kind === "convert") {
    const fromPlace = parsed.fromQuery
      ? placeIndex.resolvePlace(parsed.fromQuery)
      : localPlace;
    if (parsed.fromQuery && !fromPlace) {
      items.push(buildNotFoundItem(parsed.fromQuery));
    } else {
      const dateYmd = resolveDateInZone(parsed.dateSpec, nowDate, fromPlace.tz, tz);
      const instant = tz.wallClockToDate(
        {
          year: dateYmd.year,
          month: dateYmd.month,
          day: dateYmd.day,
          hour: parsed.hour,
          minute: parsed.minute,
          second: parsed.second,
        },
        fromPlace.tz
      );

      if (parsed.toQuery) {
        const targets = placeIndex.searchPlaces(parsed.toQuery, 6);
        if (targets.length === 0) {
          items.push(buildNotFoundItem(parsed.toQuery));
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
            items.push(clockItem(instant, localPlace, { isHome: true }));
          }
        }
      } else if (parsed.fromQuery) {
        // "5pm chennai" -> convert from Chennai to Local (+ pinned)
        items.push(
          buildConversionHeroItem(instant, fromPlace, localPlace, timeFormat, deps)
        );
        items.push(clockItem(instant, localPlace, { isHome: true }));
        items.push(clockItem(instant, fromPlace));
        const pinned = getPinnedPlaces(config, placeIndex);
        for (let i = 0; i < pinned.length; i++) {
          if (pinned[i].tz !== fromPlace.tz && pinned[i].tz !== localTz) {
            items.push(clockItem(instant, pinned[i]));
          }
        }
      } else {
        // Bare time "5pm" or "14:30 2026-07-01" -> local + pinned (World Clock 'meet' mode!)
        items.push(clockItem(instant, localPlace, { isHome: true }));
        const pinned = getPinnedPlaces(config, placeIndex);
        for (let i = 0; i < pinned.length; i++) {
          items.push(clockItem(instant, pinned[i]));
        }
      }
    }
  } else if (parsed.kind === "instant") {
    if (parsed.toQuery) {
      const targets = placeIndex.searchPlaces(parsed.toQuery, 6);
      if (targets.length === 0) {
        items.push(buildNotFoundItem(parsed.toQuery));
      } else {
        for (let i = 0; i < targets.length; i++) {
          items.push(clockItem(parsed.date, targets[i]));
        }
      }
    } else {
      items.push(clockItem(parsed.date, localPlace, { isHome: true }));
      items.push(
        clockItem(parsed.date, {
          label: "UTC",
          countryCode: "",
          countryName: "",
          tz: "UTC",
          kind: "iana",
        })
      );
      const pinned = getPinnedPlaces(config, placeIndex);
      for (let i = 0; i < pinned.length; i++) {
        if (pinned[i].tz !== "UTC" && pinned[i].tz !== localTz) {
          items.push(clockItem(parsed.date, pinned[i]));
        }
      }
    }
  }

  const response = { items };
  if (liveRefresh && shouldRerun) {
    response.rerun = rerunSeconds;
  }
  return response;
}

const alfredModule = { evaluateQuery, parsePinnedConfig, DEFAULT_PINNED };

if (typeof module !== "undefined" && module.exports) {
  module.exports = alfredModule;
}
