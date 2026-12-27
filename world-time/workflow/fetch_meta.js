#!/usr/bin/env osascript -l JavaScript
"use strict";

// Background metadata fetcher for World Time detail previews.
// Fetches and caches:
//   1. Wikipedia city lead thumbnail (coordinates-verified, cached in images/<slug>.jpg)
//   2. Open-Meteo current weather + US AQI + pollen (cached 30 min in weather/<slug>.json)
//
// Spawned non-blocking by world_time.js so Alfred results stay instant.

ObjC.import("Foundation");
// Lock files stay in place so every worker locks the same inode.
ObjC.bindFunction("creat", ["int", ["char *", "int"]]);
ObjC.bindFunction("chmod", ["int", ["char *", "int"]]);
ObjC.bindFunction("flock", ["int", ["int", "int"]]);
ObjC.bindFunction("close", ["int", ["int"]]);


const USER_AGENT =
  "WorldTimeAlfred/1.1 (https://github.com/kaushikgopal/alfred-workflows)";

function readUtf8(filePath) {
  const value = $.NSString.stringWithContentsOfFileEncodingError(
    filePath,
    $.NSUTF8StringEncoding,
    null
  );
  if (!value || value.isNil()) {
    throw new Error("Could not read file: " + filePath);
  }
  return value.js;
}

function loadCacheContract() {
  const args = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments);
  // The process vector contains osascript, -l, and JavaScript before the script path.
  const scriptPath = args[3];
  if (typeof scriptPath !== "string" || !scriptPath) {
    throw new Error("Could not locate workflow script");
  }
  const slash = scriptPath.lastIndexOf("/");
  const workflowDir = slash < 0 ? "." : scriptPath.slice(0, slash);
  return JSON.parse(readUtf8(workflowDir + "/cache-contract.json"));
}

const CACHE_CONTRACT = loadCacheContract();
const MATCH_RADIUS_KM = 65;

function openLockFile(path) {
  // creat is nonvariadic, unlike open with O_CREAT on arm64 JXA.
  let fd = $.creat(path, 0o600);
  // Repair lock files created without permissions by the old open binding.
  if (fd < 0 && $.chmod(path, 0o600) === 0) fd = $.creat(path, 0o600);
  return fd;
}

function fileExists(path) {
  return $.NSFileManager.defaultManager.fileExistsAtPath(path);
}

function fileAgeMs(path) {
  const attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError(path, $());
  if (!attrs || attrs.isNil()) return Infinity;
  const mod = attrs.objectForKey($.NSFileModificationDate);
  if (!mod || mod.isNil()) return Infinity;
  return Date.now() - mod.timeIntervalSince1970 * 1000;
}

function ensureDir(dirPath) {
  $.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
    dirPath,
    true,
    $(),
    $()
  );
}

function writeAtomic(path, text) {
  $(text).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, $());
}

let tempFileCounter = 0;

function readUtf8Optional(filePath) {
  const value = $.NSString.stringWithContentsOfFileEncodingError(
    filePath,
    $.NSUTF8StringEncoding,
    null
  );
  return value && !value.isNil() ? value.js : null;
}

function launchCurlToFile(url, outPath, timeoutSec, ipv4Only) {
  const task = $.NSTask.alloc.init;
  task.executableURL = $.NSURL.fileURLWithPath("/usr/bin/curl");
  const args = [];
  if (ipv4Only) args.push("-4");
  args.push(
    "-fsSL",
    "--max-time",
    String(timeoutSec || 8),
    "-A",
    USER_AGENT,
    "-o",
    outPath,
    url
  );
  task.arguments = $(args);
  task.standardOutput = $.NSFileHandle.fileHandleWithNullDevice;
  task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
  const ok = task.launchAndReturnError($());
  return ok ? task : null;
}

// Runs all curl jobs concurrently and waits for every launched task to finish.
// Writing to temp files instead of NSPipe avoids pipe-buffer deadlocks.
function runCurlBatch(jobs) {
  if (jobs.length === 0) return [];
  const fm = $.NSFileManager.defaultManager;
  const tasks = jobs.map((job) =>
    launchCurlToFile(job.url, job.outPath, job.timeoutSec, job.ipv4Only)
  );
  return tasks.map((task, idx) => {
    if (!task) {
      fm.removeItemAtPathError(jobs[idx].outPath, $());
      return false;
    }
    task.waitUntilExit;
    if (task.terminationStatus !== 0) {
      fm.removeItemAtPathError(jobs[idx].outPath, $());
      return false;
    }
    return true;
  });
}

function makeTempPath(cacheBase, suffix) {
  tempFileCounter += 1;
  return `${cacheBase}/.tmp-${$.NSProcessInfo.processInfo.processIdentifier}-${tempFileCounter}${suffix || ""}`;
}

function commitDownloadedFile(tmpPath, destPath) {
  const fm = $.NSFileManager.defaultManager;
  fm.removeItemAtPathError(destPath, $());
  // The move fails when another fetcher recreated destPath after the remove above.
  if (fm.moveItemAtPathToPathError(tmpPath, destPath, $())) return true;
  fm.removeItemAtPathError(tmpPath, $());
  return false;
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isLikelyPhoto(thumbObj, requireLandscape) {
  const imgUrl = typeof thumbObj === "string" ? thumbObj : thumbObj && thumbObj.source;
  if (!imgUrl) return false;
  const lower = imgUrl.toLowerCase();
  if (lower.endsWith(".svg") || lower.includes(".svg.")) return false;
  if (
    lower.includes("flag_of_") ||
    lower.includes("coat_of_arms") ||
    lower.includes("locator_map") ||
    lower.includes("_seal.") ||
    lower.includes("_logo.") ||
    lower.includes("plaque") ||
    lower.includes("_banner")
  ) {
    return false;
  }
  if (thumbObj && typeof thumbObj.width === "number" && typeof thumbObj.height === "number" && thumbObj.height > 0) {
    const ratio = thumbObj.width / thumbObj.height;
    if (ratio > 3.0) return false; // skip ultra-wide page banners
    if (requireLandscape && ratio < 1.05) return false;
  }
  return true;
}

// MediaWiki omits `query` when a search finds nothing; any other non-array shape
// is an unexpected response and returns null.
function searchResultPages(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  const pages = parsed.query && parsed.query.pages;
  if (!pages) return [];
  return Array.isArray(pages) ? pages : null;
}

function buildPhotoSearchSteps(city) {
  const steps = [];
  const wikiQueries = city.country ? [city.city, `${city.city} ${city.country}`] : [city.city];
  for (let i = 0; i < wikiQueries.length; i++) {
    const q = encodeURIComponent(wikiQueries[i]);
    steps.push({
      kind: "site",
      requireLandscape: false,
      allowCoordlessFirst: i === wikiQueries.length - 1,
      url:
        `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2` +
        `&generator=search&gsrsearch=${q}&gsrlimit=6` +
        `&prop=coordinates|pageimages&piprop=thumbnail&pithumbsize=420&pilicense=any`,
    });
  }
  for (let i = 0; i < wikiQueries.length; i++) {
    const q = encodeURIComponent(wikiQueries[i]);
    steps.push({
      kind: "site",
      requireLandscape: true,
      allowCoordlessFirst: i === wikiQueries.length - 1,
      url:
        `https://en.wikivoyage.org/w/api.php?action=query&format=json&formatversion=2` +
        `&generator=search&gsrsearch=${q}&gsrlimit=6` +
        `&prop=coordinates|pageimages&piprop=thumbnail&pithumbsize=420&pilicense=any`,
    });
  }
  if (typeof city.lat === "number" && typeof city.lon === "number") {
    steps.push({
      kind: "nearby",
      requireLandscape: true,
      allowCoordlessFirst: false,
      url:
        `https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2` +
        `&generator=geosearch&ggscoord=${city.lat.toFixed(4)}|${city.lon.toFixed(4)}&ggsradius=10000&ggslimit=8` +
        `&prop=pageimages&piprop=thumbnail&pithumbsize=420&pilicense=any`,
    });
  }
  return steps;
}

// search.failed is set when a request fails or returns unparseable or unexpected
// JSON, so the caller does not cache a provider failure as a confirmed no-photo result.
function parsePhotoSearchResponse(raw, step, lat, lon, search) {
  if (!raw) {
    search.failed = true;
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    search.failed = true;
    return null;
  }
  const pages = searchResultPages(parsed);
  if (!pages) {
    search.failed = true;
    return null;
  }
  pages.sort((a, b) => (a.index || 999) - (b.index || 999));

  if (step.kind === "nearby") {
    for (let i = 0; i < pages.length; i++) {
      if (isLikelyPhoto(pages[i].thumbnail, true)) {
        return pages[i].thumbnail.source;
      }
    }
    return null;
  }

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    if (!isLikelyPhoto(p.thumbnail, step.requireLandscape)) continue;
    if (typeof lat === "number" && typeof lon === "number" && p.coordinates && p.coordinates.length > 0) {
      const c = p.coordinates[0];
      if (distanceKm(lat, lon, c.lat, c.lon) <= MATCH_RADIUS_KM) {
        return p.thumbnail.source;
      }
    } else if (step.allowCoordlessFirst && i === 0) {
      return p.thumbnail.source;
    }
  }
  return null;
}

function copyLocalPhoto(fileUrl, destPath) {
  const url = $.NSURL.URLWithString(fileUrl);
  const srcPath = url && !url.isNil() ? url.path.js : fileUrl.replace(/^file:\/\//, "");
  if (!fileExists(srcPath)) return false;
  const fm = $.NSFileManager.defaultManager;
  fm.removeItemAtPathError(destPath, $());
  return fm.copyItemAtPathToPathError(srcPath, destPath, $());
}

function parseMetNoWeather(raw) {
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    return null;
  }
  const series = parsed && parsed.properties && parsed.properties.timeseries;
  if (!Array.isArray(series) || series.length === 0) return null;
  const first = series[0];
  const instant = first.data && first.data.instant && first.data.instant.details;
  if (!instant || typeof instant.air_temperature !== "number") return null;

  const next1h = first.data.next_1_hours || first.data.next_6_hours;
  const metSymbol = next1h && next1h.summary ? next1h.summary.symbol_code : null;

  let highC = instant.air_temperature;
  let lowC = instant.air_temperature;
  const limit = Math.min(24, series.length);
  for (let i = 0; i < limit; i++) {
    const t = series[i].data && series[i].data.instant && series[i].data.instant.details && series[i].data.instant.details.air_temperature;
    if (typeof t === "number") {
      if (t > highC) highC = t;
      if (t < lowC) lowC = t;
    }
  }

  return {
    fetchedAt: Date.now(),
    source: "met.no",
    tempC: instant.air_temperature,
    feelsLikeC: null,
    weatherCode: null,
    metSymbol,
    humidity: instant.relative_humidity,
    windKmh: typeof instant.wind_speed === "number" ? instant.wind_speed * 3.6 : null,
    highC,
    lowC,
    usAqi: null,
    pollen: null,
  };
}

function getEnv(name, fallback) {
  const env = $.NSProcessInfo.processInfo.environment;
  const val = env.objectForKey(name);
  if (!val || val.isNil()) return fallback;
  return val.js;
}

// Returns { ok: false } when the request fails or the body is not JSON, so the
// caller does not cache a provider failure as answered no-pollen data.
function parseGooglePollenResponse(raw) {
  if (!raw) return { ok: false };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    return { ok: false };
  }
  const daily = parsed && Array.isArray(parsed.dailyInfo) ? parsed.dailyInfo[0] : null;
  const types = daily && Array.isArray(daily.pollenTypeInfo) ? daily.pollenTypeInfo : null;
  if (!types || types.length === 0) return { ok: true, data: null };

  const parsedTypes = [];
  for (let i = 0; i < types.length; i++) {
    const item = types[i];
    if (!item || (!item.displayName && !item.code)) continue;
    const idx = item.indexInfo;
    const hasVal = idx && typeof idx.value === "number";
    parsedTypes.push({
      name: item.displayName || item.code || "Pollen",
      value: hasVal ? idx.value : 0,
      category: hasVal && idx.category ? idx.category : hasVal ? "" : "None",
      inSeason: Boolean(item.inSeason),
    });
  }
  if (parsedTypes.length === 0) return { ok: true, data: null };

  const plants = [];
  if (Array.isArray(daily.plantInfo)) {
    for (let i = 0; i < daily.plantInfo.length; i++) {
      const p = daily.plantInfo[i];
      const idx = p && p.indexInfo;
      if (!idx || typeof idx.value !== "number" || idx.value < 2) continue;
      plants.push({
        name: p.displayName || p.code,
        value: idx.value,
        category: idx.category || "",
      });
    }
    plants.sort((a, b) => b.value - a.value);
  }

  return {
    ok: true,
    data: { types: parsedTypes, plants: plants.slice(0, 3) },
  };
}

// Zips Open-Meteo's parallel daily arrays into { date, weatherCode, highC, lowC } rows.
function parseOpenMeteoDaily(daily) {
  if (!daily || !Array.isArray(daily.time)) return [];
  const highs = daily.temperature_2m_max || [];
  const lows = daily.temperature_2m_min || [];
  const codes = daily.weather_code || [];
  const rows = [];
  for (let i = 0; i < daily.time.length; i++) {
    if (typeof highs[i] !== "number" || typeof lows[i] !== "number") continue;
    rows.push({
      date: daily.time[i],
      weatherCode: typeof codes[i] === "number" ? codes[i] : null,
      highC: highs[i],
      lowC: lows[i],
    });
  }
  return rows;
}

function parseOpenMeteoWeather(raw) {
  if (!raw) return null;
  try {
    const forecast = JSON.parse(raw);
    if (!forecast.current || typeof forecast.current.temperature_2m !== "number") return null;
    const daily = parseOpenMeteoDaily(forecast.daily);
    return {
      fetchedAt: Date.now(),
      source: "open-meteo",
      tempC: forecast.current.temperature_2m,
      feelsLikeC: forecast.current.apparent_temperature,
      weatherCode: forecast.current.weather_code,
      metSymbol: null,
      humidity: forecast.current.relative_humidity_2m,
      windKmh: forecast.current.wind_speed_10m,
      highC: daily.length > 0 ? daily[0].highC : null,
      lowC: daily.length > 0 ? daily[0].lowC : null,
      daily,
      usAqi: null,
      pollen: null,
    };
  } catch (_) {
    return null;
  }
}

function mergeOpenMeteoAirQuality(record, aqRaw) {
  if (!record || !aqRaw) return;
  try {
    const aq = JSON.parse(aqRaw);
    if (!aq.current) return;
    if (typeof aq.current.us_aqi === "number") {
      record.usAqi = aq.current.us_aqi;
    }
    const p = {
      alder: aq.current.alder_pollen,
      birch: aq.current.birch_pollen,
      grass: aq.current.grass_pollen,
      mugwort: aq.current.mugwort_pollen,
      olive: aq.current.olive_pollen,
      ragweed: aq.current.ragweed_pollen,
    };
    if (Object.values(p).some((v) => typeof v === "number")) {
      record.pollen = p;
    }
  } catch (_) {
    // Ignore air quality parse failures; weather is still valid
  }
}

function consumeTempText(ok, outPath) {
  const fm = $.NSFileManager.defaultManager;
  if (!ok) {
    fm.removeItemAtPathError(outPath, $());
    return null;
  }
  const text = readUtf8Optional(outPath);
  fm.removeItemAtPathError(outPath, $());
  return text;
}

function parseCityRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const city = value;
  if (
    typeof city.slug !== "string" ||
    city.slug.length < 1 ||
    city.slug.length > 80 ||
    !/^[a-z0-9-]+$/.test(city.slug) ||
    typeof city.city !== "string" ||
    city.city.trim().length === 0 ||
    typeof city.country !== "string" ||
    (
      city.lat !== null &&
      (typeof city.lat !== "number" || !Number.isFinite(city.lat) || city.lat < -90 || city.lat > 90)
    ) ||
    (
      city.lon !== null &&
      (typeof city.lon !== "number" || !Number.isFinite(city.lon) || city.lon < -180 || city.lon > 180)
    ) ||
    (city.customPhoto !== null && typeof city.customPhoto !== "string") ||
    typeof city.needPhoto !== "boolean" ||
    typeof city.needWeather !== "boolean" ||
    typeof city.needGooglePollen !== "boolean"
  ) {
    return null;
  }

  return {
    slug: city.slug,
    city: city.city,
    country: city.country,
    lat: city.lat,
    lon: city.lon,
    customPhoto: city.customPhoto,
    needPhoto: city.needPhoto,
    needWeather: city.needWeather,
    needGooglePollen: city.needGooglePollen,
  };
}

function run(argv) {
  if (!argv || argv.length < 2) return "";
  const cacheBase = argv[0];
  let cities;
  try {
    cities = JSON.parse(argv[1]);
  } catch (_) {
    return "";
  }
  if (!Array.isArray(cities) || cities.length === 0) return "";

  const batch = [];
  const candidates = cities.slice(0, 8);
  for (let i = 0; i < candidates.length; i++) {
    const city = parseCityRecord(candidates[i]);
    if (city) batch.push(city);
  }
  if (batch.length === 0) return "";

  const imagesDir = `${cacheBase}/${CACHE_CONTRACT.paths.images}`;
  const weatherDir = `${cacheBase}/${CACHE_CONTRACT.paths.weather}`;
  const pollenDir = `${cacheBase}/${CACHE_CONTRACT.paths.pollen}`;
  ensureDir(imagesDir);
  ensureDir(weatherDir);
  ensureDir(pollenDir);

  const googleKey = getEnv("google_pollen_api_key", "").trim();
  const active = [];
  for (let i = 0; i < batch.length; i++) {
    const c = batch[i];
    const lockPath = `${cacheBase}/${CACHE_CONTRACT.paths.lockPrefix}${c.slug}`;
    // Older versions wrote a PID without an OS lock. Let a recent legacy
    // worker finish before using the new lock protocol.
    if (fileExists(lockPath) && fileAgeMs(lockPath) < CACHE_CONTRACT.ttlMs.lock) {
      const attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError(lockPath, $());
      if (attrs && !attrs.isNil() && attrs.fileSize > 0) continue;
    }
    // The legacy PID check must precede creat, which truncates the file.
    const fd = openLockFile(lockPath);
    if (fd < 0) continue;
    if ($.flock(fd, 6) !== 0) {
      $.close(fd);
      continue;
    }

    const hasCoords = typeof c.lat === "number" && typeof c.lon === "number";
    const weatherPath = `${weatherDir}/${c.slug}${CACHE_CONTRACT.files.weather}`;
    const pollenPath = `${pollenDir}/${c.slug}${CACHE_CONTRACT.files.pollen}`;
    const jpgPath = `${imagesDir}/${c.slug}${CACHE_CONTRACT.files.photo}`;
    const nonePath = `${imagesDir}/${c.slug}${CACHE_CONTRACT.files.noPhoto}`;
    const overrideMarker = `${imagesDir}/${c.slug}${CACHE_CONTRACT.files.override}`;

    const doWeather =
      c.needWeather &&
      hasCoords &&
      !(fileExists(weatherPath) && fileAgeMs(weatherPath) < CACHE_CONTRACT.ttlMs.weather);
    const doPollen =
      c.needGooglePollen &&
      hasCoords &&
      googleKey.length > 0 &&
      !(fileExists(pollenPath) && fileAgeMs(pollenPath) < CACHE_CONTRACT.ttlMs.pollen);

    let doCustomPhotoDownload = false;
    let photoSteps = [];
    if (c.needPhoto) {
      let customHandled = false;
      if (c.customPhoto) {
        if (c.customPhoto.startsWith("file://")) {
          if (copyLocalPhoto(c.customPhoto, jpgPath)) {
            $.NSFileManager.defaultManager.removeItemAtPathError(nonePath, $());
            writeAtomic(overrideMarker, c.customPhoto);
            customHandled = true;
          }
        } else {
          doCustomPhotoDownload = true;
          customHandled = true;
        }
      } else if (fileExists(overrideMarker)) {
        $.NSFileManager.defaultManager.removeItemAtPathError(overrideMarker, $());
        $.NSFileManager.defaultManager.removeItemAtPathError(jpgPath, $());
      }
      if (
        !customHandled &&
        !fileExists(jpgPath) &&
        !(fileExists(nonePath) && fileAgeMs(nonePath) < CACHE_CONTRACT.ttlMs.noPhoto)
      ) {
        photoSteps = buildPhotoSearchSteps(c);
      }
    }

    active.push({
      city: c,
      fd,
      weatherPath,
      pollenPath,
      jpgPath,
      nonePath,
      overrideMarker,
      doWeather,
      doPollen,
      doCustomPhotoDownload,
      photoSteps,
      photoStepIndex: 0,
      photoSearch: { failed: false },
      thumbUrl: null,
      aqRaw: null,
      needMetNoFallback: false,
    });
  }

  try {
    // Wave 1: launch weather, air quality, Google Pollen, and first photo request
    // concurrently across all cities so weather & pollen land in one round-trip.
    const wave1 = [];
    for (let i = 0; i < active.length; i++) {
      const item = active[i];
      const c = item.city;
      if (item.doWeather) {
        const lat = c.lat.toFixed(2);
        const lon = c.lon.toFixed(2);
        wave1.push({
          kind: "forecast",
          item,
          url:
            `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
            `&current=temperature_2m,apparent_temperature,weather_code,relative_humidity_2m,wind_speed_10m` +
            `&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=7`,
          outPath: makeTempPath(cacheBase, ".json"),
          timeoutSec: 3,
          ipv4Only: true,
        });
        wave1.push({
          kind: "aq",
          item,
          url:
            `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
            `&current=us_aqi,alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen`,
          outPath: makeTempPath(cacheBase, ".json"),
          timeoutSec: 4,
          ipv4Only: true,
        });
      }
      if (item.doPollen) {
        const lat = c.lat.toFixed(2);
        const lon = c.lon.toFixed(2);
        wave1.push({
          kind: "pollen",
          item,
          url:
            `https://pollen.googleapis.com/v1/forecast:lookup?key=${encodeURIComponent(googleKey)}` +
            `&location.latitude=${lat}&location.longitude=${lon}&days=1`,
          outPath: makeTempPath(cacheBase, ".json"),
          timeoutSec: 5,
          ipv4Only: true,
        });
      }
      if (item.doCustomPhotoDownload) {
        wave1.push({
          kind: "customPhoto",
          item,
          url: c.customPhoto,
          outPath: item.jpgPath + ".tmp." + $.NSProcessInfo.processInfo.processIdentifier,
          timeoutSec: 12,
          ipv4Only: false,
        });
      } else if (item.photoSteps.length > 0) {
        wave1.push({
          kind: "photoSearch",
          item,
          step: item.photoSteps[0],
          url: item.photoSteps[0].url,
          outPath: makeTempPath(cacheBase, ".json"),
          timeoutSec: 8,
          ipv4Only: true,
        });
        item.photoStepIndex = 1;
      }
    }

    const wave1Results = runCurlBatch(wave1);
    const openMeteoRecords = new Map();
    for (let i = 0; i < wave1.length; i++) {
      const job = wave1[i];
      const ok = wave1Results[i];
      if (job.kind === "forecast") {
        const rec = parseOpenMeteoWeather(consumeTempText(ok, job.outPath));
        if (rec) openMeteoRecords.set(job.item, rec);
        else job.item.needMetNoFallback = true;
      } else if (job.kind === "aq") {
        job.item.aqRaw = consumeTempText(ok, job.outPath);
      } else if (job.kind === "pollen") {
        const res = parseGooglePollenResponse(consumeTempText(ok, job.outPath));
        if (res.ok) {
          writeAtomic(job.item.pollenPath, JSON.stringify({ fetchedAt: Date.now(), data: res.data }));
        }
      } else if (job.kind === "customPhoto") {
        if (ok && commitDownloadedFile(job.outPath, job.item.jpgPath)) {
          $.NSFileManager.defaultManager.removeItemAtPathError(job.item.nonePath, $());
          writeAtomic(job.item.overrideMarker, job.item.city.customPhoto);
        } else if (!fileExists(job.item.jpgPath) && !(fileExists(job.item.nonePath) && fileAgeMs(job.item.nonePath) < CACHE_CONTRACT.ttlMs.noPhoto)) {
          job.item.photoSteps = buildPhotoSearchSteps(job.item.city);
          job.item.photoStepIndex = 0;
        }
      } else if (job.kind === "photoSearch") {
        const raw = consumeTempText(ok, job.outPath);
        job.item.thumbUrl = parsePhotoSearchResponse(
          raw,
          job.step,
          job.item.city.lat,
          job.item.city.lon,
          job.item.photoSearch
        );
      }
    }

    // Write every Open-Meteo weather record immediately before photo fallbacks run.
    openMeteoRecords.forEach((rec, item) => {
      mergeOpenMeteoAirQuality(rec, item.aqRaw);
      writeAtomic(item.weatherPath, JSON.stringify(rec));
    });

    // Wave 2+: Met.no fallbacks, remaining photo search steps, and JPEG downloads in parallel.
    while (true) {
      const jobs = [];
      for (let i = 0; i < active.length; i++) {
        const item = active[i];
        if (item.needMetNoFallback) {
          item.needMetNoFallback = false;
          const lat = item.city.lat.toFixed(2);
          const lon = item.city.lon.toFixed(2);
          jobs.push({
            kind: "metno",
            item,
            url: `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`,
            outPath: makeTempPath(cacheBase, ".json"),
            timeoutSec: 6,
            ipv4Only: true,
          });
        }
        if (item.thumbUrl) {
          const url = item.thumbUrl;
          item.thumbUrl = null;
          item.photoSteps = [];
          jobs.push({
            kind: "photoDownload",
            item,
            url,
            outPath: item.jpgPath + ".tmp." + $.NSProcessInfo.processInfo.processIdentifier,
            timeoutSec: 12,
            ipv4Only: false,
          });
        } else if (item.photoStepIndex < item.photoSteps.length) {
          const step = item.photoSteps[item.photoStepIndex];
          item.photoStepIndex += 1;
          jobs.push({
            kind: "photoSearch",
            item,
            step,
            url: step.url,
            outPath: makeTempPath(cacheBase, ".json"),
            timeoutSec: 8,
            ipv4Only: true,
          });
        }
      }
      if (jobs.length === 0) break;

      const results = runCurlBatch(jobs);
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        const ok = results[i];
        if (job.kind === "metno") {
          const rec = parseMetNoWeather(consumeTempText(ok, job.outPath));
          if (rec) {
            mergeOpenMeteoAirQuality(rec, job.item.aqRaw);
            writeAtomic(job.item.weatherPath, JSON.stringify(rec));
          }
        } else if (job.kind === "photoDownload") {
          if (ok) commitDownloadedFile(job.outPath, job.item.jpgPath);
        } else if (job.kind === "photoSearch") {
          const raw = consumeTempText(ok, job.outPath);
          job.item.thumbUrl = parsePhotoSearchResponse(
            raw,
            job.step,
            job.item.city.lat,
            job.item.city.lon,
            job.item.photoSearch
          );
          if (!job.item.thumbUrl && job.item.photoStepIndex >= job.item.photoSteps.length) {
            if (!job.item.photoSearch.failed) {
              writeAtomic(job.item.nonePath, "none\n");
            }
          }
        }
      }
    }

    // Handle single-step photo searches that found nothing in Wave 1.
    for (let i = 0; i < active.length; i++) {
      const item = active[i];
      if (
        item.photoSteps.length > 0 &&
        item.photoStepIndex >= item.photoSteps.length &&
        !item.thumbUrl &&
        !item.photoSearch.failed &&
        !fileExists(item.jpgPath) &&
        !fileExists(item.nonePath)
      ) {
        writeAtomic(item.nonePath, "none\n");
      }
    }
  } finally {
    for (let i = 0; i < active.length; i++) {
      $.close(active[i].fd);
    }
  }
  return "";
}
