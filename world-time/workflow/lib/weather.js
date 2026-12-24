"use strict";

// Pure weather, AQI, and pollen formatting helpers for Open-Meteo responses.

const WMO_CODES = {
  0: ["☀️", "Clear sky"],
  1: ["🌤️", "Mainly clear"],
  2: ["⛅", "Partly cloudy"],
  3: ["☁️", "Overcast"],
  45: ["🌫️", "Fog"],
  48: ["🌫️", "Rime fog"],
  51: ["🌦️", "Light drizzle"],
  53: ["🌦️", "Drizzle"],
  55: ["🌧️", "Dense drizzle"],
  56: ["🌧️", "Freezing drizzle"],
  57: ["🌧️", "Heavy freezing drizzle"],
  61: ["🌦️", "Light rain"],
  63: ["🌧️", "Rain"],
  65: ["🌧️", "Heavy rain"],
  66: ["🌧️", "Freezing rain"],
  67: ["🌧️", "Heavy freezing rain"],
  71: ["🌨️", "Light snow"],
  73: ["🌨️", "Snow"],
  75: ["❄️", "Heavy snow"],
  77: ["🌨️", "Snow grains"],
  80: ["🌦️", "Light showers"],
  81: ["🌧️", "Showers"],
  82: ["⛈️", "Heavy showers"],
  85: ["🌨️", "Snow showers"],
  86: ["❄️", "Heavy snow showers"],
  95: ["⛈️", "Thunderstorm"],
  96: ["⛈️", "Thunderstorm w/ hail"],
  99: ["⛈️", "Severe thunderstorm"],
};

function describeWmoCode(code) {
  const entry = WMO_CODES[code];
  return entry ? { icon: entry[0], label: entry[1] } : { icon: "🌡️", label: "Weather" };
}

function describeMetNoSymbol(symbolCode) {
  if (!symbolCode) return { icon: "🌡️", label: "Weather" };
  const base = String(symbolCode).split("_")[0];
  if (base === "clearsky") return { icon: "☀️", label: "Clear" };
  if (base === "fair") return { icon: "🌤️", label: "Mostly clear" };
  if (base === "partlycloudy") return { icon: "⛅", label: "Partly cloudy" };
  if (base === "cloudy") return { icon: "☁️", label: "Cloudy" };
  if (base === "fog") return { icon: "🌫️", label: "Fog" };
  if (base.includes("thunder")) return { icon: "⛈️", label: "Thunderstorm" };
  if (base.includes("sleet")) return { icon: "🌨️", label: "Sleet" };
  if (base.includes("snow")) return { icon: "❄️", label: "Snow" };
  if (base.includes("heavyrain")) return { icon: "🌧️", label: "Heavy rain" };
  if (base.includes("lightrain") || base.includes("rainshowers")) return { icon: "🌦️", label: "Light rain" };
  if (base.includes("rain")) return { icon: "🌧️", label: "Rain" };
  return { icon: "🌡️", label: "Weather" };
}

function formatTemp(celsius, unit) {
  if (typeof celsius !== "number" || !Number.isFinite(celsius)) return "—";
  if (unit === "C") return `${Math.round(celsius)}°C`;
  const f = (celsius * 9) / 5 + 32;
  if (unit === "both") return `${Math.round(f)}°F / ${Math.round(celsius)}°C`;
  return `${Math.round(f)}°F`;
}

function formatShortTemp(celsius, unit) {
  if (typeof celsius !== "number" || !Number.isFinite(celsius)) return "—";
  const val = unit === "C" ? celsius : (celsius * 9) / 5 + 32;
  return `${Math.round(val)}°`;
}

function describeUsAqi(aqi) {
  if (typeof aqi !== "number" || !Number.isFinite(aqi)) return null;
  const n = Math.round(aqi);
  let label = "Hazardous";
  if (n <= 50) label = "Good";
  else if (n <= 100) label = "Moderate";
  else if (n <= 150) label = "Sensitive";
  else if (n <= 200) label = "Unhealthy";
  else if (n <= 300) label = "Very Unhealthy";
  return { value: n, label };
}

function summarizePollen(pollenMap) {
  if (!pollenMap || typeof pollenMap !== "object") return null;
  const entries = [
    ["Alder", pollenMap.alder],
    ["Birch", pollenMap.birch],
    ["Grass", pollenMap.grass],
    ["Mugwort", pollenMap.mugwort],
    ["Olive", pollenMap.olive],
    ["Ragweed", pollenMap.ragweed],
  ].filter(([, v]) => typeof v === "number" && Number.isFinite(v));

  if (entries.length === 0) return null;

  let maxVal = -1;
  let maxName = "";
  for (let i = 0; i < entries.length; i++) {
    if (entries[i][1] > maxVal) {
      maxVal = entries[i][1];
      maxName = entries[i][0];
    }
  }

  let level = "Low";
  if (maxVal >= 100) level = "Very High";
  else if (maxVal >= 50) level = "High";
  else if (maxVal >= 15) level = "Moderate";

  return {
    level,
    dominant: maxVal >= 15 ? maxName : null,
    peakGrains: Math.round(maxVal),
  };
}

function upiCategory(value, category) {
  if (category) return category;
  if (value >= 5) return "Very High";
  if (value >= 4) return "High";
  if (value >= 3) return "Moderate";
  if (value >= 2) return "Low";
  if (value >= 1) return "Very Low";
  return "None";
}

function formatGooglePollenCompact(googlePollen) {
  if (!googlePollen) return null;
  if (Array.isArray(googlePollen.types) && googlePollen.types.length > 0) {
    const anyActive = googlePollen.types.some((t) => typeof t.value === "number" && t.value > 0);
    if (!anyActive) {
      return "Pollen: None";
    }
    const parts = googlePollen.types.map((t) => {
      const cat = upiCategory(t.value, t.category);
      return `${t.name} ${cat}`;
    });
    const plants = Array.isArray(googlePollen.plants)
      ? googlePollen.plants.filter((p) => p && p.value >= 3).map((p) => p.name)
      : [];
    const base = `Pollen: ${parts.join(" · ")}`;
    return plants.length > 0 ? `${base} (${plants.join(", ")})` : base;
  }
  if (googlePollen.level) {
    return googlePollen.dominant
      ? `Pollen: ${googlePollen.level} (${googlePollen.dominant})`
      : `Pollen: ${googlePollen.level}`;
  }
  return null;
}

function formatOpenMeteoPollenCompact(pollenMap) {
  const summary = summarizePollen(pollenMap);
  if (!summary) return null;
  const species = [
    ["Alder", pollenMap.alder],
    ["Birch", pollenMap.birch],
    ["Grass", pollenMap.grass],
    ["Mugwort", pollenMap.mugwort],
    ["Olive", pollenMap.olive],
    ["Ragweed", pollenMap.ragweed],
  ]
    .filter(([, v]) => typeof v === "number" && Number.isFinite(v) && v >= 1)
    .sort((a, b) => b[1] - a[1]);

  if (species.length === 0) {
    return `Pollen: ${summary.level}`;
  }
  const top = species
    .slice(0, 2)
    .map(([name, val]) => `${name} ${Math.round(val)}`)
    .join(", ");
  return `Pollen: ${summary.level} (${top} gr/m³)`;
}


function formatWeatherSummary(data, tempUnit) {
  if (!data || typeof data.tempC !== "number") return null;
  const cond =
    typeof data.weatherCode === "number"
      ? describeWmoCode(data.weatherCode)
      : describeMetNoSymbol(data.metSymbol);
  const unit = tempUnit || "F";
  const cVal = Math.round(data.tempC);
  const fVal = Math.round((data.tempC * 9) / 5 + 32);
  const primaryTemp = unit === "C" ? `${cVal}°C` : `${fVal}°F`;
  const altTemp = unit === "C" ? `/${fVal}°F` : `/${cVal}°C`;

  const rangeParts = [];
  if (typeof data.highC === "number" && typeof data.lowC === "number") {
    rangeParts.push(`H ${formatShortTemp(data.highC, unit)} L ${formatShortTemp(data.lowC, unit)}`);
  }
  if (typeof data.feelsLikeC === "number" && Math.abs(data.feelsLikeC - data.tempC) >= 2) {
    rangeParts.push(`Feels ${formatShortTemp(data.feelsLikeC, unit)}`);
  }

  const airParts = [];
  const aqi = describeUsAqi(data.usAqi);
  if (aqi) {
    airParts.push(`AQI ${aqi.value} (${aqi.label})`);
  }
  const pollenText =
    formatGooglePollenCompact(data.googlePollen) || formatOpenMeteoPollenCompact(data.pollen);
  if (pollenText) {
    airParts.push(pollenText);
  }

  return {
    icon: cond.icon,
    primaryTemp,
    altTemp,
    condition: cond.label,
    rangeText: rangeParts.join(" · "),
    airLine: airParts.join(" · "),
    // Legacy convenience strings
    main: `${cond.icon} ${primaryTemp}${altTemp} · ${cond.label}`,
    secondary: rangeParts.join(" · "),
    pollenLine: pollenText,
  };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Keeps the low and high labels readable inside the narrowest bar.
const MIN_BAR_PCT = 40;

// Bar tone follows the day's high: cold, cool, mild, hot.
function forecastTone(highC) {
  if (highC < 0) return "cold";
  if (highC < 15) return "cool";
  if (highC < 27) return "mild";
  return "hot";
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

// Turns cached daily highs and lows into rows for a range chart that shares one
// scale across the week. Dates are the city's local YYYY-MM-DD strings.
function formatDailyForecast(daily, tempUnit) {
  if (!Array.isArray(daily)) return [];
  const days = daily.filter(
    (d) =>
      d &&
      /^\d{4}-\d{2}-\d{2}$/.test(d.date) &&
      isFiniteNumber(d.highC) &&
      isFiniteNumber(d.lowC) &&
      d.highC >= d.lowC
  );
  if (days.length === 0) return [];

  const weekLow = Math.min(...days.map((d) => d.lowC));
  const weekHigh = Math.max(...days.map((d) => d.highC));
  const range = weekHigh - weekLow;
  const scale = (c) => (range > 0 ? ((c - weekLow) / range) * (100 - MIN_BAR_PCT) : 0);
  const unit = tempUnit === "C" ? "C" : "F";
  const altUnit = unit === "C" ? "F" : "C";

  return days.map((d) => {
    const [y, m, day] = d.date.split("-").map(Number);
    const cond = describeWmoCode(d.weatherCode);
    const left = scale(d.lowC);
    const right = scale(d.highC) + MIN_BAR_PCT;
    return {
      weekday: WEEKDAYS[new Date(Date.UTC(y, m - 1, day)).getUTCDay()],
      dayOfMonth: String(day),
      icon: cond.icon,
      condition: cond.label,
      low: formatShortTemp(d.lowC, unit),
      high: formatShortTemp(d.highC, unit),
      altLow: formatShortTemp(d.lowC, altUnit),
      altHigh: formatShortTemp(d.highC, altUnit),
      leftPct: Number(left.toFixed(1)),
      widthPct: Number((right - left).toFixed(1)),
      tone: forecastTone(d.highC),
    };
  });
}

const weatherModule = {
  describeWmoCode,
  describeMetNoSymbol,
  formatTemp,
  describeUsAqi,
  summarizePollen,
  formatWeatherSummary,
  formatDailyForecast,
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = weatherModule;
}
