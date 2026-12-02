"use strict";

// Pure offline NOAA solar calculator (after Meeus, "Astronomical Algorithms").
// Accurate to ~1 minute for sunrise/sunset, zero dependencies, works in JXA and Node.

const HORIZON_DEG = -0.833;
const DAY_MS = 86400000;
const MINUTE_MS = 60000;
const RAD = Math.PI / 180;

const sinDeg = (x) => Math.sin(x * RAD);
const cosDeg = (x) => Math.cos(x * RAD);

const DAYLIGHT_BANDS = [
  [6, "Daylight"],
  [HORIZON_DEG, "Golden Hour"],
  [-6, "Civil Twilight"],
  [-12, "Nautical Twilight"],
  [-18, "Astronomical Twilight"],
];

function solarCoordinates(date) {
  const t = (date.getTime() / DAY_MS + 2440587.5 - 2451545) / 36525;
  const meanLongitude = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360;
  const meanAnomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const centre =
    sinDeg(meanAnomaly) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    sinDeg(2 * meanAnomaly) * (0.019993 - 0.000101 * t) +
    sinDeg(3 * meanAnomaly) * 0.000289;
  const omega = 125.04 - 1934.136 * t;
  const apparentLongitude = meanLongitude + centre - 0.00569 - 0.00478 * sinDeg(omega);
  const meanObliquity =
    23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = meanObliquity + 0.00256 * cosDeg(omega);

  const declination = Math.asin(sinDeg(obliquity) * sinDeg(apparentLongitude)) / RAD;
  const y = Math.tan((obliquity / 2) * RAD) ** 2;
  const equationOfTime =
    (4 / RAD) *
    (y * sinDeg(2 * meanLongitude) -
      2 * eccentricity * sinDeg(meanAnomaly) +
      4 * eccentricity * y * sinDeg(meanAnomaly) * cosDeg(2 * meanLongitude) -
      0.5 * y * y * sinDeg(4 * meanLongitude) -
      1.25 * eccentricity * eccentricity * sinDeg(2 * meanAnomaly));
  return { declination, equationOfTime };
}

function sunPosition(lat, lon, date) {
  const { declination, equationOfTime } = solarCoordinates(date);
  const msInDay = ((date.getTime() % DAY_MS) + DAY_MS) % DAY_MS;
  const utcMinutes = msInDay / MINUTE_MS;
  const hourAngle = (utcMinutes + equationOfTime + 4 * lon) / 4 - 180;
  const cosZenith =
    sinDeg(lat) * sinDeg(declination) +
    cosDeg(lat) * cosDeg(declination) * cosDeg(hourAngle);
  const elevation = 90 - Math.acos(Math.min(1, Math.max(-1, cosZenith))) / RAD;
  const hoursFromNoon = ((((hourAngle + 180) % 360) + 360) % 360) / 15 - 12;
  return { elevation, hoursFromNoon };
}

function getDaylightState(elevation) {
  for (let i = 0; i < DAYLIGHT_BANDS.length; i++) {
    if (elevation > DAYLIGHT_BANDS[i][0]) return DAYLIGHT_BANDS[i][1];
  }
  return "Night";
}

/**
 * Map a city's solar position at `date` to one of 5 visual icon phases:
 * "dawn" (morning/sunrise), "day" (noon/midday), "afternoon", "dusk" (evening/sunset), or "night".
 */
function getSolarDayPhase(lat, lon, date) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  const { elevation, hoursFromNoon } = sunPosition(lat, lon, date);
  if (elevation < -6) return "night";
  if (hoursFromNoon < 0) {
    return elevation < 18 ? "dawn" : "day";
  }
  if (elevation < 8) return "dusk";
  return hoursFromNoon >= 2 ? "afternoon" : "day";
}

function solarNoonNear(lon, date) {
  const noonAfter = (midnight, atMs) =>
    midnight + (720 - 4 * lon - solarCoordinates(new Date(atMs)).equationOfTime) * MINUTE_MS;
  let midnight = Math.floor(date.getTime() / DAY_MS) * DAY_MS;
  midnight += Math.round((date.getTime() - noonAfter(midnight, date.getTime())) / DAY_MS) * DAY_MS;
  return noonAfter(midnight, noonAfter(midnight, date.getTime()));
}

function halfDayMinutes(lat, declination) {
  const cosHourAngle =
    (sinDeg(HORIZON_DEG) - sinDeg(lat) * sinDeg(declination)) /
    (cosDeg(lat) * cosDeg(declination));
  if (cosHourAngle < -1) return Infinity;
  if (cosHourAngle > 1) return 0;
  return (4 * Math.acos(cosHourAngle)) / RAD;
}

function sunEventsForNoon(lat, lon, noonMs) {
  const half = halfDayMinutes(lat, solarCoordinates(new Date(noonMs)).declination);
  if (half === Infinity) {
    return { sunrise: null, sunset: null, solarNoon: new Date(noonMs), polar: "midnightSun" };
  }
  if (half === 0) {
    return { sunrise: null, sunset: null, solarNoon: new Date(noonMs), polar: "polarNight" };
  }
  const refine = (sign) => {
    const estimate = new Date(noonMs + sign * half * MINUTE_MS);
    const refined = halfDayMinutes(lat, solarCoordinates(estimate).declination);
    const mins = refined === Infinity || refined === 0 ? half : refined;
    return new Date(noonMs + sign * mins * MINUTE_MS);
  };
  return {
    sunrise: refine(-1),
    sunset: refine(1),
    solarNoon: new Date(noonMs),
    polar: null,
  };
}

function sunEventsOnDay(lat, lon, timeZone, calendarDayUtcMs, tz) {
  const approxNoon = new Date(calendarDayUtcMs + DAY_MS / 2);
  const civilNoon = new Date(
    approxNoon.getTime() - tz.getOffsetMinutes(approxNoon, timeZone) * MINUTE_MS
  );
  return sunEventsForNoon(lat, lon, solarNoonNear(lon, civilNoon));
}

function getSolarInfo(lat, lon, timeZone, date, tz) {
  if (typeof lat !== "number" || typeof lon !== "number") return null;

  const p = tz.getZoneParts(date, timeZone);
  const calendarDayUtcMs = Date.UTC(p.year, p.month - 1, p.day);

  const yesterday = sunEventsOnDay(lat, lon, timeZone, calendarDayUtcMs - DAY_MS, tz);
  const today = sunEventsOnDay(lat, lon, timeZone, calendarDayUtcMs, tz);
  const tomorrow = sunEventsOnDay(lat, lon, timeZone, calendarDayUtcMs + DAY_MS, tz);

  const position = sunPosition(lat, lon, date);
  const events = [yesterday, today, tomorrow]
    .flatMap((d) => [
      { type: "sunrise", date: d.sunrise },
      { type: "sunset", date: d.sunset },
    ])
    .filter((e) => e.date)
    .sort((a, b) => a.date.getTime() - b.date.getTime());

  let previousEvent = null;
  let nextEvent = null;
  for (let i = 0; i < events.length; i++) {
    if (events[i].date.getTime() <= date.getTime()) {
      previousEvent = events[i];
    } else if (!nextEvent) {
      nextEvent = events[i];
    }
  }

  const dayLen = (d) =>
    d.polar
      ? d.polar === "midnightSun"
        ? 24 * 60
        : 0
      : (d.sunset.getTime() - d.sunrise.getTime()) / MINUTE_MS;

  const dayLengthMinutes = dayLen(today);
  const dayLengthChangeMinutes =
    today.polar || yesterday.polar ? null : dayLengthMinutes - dayLen(yesterday);

  return {
    elevation: position.elevation,
    hoursFromNoon: position.hoursFromNoon,
    daylightState: getDaylightState(position.elevation),
    sunrise: today.sunrise,
    sunset: today.sunset,
    solarNoon: today.solarNoon,
    polar: today.polar,
    dayLengthMinutes,
    dayLengthChangeMinutes,
    previousEvent,
    nextEvent,
  };
}

const sunModule = {
  sunPosition,
  getDaylightState,
  getSolarDayPhase,
  getSolarInfo,
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = sunModule;
}
