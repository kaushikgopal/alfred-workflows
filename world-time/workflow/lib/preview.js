"use strict";

// Pure HTML detail view renderer for Alfred Quick Look (Cmd+Y / Shift).
// Styled as a quiet, single-surface macOS/Alfred panel — no nested cards or chrome.

function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDurationMinutes(totalMinutes) {
  const rounded = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function formatDeltaPerDay(deltaMinutes) {
  const totalSec = Math.round(deltaMinutes * 60);
  if (Math.abs(totalSec) < 30) return "steady";
  const sign = totalSec > 0 ? "+" : "−";
  const absMin = Math.round(Math.abs(totalSec) / 60);
  return `${sign}${absMin}m/day`;
}

function formatCoords(lat, lon) {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}

const SUNRISE_SVG = `<svg class="sun-ico" width="28" height="24" viewBox="0 0 28 24" fill="none" aria-hidden="true">
  <path d="M14 2.5V8.5M14 2.5L10.8 5.7M14 2.5L17.2 5.7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M5.5 19.5H22.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
  <path d="M9 19.5A5 5 0 0 1 19 19.5" fill="#F5C451"/>
  <path d="M4.5 15.5H6.5M21.5 15.5H23.5M7.5 10.5L9 12M20.5 10.5L19 12" stroke="#F5C451" stroke-width="2" stroke-linecap="round"/>
</svg>`;

const SUNSET_SVG = `<svg class="sun-ico" width="28" height="24" viewBox="0 0 28 24" fill="none" aria-hidden="true">
  <path d="M14 8.5V2.5M14 8.5L10.8 5.3M14 8.5L17.2 5.3" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M5.5 19.5H22.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
  <path d="M9 19.5A5 5 0 0 1 19 19.5" fill="#F5C451"/>
  <path d="M4.5 15.5H6.5M21.5 15.5H23.5M7.5 10.5L9 12M20.5 10.5L19 12" stroke="#F5C451" stroke-width="2" stroke-linecap="round"/>
</svg>`;

function renderSolarSection(date, place, solar, timeFormat, iconUrl, tz) {
  if (!solar) return "";

  const tileHtml = iconUrl
    ? `<img class="phase-tile" src="${escapeHtml(iconUrl)}" alt="">`
    : "";

  let topRowHtml;
  if (solar.polar === "midnightSun") {
    topRowHtml = `<div class="sun-polar">Midnight sun · 24h daylight</div>`;
  } else if (solar.polar === "polarNight") {
    topRowHtml = `<div class="sun-polar">Polar night · Sun stays below horizon</div>`;
  } else {
    const srStr = solar.sunrise ? tz.formatTime(solar.sunrise, place.tz, timeFormat) : "—";
    const ssStr = solar.sunset ? tz.formatTime(solar.sunset, place.tz, timeFormat) : "—";
    topRowHtml = `
      <div class="sun-times">
        <span class="sun-event">${SUNRISE_SVG}<span>${escapeHtml(srStr)}</span></span>
        <span class="sun-event">${SUNSET_SVG}<span>${escapeHtml(ssStr)}</span></span>
      </div>`;
  }

  const elevStr = `Sun elevation: ${solar.elevation.toFixed(1)}° · ${solar.daylightState}`;

  const dayLen = formatDurationMinutes(solar.dayLengthMinutes);
  const delta =
    solar.dayLengthChangeMinutes !== null
      ? ` (${formatDeltaPerDay(solar.dayLengthChangeMinutes)})`
      : "";
  let nextStr = "";
  if (solar.nextEvent) {
    const minsUntil = (solar.nextEvent.date.getTime() - date.getTime()) / 60000;
    const label = solar.nextEvent.type === "sunrise" ? "Sunrise" : "Sunset";
    nextStr = ` · ${label} in ${formatDurationMinutes(minsUntil)}`;
  }

  return `
    <div class="solar">
      ${tileHtml}
      <div class="solar-body">
        ${topRowHtml}
        <div class="solar-meta">${escapeHtml(elevStr)}</div>
        <div class="solar-meta">Day length: ${escapeHtml(dayLen)}${escapeHtml(delta)}${escapeHtml(nextStr)}</div>
      </div>
    </div>`;
}

function renderDstLine(dst, timeZone, tz) {
  if (!dst) return "";
  const dir = dst.shiftMinutes > 0 ? "spring forward" : "fall back";
  const amount = formatDurationMinutes(Math.abs(dst.shiftMinutes));
  const when = tz.formatDateWithYear(dst.date, timeZone);
  const weekday = tz.formatShortWeekday(dst.date, timeZone);
  return `<div class="dst-line">Clocks ${escapeHtml(dir)} ${escapeHtml(amount)} on ${escapeHtml(weekday)}, ${escapeHtml(when)} (${escapeHtml(dst.fromAbbrev)} → ${escapeHtml(dst.toAbbrev)})</div>`;
}

function renderForecast(forecastDays) {
  if (!Array.isArray(forecastDays) || forecastDays.length === 0) return "";
  const rows = forecastDays
    .map(
      (d) => `
        <div class="fc-row">
          <div class="fc-day"><span class="fc-wd">${escapeHtml(d.weekday)}</span><span class="fc-dom">${escapeHtml(d.dayOfMonth)}</span></div>
          <div class="fc-icon" title="${escapeHtml(d.condition)}">${escapeHtml(d.icon)}</div>
          <div class="fc-track">
            <div class="fc-bar fc-${escapeHtml(d.tone)}" style="left:${d.leftPct}%;width:${d.widthPct}%">
              <span class="fc-end"><span class="fc-t">${escapeHtml(d.low)}</span><span class="fc-a">${escapeHtml(d.altLow)}</span></span>
              <span class="fc-end fc-hi"><span class="fc-t">${escapeHtml(d.high)}</span><span class="fc-a">${escapeHtml(d.altHigh)}</span></span>
            </div>
          </div>
        </div>`
    )
    .join("");
  return `<div class="forecast">${rows}</div>`;
}

function renderWeatherSection(weatherSummary, forecastDays) {
  if (!weatherSummary) return "";
  return `
    <section class="weather-block">
      <div class="weather-summary">
        <div class="weather-badge" aria-hidden="true">${escapeHtml(weatherSummary.icon)}</div>
        <div class="weather-body">
          <div class="weather-temp">${escapeHtml(weatherSummary.primaryTemp)}<span class="weather-alt">${escapeHtml(weatherSummary.altTemp)}</span></div>
          <div class="weather-meta">${escapeHtml(weatherSummary.conditionLine)}</div>
          ${
            weatherSummary.airLine
              ? `<div class="weather-meta">${escapeHtml(weatherSummary.airLine)}</div>`
              : ""
          }
        </div>
      </div>
      ${renderForecast(forecastDays)}
    </section>`;
}

function renderCityDetailHtml(model, tz) {
  const {
    date,
    place,
    contextLine,
    timeStr,
    dayBadge,
    longDate,
    flag,
    utcStr,
    abbrev,
    zoneLongName,
    dst,
    solar,
    timeFormat,
    iconUrl,
    photoUrl,
    weatherSummary,
    forecastDays,
  } = model;

  const comma = place.label.indexOf(",");
  const cityName = comma > 0 ? place.label.slice(0, comma) : place.label;
  const subName =
    comma > 0 ? place.label.slice(comma + 1).trim() : place.countryName || "";

  const cleanZoneName =
    zoneLongName && !/^GMT[+-]/.test(zoneLongName) && zoneLongName !== abbrev
      ? `${zoneLongName} (${abbrev})`
      : abbrev;
  const zoneLine =
    cleanZoneName === utcStr
      ? `${place.tz} · ${utcStr}`
      : `${place.tz} · ${cleanZoneName} · ${utcStr}`;
  const dstHtml = renderDstLine(dst, place.tz, tz);
  const solarHtml = renderSolarSection(date, place, solar, timeFormat, iconUrl, tz);
  const weatherHtml = renderWeatherSection(weatherSummary, forecastDays);
  const photoHtml = photoUrl
    ? `<img class="city-photo" src="${escapeHtml(photoUrl)}" alt="${escapeHtml(cityName)}">`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(place.label)}</title>
<style>
  :root {
    --window-bg: #18181b;
    --panel-bg: #252528;
    --panel-border: rgba(255, 255, 255, 0.1);
    --text: #ffffff;
    --muted: rgba(255, 255, 255, 0.62);
    --subtle: rgba(255, 255, 255, 0.88);
    --amber: #f5c451;
    --divider: rgba(255, 255, 255, 0.08);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    min-height: 100%;
    background: var(--window-bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  body {
    min-height: 100vh;
    padding: 28px 24px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .panel {
    width: 100%;
    max-width: 600px;
    background: var(--panel-bg);
    border: 1px solid var(--panel-border);
    border-radius: 18px;
    padding: 24px 26px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .context {
    font-size: 15px;
    font-weight: 500;
    color: var(--muted);
    margin-bottom: -8px;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 18px;
  }
  .city-photo {
    width: 210px;
    height: 140px;
    object-fit: cover;
    border-radius: 10px;
    flex-shrink: 0;
    display: block;
    background: rgba(255, 255, 255, 0.06);
  }
  .city-block { min-width: 0; flex: 1; }
  .city-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .city-titles { min-width: 0; }
  .city {
    font-size: 32px;
    font-weight: 700;
    letter-spacing: -0.025em;
    line-height: 1.1;
  }
  .country {
    font-size: 16px;
    font-weight: 400;
    color: var(--muted);
    margin-top: 2px;
  }
  .flag {
    font-size: 56px;
    line-height: 1;
    flex-shrink: 0;
  }
  .time {
    margin-top: 8px;
    font-size: 48px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.03em;
    line-height: 1.05;
  }
  .day-badge {
    font-size: 18px;
    font-weight: 600;
    color: var(--amber);
    margin-left: 8px;
    vertical-align: middle;
  }
  .date {
    margin-top: 5px;
    font-size: 17px;
    font-weight: 400;
    color: var(--subtle);
  }
  .zone-block {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding-top: 14px;
    border-top: 1px solid var(--divider);
  }
  .zone-line {
    font-size: 14.5px;
    color: var(--subtle);
    font-variant-numeric: tabular-nums;
  }
  .dst-line {
    font-size: 13.5px;
    color: var(--amber);
    font-weight: 500;
  }
  .solar {
    display: flex;
    align-items: center;
    gap: 18px;
    padding-top: 14px;
    border-top: 1px solid var(--divider);
  }
  .phase-tile {
    width: 72px;
    height: 72px;
    flex-shrink: 0;
    display: block;
  }
  .solar-body {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .sun-times {
    display: flex;
    align-items: center;
    gap: 24px;
    margin-bottom: 4px;
    flex-wrap: wrap;
  }
  .sun-event {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 24px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.015em;
    line-height: 1.1;
  }
  .sun-ico {
    color: var(--text);
    flex-shrink: 0;
    transform: translateY(-1px);
  }
  .sun-polar {
    font-size: 18px;
    font-weight: 600;
    margin-bottom: 4px;
  }
  .solar-meta {
    font-size: 14px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    line-height: 1.38;
  }
  .weather-block {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-top: 14px;
    border-top: 1px solid var(--divider);
  }
  .weather-summary {
    display: flex;
    align-items: center;
    gap: 18px;
  }
  .weather-badge {
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.07);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 40px;
    line-height: 1;
    flex-shrink: 0;
  }
  .weather-body {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .weather-temp {
    display: flex;
    align-items: baseline;
    gap: 4px;
    margin-bottom: 4px;
    font-size: 24px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.015em;
    line-height: 1.1;
    color: var(--text);
  }
  .weather-alt {
    font-size: 16px;
    font-weight: 400;
    color: var(--muted);
  }
  .weather-meta {
    font-size: 14px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    line-height: 1.38;
  }
  .forecast {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .fc-row {
    display: grid;
    grid-template-columns: 40px 34px 1fr;
    align-items: center;
    gap: 12px;
  }
  .fc-day {
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .fc-wd { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .fc-dom { font-size: 12px; color: var(--muted); }
  .fc-icon {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.06);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 19px;
  }
  .fc-track { position: relative; height: 40px; }
  .fc-bar {
    position: absolute;
    top: 0;
    bottom: 0;
    border-radius: 9px;
    padding: 0 10px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: #1c1c1e;
    font-variant-numeric: tabular-nums;
  }
  .fc-cold { background: #9cc9f5; }
  .fc-cool { background: #74efc4; }
  .fc-mild { background: #f7dd8d; }
  .fc-hot { background: #f6a86b; }
  .fc-end { display: flex; flex-direction: column; line-height: 1.05; }
  .fc-hi { align-items: flex-end; }
  .fc-t { font-size: 16px; font-weight: 600; }
  .fc-a { font-size: 11.5px; font-weight: 500; opacity: 0.72; }
</style>
</head>
<body>
  <main class="panel">
    <div class="context">${escapeHtml(contextLine)}</div>
    <section class="header">
      ${photoHtml}
      <div class="city-block">
        <div class="city-top">
          <div class="city-titles">
            <div class="city">${escapeHtml(cityName)}</div>
            ${subName ? `<div class="country">${escapeHtml(subName)}</div>` : ""}
          </div>
          <div class="flag">${escapeHtml(flag)}</div>
        </div>
        <div class="time">${escapeHtml(timeStr)}${dayBadge ? `<span class="day-badge">${escapeHtml(dayBadge.trim())}</span>` : ""}</div>
        <div class="date">${escapeHtml(longDate)}</div>
      </div>
    </section>

    ${solarHtml}
    ${weatherHtml}

    <section class="zone-block">
      <div class="zone-line">${escapeHtml(zoneLine)}</div>
      ${dstHtml}
    </section>
  </main>
</body>
</html>`;
}

const previewModule = {
  renderCityDetailHtml,
  formatDurationMinutes,
  formatDeltaPerDay,
  formatCoords,
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = previewModule;
}
