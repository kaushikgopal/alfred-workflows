"use strict";

// Pure offline place search and ranking over data/places.json.

function normalizeQuery(text) {
  if (!text) return "";
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[._]+/g, " ")
    .replace(/[^a-z0-9/+\-\s,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Keep the readable prefix short, but hash every field before truncating it.
function placeCacheKey(place) {
  const identity = JSON.stringify([
    place.label, place.countryCode, place.countryName, place.tz, place.lat, place.lon,
  ]);
  const hashes = [2166136261, 2246822507, 3266489909, 668265263];
  for (let i = 0; i < identity.length; i++) {
    for (let j = 0; j < hashes.length; j++) {
      hashes[j] = Math.imul(hashes[j] ^ identity.charCodeAt(i), 16777619);
    }
  }
  const suffix = hashes.map((hash) => (hash >>> 0).toString(16).padStart(8, "0")).join("");
  const prefix = `${place.label}-${place.tz}`.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 47);
  return prefix ? `${prefix}-${suffix}` : suffix;
}

function createPlaceIndex(raw) {
  const tzs = raw.tzs || [];
  const tzCoords = raw.tzCoords || [];
  const countries = raw.countries || {};
  const cities = raw.cities || [];
  const aliases = raw.aliases || {};
  const multiZoneCountries = raw.multiZoneCountries || {};

  // Pre-build normalized lookup structures once per run (~2ms)
  const countryList = [];
  const countryByNorm = new Map();
  for (const cc of Object.keys(countries)) {
    const row = countries[cc];
    const [name, tzIdx] = row;
    const lat = row.length >= 4 ? row[2] : null;
    const lon = row.length >= 4 ? row[3] : null;
    const norm = normalizeQuery(name);
    const entry = { cc, name, norm, tz: tzs[tzIdx], lat, lon };
    countryList.push(entry);
    countryByNorm.set(norm, entry);
  }

  const tzByNorm = new Map();
  const tzCoordsByName = new Map();
  for (let i = 0; i < tzs.length; i++) {
    tzByNorm.set(tzs[i].toLowerCase(), tzs[i]);
    if (tzCoords[i] && tzCoords[i].length === 2) {
      tzCoordsByName.set(tzs[i], { lat: tzCoords[i][0], lon: tzCoords[i][1] });
    }
  }

  const aliasEntries = [];
  for (const key of Object.keys(aliases)) {
    const row = aliases[key];
    const [label, cc, tzIdx] = row;
    const lat = row.length >= 5 ? row[3] : null;
    const lon = row.length >= 5 ? row[4] : null;
    aliasEntries.push({ key, label, cc, tz: tzs[tzIdx], lat, lon });
  }

  function getCoordsForTz(tz) {
    return tzCoordsByName.get(tz) || null;
  }

  function makePlace(label, cc, tz, countryName, lat, lon) {
    const resolvedCountry = countryName || (cc && countries[cc] ? countries[cc][0] : "");
    let finalLat = typeof lat === "number" ? lat : null;
    let finalLon = typeof lon === "number" ? lon : null;
    if (finalLat === null || finalLon === null) {
      const fallback = getCoordsForTz(tz);
      if (fallback) {
        finalLat = fallback.lat;
        finalLon = fallback.lon;
      }
    }
    return {
      label,
      countryCode: cc || "",
      countryName: resolvedCountry,
      tz,
      lat: finalLat,
      lon: finalLon,
    };
  }

  function formatCityDisplay(name, cc) {
    const cname = cc && countries[cc] ? countries[cc][0] : "";
    return cname ? `${name}, ${cname}` : name;
  }

  function expandCountry(entry) {
    const multi = multiZoneCountries[entry.cc];
    if (multi && multi.length > 0) {
      return multi.map((row) =>
        makePlace(
          `${row[0]}, ${entry.name}`,
          entry.cc,
          tzs[row[1]],
          entry.name,
          row.length >= 4 ? row[2] : null,
          row.length >= 4 ? row[3] : null
        )
      );
    }
    return [makePlace(entry.name, entry.cc, entry.tz, entry.name, entry.lat, entry.lon)];
  }

  /**
   * Search for places matching `rawQuery`. Returns up to `limit` ranked results.
   */
  function searchPlaces(rawQuery, limit = 8) {
    const q = normalizeQuery(rawQuery);
    if (!q) return [];

    // Check for "city, country" or "city country" split
    let cityPart = q;
    let countryFilterCc = null;
    if (q.includes(",")) {
      const [left, right] = q.split(",").map((s) => s.trim());
      if (left && right) {
        const ccUpper = right.toUpperCase();
        if (countries[ccUpper]) {
          cityPart = left;
          countryFilterCc = ccUpper;
        } else if (countryByNorm.has(right)) {
          cityPart = left;
          countryFilterCc = countryByNorm.get(right).cc;
        }
      }
    }

    const candidates = [];
    const seen = new Set();

    function push(place, score) {
      const dedupKey = `${place.label.toLowerCase()}|${place.tz}`;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);
      candidates.push({ place, score });
    }

    // 1. Exact IANA timezone (e.g. "Asia/Kolkata")
    const ianaExact = tzByNorm.get(q.replace(/\s+/g, "_"));
    if (ianaExact) {
      const cityLabel = ianaExact.split("/").pop().replace(/_/g, " ");
      push(makePlace(cityLabel, "", ianaExact, ""), 1000);
    }

    // 2. Exact alias match (e.g. "sf", "ist", "ldn", "jfk", "uk", "usa")
    if (aliases[q]) {
      const row = aliases[q];
      const [label, cc, tzIdx] = row;
      const lat = row.length >= 5 ? row[3] : null;
      const lon = row.length >= 5 ? row[4] : null;
      if ((q === "us" || q === "usa") && multiZoneCountries.US) {
        const entry = countryByNorm.get("united states");
        if (entry) {
          const expanded = expandCountry(entry);
          expanded.forEach((p, idx) => push(p, 980 - idx));
        }
      } else {
        push(makePlace(label, cc, tzs[tzIdx], "", lat, lon), 990);
      }
    }

    // 3. Exact country match (e.g. "india", "china", "japan", "united states")
    const exactCountry = countryByNorm.get(q);
    if (exactCountry) {
      const expanded = expandCountry(exactCountry);
      expanded.forEach((p, idx) => push(p, 970 - idx));
    }

    // 4. Scan cities (already sorted by population descending!)
    const target = cityPart;
    const isShort = target.length <= 2;
    let exactCityCount = 0;
    let prefixCityCount = 0;
    let containsCityCount = 0;

    function cityNorm(row) {
      const last = row[row.length - 1];
      return typeof last === "string" && row.length >= 4 && row.length !== 5
        ? last
        : row[0].toLowerCase();
    }

    function cityLat(row) {
      return row.length >= 5 && typeof row[3] === "number" ? row[3] : null;
    }

    function cityLon(row) {
      return row.length >= 5 && typeof row[4] === "number" ? row[4] : null;
    }

    for (let i = 0; i < cities.length; i++) {
      const row = cities[i];
      const name = row[0];
      const cc = row[1];
      const tzIdx = row[2];
      const norm = cityNorm(row);

      if (countryFilterCc && cc !== countryFilterCc) continue;

      // Population bonus: earlier rows have higher population (0..120 range)
      const popBonus = Math.max(0, 120 - Math.floor(i / 110));

      if (norm === target) {
        push(
          makePlace(formatCityDisplay(name, cc), cc, tzs[tzIdx], "", cityLat(row), cityLon(row)),
          950 + popBonus
        );
        exactCityCount++;
        if (exactCityCount >= 6) continue;
      } else if (norm.startsWith(target)) {
        if (prefixCityCount < 20) {
          push(
            makePlace(formatCityDisplay(name, cc), cc, tzs[tzIdx], "", cityLat(row), cityLon(row)),
            700 + popBonus
          );
          prefixCityCount++;
        }
      } else if (!isShort && containsCityCount < 10) {
        const idx = norm.indexOf(target);
        if (idx > 0 && norm[idx - 1] === " ") {
          push(
            makePlace(formatCityDisplay(name, cc), cc, tzs[tzIdx], "", cityLat(row), cityLon(row)),
            520 + popBonus
          );
          containsCityCount++;
        }
      }
    }

    // 5. Prefix matches on countries (e.g. "ind" -> India, Indonesia)
    if (!countryFilterCc && q.length >= 2) {
      for (let i = 0; i < countryList.length; i++) {
        const c = countryList[i];
        if (c.norm !== q && c.norm.startsWith(q)) {
          push(makePlace(c.name, c.cc, c.tz, c.name, c.lat, c.lon), 780);
        }
      }
    }

    // 6. Prefix matches on aliases (only for length >= 2 to avoid noise)
    if (!countryFilterCc && q.length >= 2) {
      for (let i = 0; i < aliasEntries.length; i++) {
        const a = aliasEntries[i];
        if (a.key !== q && a.key.startsWith(q)) {
          push(makePlace(a.label, a.cc, a.tz, "", a.lat, a.lon), 740);
        }
      }
    }

    // 7. Substring fallback on cities if we still have very few results
    if (candidates.length < 3 && target.length >= 3) {
      let subCount = 0;
      for (let i = 0; i < cities.length && subCount < 8; i++) {
        const row = cities[i];
        const name = row[0];
        const cc = row[1];
        const tzIdx = row[2];
        const norm = cityNorm(row);
        if (countryFilterCc && cc !== countryFilterCc) continue;
        if (norm.includes(target)) {
          const popBonus = Math.max(0, 80 - Math.floor(i / 160));
          push(
            makePlace(formatCityDisplay(name, cc), cc, tzs[tzIdx], "", cityLat(row), cityLon(row)),
            350 + popBonus
          );
          subCount++;
        }
      }
    }

    // 8. If query is "city country" without comma (e.g. "hyderabad pakistan" or "paris texas")
    if (candidates.length === 0 && !countryFilterCc && q.includes(" ")) {
      const tokens = q.split(" ");
      for (let split = tokens.length - 1; split >= 1; split--) {
        const left = tokens.slice(0, split).join(" ");
        const right = tokens.slice(split).join(" ");
        const ccUpper = right.toUpperCase();
        let matchedCc = null;
        if (countries[ccUpper]) matchedCc = ccUpper;
        else if (countryByNorm.has(right)) matchedCc = countryByNorm.get(right).cc;
        else if (aliases[right] && aliases[right][1]) matchedCc = aliases[right][1];

        if (matchedCc) {
          for (let i = 0; i < cities.length; i++) {
            const row = cities[i];
            if (row[1] !== matchedCc) continue;
            const norm = cityNorm(row);
            if (norm === left || norm.startsWith(left)) {
              const popBonus = Math.max(0, 100 - Math.floor(i / 130));
              push(
                makePlace(
                  formatCityDisplay(row[0], row[1]),
                  row[1],
                  tzs[row[2]],
                  "",
                  cityLat(row),
                  cityLon(row)
                ),
                (norm === left ? 900 : 680) + popBonus
              );
            }
          }
          if (candidates.length > 0) break;
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, limit).map((c) => c.place);
  }

  /**
   * Resolve a place query to its single best match, or null if not found.
   */
  function resolvePlace(rawQuery) {
    const matches = searchPlaces(rawQuery, 1);
    return matches.length > 0 ? matches[0] : null;
  }

  return { searchPlaces, resolvePlace, normalizeQuery, getCoordsForTz };
}

const placesModule = { createPlaceIndex, normalizeQuery, placeCacheKey };

if (typeof module !== "undefined" && module.exports) {
  module.exports = placesModule;
}
