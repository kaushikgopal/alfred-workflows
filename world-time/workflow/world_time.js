#!/usr/bin/env osascript -l JavaScript
"use strict";

ObjC.import("Foundation");

function readUtf8(filePath) {
  const nsStr = $.NSString.stringWithContentsOfFileEncodingError(
    filePath,
    $.NSUTF8StringEncoding,
    null
  );
  if (!nsStr || nsStr.isNil()) {
    throw new Error("Could not read file: " + filePath);
  }
  return nsStr.js;
}

function loadCommonJs(filePath) {
  const src = readUtf8(filePath);
  const mod = { exports: {} };
  const fn = new Function("module", "exports", src);
  fn(mod, mod.exports);
  return mod.exports;
}

function getEnv(name, fallback) {
  const env = $.NSProcessInfo.processInfo.environment;
  const val = env.objectForKey(name);
  if (!val || val.isNil()) return fallback;
  return val.js;
}

function ensureCacheSchema(cacheBase, contract) {
  const fm = $.NSFileManager.defaultManager;
  const marker = cacheBase + "/" + contract.paths.schemaMarker;
  if (fm.fileExistsAtPath(marker)) {
    try {
      if (readUtf8(marker).trim() === contract.schemaVersion) return;
    } catch (_) {
      // Fall through and reset stale weather/pollen caches
    }
  }
  fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(cacheBase, true, $(), $());
  fm.removeItemAtPathError(cacheBase + "/" + contract.paths.weather, $());
  fm.removeItemAtPathError(cacheBase + "/" + contract.paths.pollen, $());
  $(contract.schemaVersion).writeToFileAtomicallyEncodingError(
    marker,
    true,
    $.NSUTF8StringEncoding,
    $()
  );
}

function fileAgeMs(path) {
  const attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError(path, $());
  if (!attrs || attrs.isNil()) return Infinity;
  const mod = attrs.objectForKey($.NSFileModificationDate);
  if (!mod || mod.isNil()) return Infinity;
  return Date.now() - mod.timeIntervalSince1970 * 1000;
}

function makeCacheDir() {
  return (
    getEnv("alfred_workflow_cache", "") ||
    $.NSTemporaryDirectory().js.replace(/\/$/, "") + "/kau.sh.alfred.worldtime"
  );
}

function makePreviewWriter(cacheBase, contract) {
  const fm = $.NSFileManager.defaultManager;
  const previewDir = cacheBase + "/" + contract.paths.previews;
  let dirReady = false;

  return function writePreview(slug, html) {
    if (!dirReady) {
      fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
        previewDir,
        true,
        $(),
        $()
      );
      dirReady = true;
    }
    const filePath = previewDir + "/" + slug + ".html";
    const ok = $(html).writeToFileAtomicallyEncodingError(
      filePath,
      true,
      $.NSUTF8StringEncoding,
      $()
    );
    if (!ok) return null;
    return $.NSURL.fileURLWithPath(filePath).absoluteString.js;
  };
}

function spawnBackgroundFetch(cwd, cacheBase, pendingCities) {
  if (!pendingCities || pendingCities.length === 0) return;
  try {
    const task = $.NSTask.alloc.init;
    task.executableURL = $.NSURL.fileURLWithPath("/usr/bin/osascript");
    task.arguments = $([
      "-l",
      "JavaScript",
      cwd + "/fetch_meta.js",
      cacheBase,
      JSON.stringify(pendingCities),
    ]);
    task.standardInput = $.NSFileHandle.fileHandleWithNullDevice;
    task.standardOutput = $.NSFileHandle.fileHandleWithNullDevice;
    task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
    task.launchAndReturnError($());
  } catch (_) {
    // Non-fatal: previews still work fully offline
  }
}

function readDataUri(filePath, mimeType) {
  const data = $.NSData.dataWithContentsOfFile(filePath);
  if (!data || data.isNil()) return "";
  const b64 = data.base64EncodedStringWithOptions(0);
  if (!b64 || b64.isNil()) return "";
  return `data:${mimeType};base64,${b64.js}`;
}

function parseCustomPhotos(raw) {
  const map = new Map();
  if (typeof raw !== "string" || !raw.trim()) return map;
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key && (val.startsWith("https://") || val.startsWith("http://") || val.startsWith("file://"))) {
      map.set(key, val);
    }
  }
  return map;
}

function run(argv) {
  const query = argv && argv.length > 0 ? argv.join(" ") : "";
  const cwd = $.NSFileManager.defaultManager.currentDirectoryPath.js;
  const cacheContract = JSON.parse(readUtf8(cwd + "/cache-contract.json"));

  const tz = loadCommonJs(cwd + "/lib/tz.js");
  const sun = loadCommonJs(cwd + "/lib/sun.js");
  const weather = loadCommonJs(cwd + "/lib/weather.js");
  const preview = loadCommonJs(cwd + "/lib/preview.js");
  const places = loadCommonJs(cwd + "/lib/places.js");
  const parser = loadCommonJs(cwd + "/lib/parser.js");
  const alfred = loadCommonJs(cwd + "/lib/alfred.js");

  const rawData = JSON.parse(readUtf8(cwd + "/data/places.json"));
  const placeIndex = places.createPlaceIndex(rawData);

  const config = {
    homeLocation: getEnv("home_location", ""),
    pinnedLocations: getEnv("pinned_locations", ""),
    timeFormat: getEnv("time_format", "12h"),
    liveRefresh: getEnv("live_refresh", "1") !== "0",
  };
  const tempUnit = getEnv("temp_unit", "F");
  const fetchExtras = getEnv("fetch_city_extras", "1") !== "0";
  const hasGooglePollenKey = getEnv("google_pollen_api_key", "").trim().length > 0;
  const customPhotos = parseCustomPhotos(getEnv("custom_city_photos", ""));

  const cacheBase = makeCacheDir();
  ensureCacheSchema(cacheBase, cacheContract);
  const iconDataCache = new Map();
  function resolveIconUrl(iconRel) {
    if (!iconRel) return "";
    if (iconDataCache.has(iconRel)) return iconDataCache.get(iconRel);
    const uri = readDataUri(cwd + "/" + iconRel, "image/png");
    iconDataCache.set(iconRel, uri);
    return uri;
  }

  const fm = $.NSFileManager.defaultManager;
  const imagesDir = cacheBase + "/" + cacheContract.paths.images;
  const weatherDir = cacheBase + "/" + cacheContract.paths.weather;
  const pollenDir = cacheBase + "/" + cacheContract.paths.pollen;
  const writePreview = makePreviewWriter(cacheBase, cacheContract);
  const pendingBySlug = new Map();
  const trimmedQuery = query.trim();
  const allowFetch = fetchExtras && (trimmedQuery.length === 0 || trimmedQuery.length >= 3);
  const maxPending = trimmedQuery.length === 0 ? 8 : 2;

  function getCityMeta(slug, place) {
    let photoUrl = "";
    let weatherData = null;

    const comma = place.label.indexOf(",");
    const cityShort = comma > 0 ? place.label.slice(0, comma).trim() : place.label;
    const customPhoto =
      customPhotos.get(place.label.toLowerCase()) ||
      customPhotos.get(cityShort.toLowerCase()) ||
      "";

    const jpgPath = imagesDir + "/" + slug + cacheContract.files.photo;
    const nonePath = imagesDir + "/" + slug + cacheContract.files.noPhoto;
    const overridePath = imagesDir + "/" + slug + cacheContract.files.override;
    let needPhoto = false;
    let existingOverride = "";
    if (fm.fileExistsAtPath(overridePath)) {
      try {
        existingOverride = readUtf8(overridePath).trim();
      } catch (_) {
        existingOverride = "";
      }
    }

    if (customPhoto && customPhoto !== existingOverride) {
      needPhoto = true;
    } else if (!customPhoto && existingOverride) {
      needPhoto = true;
    }

    if (fm.fileExistsAtPath(jpgPath)) {
      photoUrl = readDataUri(jpgPath, "image/jpeg");
    } else if (
      place.tz !== "UTC" &&
      (customPhoto || !fm.fileExistsAtPath(nonePath) || fileAgeMs(nonePath) >= cacheContract.ttlMs.noPhoto)
    ) {
      needPhoto = true;
    }

    const weatherPath = weatherDir + "/" + slug + cacheContract.files.weather;
    let needWeather = false;
    let needGooglePollen = false;
    if (typeof place.lat === "number" && typeof place.lon === "number") {
      if (fm.fileExistsAtPath(weatherPath)) {
        try {
          weatherData = JSON.parse(readUtf8(weatherPath));
        } catch (_) {
          weatherData = null;
        }
        if (fileAgeMs(weatherPath) >= cacheContract.ttlMs.weather) {
          needWeather = true;
        }
      } else {
        needWeather = true;
      }

      if (hasGooglePollenKey) {
        const pollenPath = pollenDir + "/" + slug + cacheContract.files.pollen;
        if (fm.fileExistsAtPath(pollenPath)) {
          try {
            const pRec = JSON.parse(readUtf8(pollenPath));
            if (pRec && pRec.data && weatherData) {
              weatherData.googlePollen = pRec.data;
            }
          } catch (_) {
            // Ignore malformed pollen cache
          }
          if (fileAgeMs(pollenPath) >= cacheContract.ttlMs.pollen) {
            needGooglePollen = true;
          }
        } else {
          needGooglePollen = true;
        }
      }
    }

    if (
      allowFetch &&
      (needPhoto || needWeather || needGooglePollen) &&
      !pendingBySlug.has(slug) &&
      pendingBySlug.size < maxPending
    ) {
      pendingBySlug.set(slug, {
        slug,
        city: cityShort,
        country: place.countryName || "",
        lat: place.lat,
        lon: place.lon,
        customPhoto: customPhoto || null,
        needPhoto,
        needWeather,
        needGooglePollen,
      });
    }

    return { photoUrl, weather: weatherData };
  }

  function renderPreviewUrl(model) {
    const slug = places.placeCacheKey(model.place);
    const meta = getCityMeta(slug, model.place);
    if (meta) {
      if (meta.photoUrl) model.photoUrl = meta.photoUrl;
      if (meta.weather) {
        model.weatherSummary = weather.formatWeatherSummary(meta.weather, tempUnit);
        model.forecastDays = weather.formatDailyForecast(meta.weather.daily, tempUnit);
      }
    }
    const html = preview.renderCityDetailHtml(model, tz);
    return writePreview(slug, html);
  }

  const result = alfred.evaluateQuery(query, new Date(), config, placeIndex, {
    tz,
    sun,
    parser,
    resolveIconUrl,
    renderPreviewUrl,
  });

  if (allowFetch && pendingBySlug.size > 0) {
    spawnBackgroundFetch(cwd, cacheBase, Array.from(pendingBySlug.values()));
    // Re-run quickly while background metadata is in flight so Quick Look previews
    // pick up freshly cached weather/photos in ~1s instead of waiting 10s (or never).
    const prevQuery = getEnv("_wt_fetch_query", "");
    const prevRetries = parseInt(getEnv("_wt_fetch_retries", "0"), 10) || 0;
    const retries = prevQuery === trimmedQuery ? prevRetries + 1 : 1;
    if (retries <= 5) {
      result.rerun = typeof result.rerun === "number" ? Math.min(result.rerun, 0.8) : 0.8;
      result.variables = Object.assign({}, result.variables, {
        _wt_fetch_query: trimmedQuery,
        _wt_fetch_retries: String(retries),
      });
    }
  }

  return JSON.stringify(result);
}
