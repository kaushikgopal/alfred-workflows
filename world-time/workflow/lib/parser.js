"use strict";

// Pure natural-language query parser for World Time.
//
// Grammar:
//   moment   = [date] [time] [source place] [± duration …] [in|to <target place>]
//   duration = N s|m|h|d|w|mo|y   (d, w, mo, y move the calendar; s, m, h are exact)
// Aliases ("in 2 days", "2 days from now", "3h ago", "20 days after jan 1") are rewritten
// into signed durations before parsing, so they combine with everything else.
//
// Returns a closed variant object:
//   { kind: "pinned" }
//   { kind: "place", placeQuery }
//   { kind: "moment", dateSpec, time, fromQuery, toQuery, shift }
//   { kind: "diff", fromQuery, toQuery }
//   { kind: "instant", date, toQuery }
//   { kind: "countdown", mode: "until" | "since", target, unit }
//   { kind: "countdown", mode: "between", from, to, unit }
//   { kind: "countdown", mode: "left", period, unit }
//   { kind: "date", dateSpec }
//   { kind: "help" }
//
// time:  { hour, minute, second } | null
// shift: { months, days, ms, count }   (count = number of signed terms)
//
// dateSpec variants:
//   { kind: "relative", dayOffset }
//   { kind: "weekday", weekday, which }  // which: "this" (today or later), "next" (after today), "last" (before today)
//   { kind: "absolute", year | null, month, day }
//   { kind: "shifted", base: dateSpec | null, months, days }  // base null = today

const MONTHS = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const WEEKDAYS = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

// Duration grammar: "20 days", "2h30m", "1 day and 3 hours", "1mo", "2 y".
// d, w, mo, and y are calendar units; h, m, and s are exact.
const NUM = String.raw`\d+(?:\.\d+)?`;
const UNIT = String.raw`(?:years?|yrs?|y|months?|mos?|mo|weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])`;
const DUR = String.raw`${NUM}\s*${UNIT}(?:\s*(?:and\s+|,\s*)?${NUM}\s*${UNIT})*`;
const DUR_TOKEN_RE = new RegExp(String.raw`(${NUM})\s*(${UNIT})`, "gi");
const DUR_WHOLE_RE = new RegExp(String.raw`^${DUR}$`, "i");
const SIGNED_DUR_RE = new RegExp(String.raw`(^|[\sa-z])([+-])\s*(${DUR})(?=$|[\s+-])`, "i");

function unitOf(raw) {
  const u = raw.toLowerCase();
  if (/^(?:years?|yrs?|y)$/.test(u)) return { months: 12 };
  if (/^(?:months?|mos?|mo)$/.test(u)) return { months: 1 };
  if (/^(?:weeks?|wks?|w)$/.test(u)) return { days: 7 };
  if (/^(?:days?|d)$/.test(u)) return { days: 1 };
  if (/^(?:hours?|hrs?|h)$/.test(u)) return { ms: 3600000 };
  if (/^(?:minutes?|mins?|m)$/.test(u)) return { ms: 60000 };
  return { ms: 1000 };
}

function emptyShift() {
  return { months: 0, days: 0, ms: 0, count: 0 };
}

// Adds sign * <duration text> to shift. Returns false for fractional months or years.
function addDuration(shift, text, sign) {
  DUR_TOKEN_RE.lastIndex = 0;
  let match;
  while ((match = DUR_TOKEN_RE.exec(text)) !== null) {
    const value = parseFloat(match[1]) * sign;
    const unit = unitOf(match[2]);
    if (unit.months) {
      if (!Number.isInteger(value)) return false;
      shift.months += value * unit.months;
    } else if (unit.days) {
      const days = value * unit.days;
      const whole = Math.trunc(days);
      shift.days += whole;
      shift.ms += Math.round((days - whole) * 86400000);
    } else {
      shift.ms += Math.round(value * unit.ms);
    }
  }
  shift.count++;
  return true;
}

// Rewrites friendly phrasings into signed durations:
//   "in 2 days" / "2 days from now" -> "+2 days", "3 hours ago" -> "-3 hours",
//   "20 days after jan 1" -> "jan 1 +20 days", "3 days before dec 25" -> "dec 25 -3 days"
function applyAliases(text) {
  let out = text
    .replace(new RegExp(String.raw`(?:\bin\s+)?(${DUR})\s+from\s+now\b`, "gi"), "+$1")
    .replace(new RegExp(String.raw`\bin\s+(${DUR})(?=\s|$)`, "gi"), "+$1")
    .replace(new RegExp(String.raw`(${DUR})\s+ago\b`, "gi"), "-$1");
  const after = out.match(new RegExp(String.raw`^(${DUR})\s+(?:after|from)\s+(.+)$`, "i"));
  if (after) out = `${after[2]} +${after[1]}`;
  const before = out.match(new RegExp(String.raw`^(${DUR})\s+before\s+(.+)$`, "i"));
  if (before) out = `${before[2]} -${before[1]}`;
  return out;
}

// Pulls every "+N unit" / "-N unit" term out of text.
function extractShifts(text) {
  const shift = emptyShift();
  let rest = text;
  let match;
  while ((match = SIGNED_DUR_RE.exec(rest)) !== null) {
    if (!addDuration(shift, match[3], match[2] === "-" ? -1 : 1)) return null;
    rest = `${rest.slice(0, match.index)}${match[1]} ${rest.slice(match.index + match[0].length)}`;
  }
  return { rest: rest.replace(/\s+/g, " ").trim(), shift };
}

function parseIsoOrEpoch(text) {
  // ISO 8601 with optional trailing "in <place>" or "to <place>"
  const isoMatch = text.match(
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))(?:\s+(?:in|to|->)\s+(.+))?$/i
  );
  if (isoMatch) {
    const date = new Date(isoMatch[1]);
    if (!Number.isNaN(date.getTime())) {
      return { kind: "instant", date, toQuery: isoMatch[2] ? isoMatch[2].trim() : null };
    }
  }

  // Unix epoch (10 digits seconds or 13 digits ms)
  const epochMatch = text.match(/^(\d{10}|\d{13})(?:\s+(?:in|to|->)\s+(.+))?$/i);
  if (epochMatch) {
    const num = Number(epochMatch[1]);
    const ms = epochMatch[1].length === 13 ? num : num * 1000;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) {
      return { kind: "instant", date, toQuery: epochMatch[2] ? epochMatch[2].trim() : null };
    }
  }
  return null;
}

function parseDiff(text) {
  const m = text.match(/^(?:time\s+)?diff(?:erence)?(?:\s+between)?\s+(.+)$/i);
  if (!m) return null;
  const body = m[1].trim();
  if (!body) return null;

  const pairMatch = body.match(/^(.+?)\s+(?:and|to|vs\.?|versus|from|->)\s+(.+)$/i);
  if (pairMatch) {
    return {
      kind: "diff",
      fromQuery: pairMatch[1].trim(),
      toQuery: pairMatch[2].trim(),
    };
  }
  return {
    kind: "diff",
    fromQuery: null,
    toQuery: body,
  };
}

function parseLeadingTime(text) {
  // Named times: noon, midnight
  const named = text.match(/^(noon|midnight)\b(.*)$/i);
  if (named) {
    return {
      hour: named[1].toLowerCase() === "noon" ? 12 : 0,
      minute: 0,
      second: 0,
      rest: named[2].trim(),
    };
  }

  // 12-hour format with am/pm: "5pm", "5:30pm", "5:30 pm", "12:05:30 am"
  const m12 = text.match(/^(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*(am|pm)\b(.*)$/i);
  if (m12) {
    let hour = Number(m12[1]);
    const minute = m12[2] !== undefined ? Number(m12[2]) : 0;
    const second = m12[3] !== undefined ? Number(m12[3]) : 0;
    const meridiem = m12[4].toLowerCase();
    if (hour >= 1 && hour <= 12 && minute <= 59 && second <= 59) {
      if (meridiem === "am") {
        hour = hour === 12 ? 0 : hour;
      } else {
        hour = hour === 12 ? 12 : hour + 12;
      }
      return { hour, minute, second, rest: m12[5].trim() };
    }
  }

  // 24-hour format with colon: "14:30", "09:00", "23:45:10"
  const m24 = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\b(.*)$/);
  if (m24) {
    const hour = Number(m24[1]);
    const minute = Number(m24[2]);
    const second = m24[3] !== undefined ? Number(m24[3]) : 0;
    if (hour <= 23 && minute <= 59 && second <= 59) {
      return { hour, minute, second, rest: m24[4].trim() };
    }
  }

  return null;
}

function parseLeadingDateSpec(text) {
  if (!text) return { dateSpec: null, rest: "" };

  // Relative day keywords
  const rel = text.match(/^(today|tomorrow|tmr|yesterday)\b(.*)$/i);
  if (rel) {
    const word = rel[1].toLowerCase();
    const dayOffset = word === "yesterday" ? -1 : word === "today" ? 0 : 1;
    return { dateSpec: { kind: "relative", dayOffset }, rest: rel[2].trim() };
  }

  // "friday" / "this fri" -> today or later, "next fri" -> after today, "last fri" -> before today
  const dow = text.match(/^(?:(this|next|last)\s+([a-z]+)|(sunday|monday|tuesday|wednesday|thursday|friday|saturday))\b(.*)$/i);
  if (dow) {
    const name = (dow[2] || dow[3]).toLowerCase();
    if (WEEKDAYS[name] !== undefined) {
      return {
        dateSpec: { kind: "weekday", weekday: WEEKDAYS[name], which: (dow[1] || "this").toLowerCase() },
        rest: dow[4].trim(),
      };
    }
  }

  // ISO date: YYYY-MM-DD
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})\b(.*)$/);
  if (iso) {
    return {
      dateSpec: {
        kind: "absolute",
        year: Number(iso[1]),
        month: Number(iso[2]),
        day: Number(iso[3]),
      },
      rest: iso[4].trim(),
    };
  }

  // US slash date: MM/DD[/YYYY or /YY]; DD/MM when the first number cannot be a month
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])(.*)$/);
  if (slash) {
    let month = Number(slash[1]);
    let day = Number(slash[2]);
    if (month > 12 && day <= 12) {
      [month, day] = [day, month];
    }
    const rawYear = slash[3];
    const year = rawYear ? (rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear)) : null;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return {
        dateSpec: { kind: "absolute", year, month, day },
        rest: slash[4].trim(),
      };
    }
  }

  // "Dec 25 [2026]" or "December 25th, 2026"
  const mdy = text.match(/^([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b(.*)$/i);
  if (mdy && MONTHS[mdy[1].toLowerCase()]) {
    const day = Number(mdy[2]);
    if (day >= 1 && day <= 31) {
      return {
        dateSpec: {
          kind: "absolute",
          year: mdy[3] ? Number(mdy[3]) : null,
          month: MONTHS[mdy[1].toLowerCase()],
          day,
        },
        rest: mdy[4].trim(),
      };
    }
  }

  // "25 Dec [2026]" or "25th Dec 2026"
  const dmy = text.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})(?:\s+(\d{4}))?\b(.*)$/i);
  if (dmy && MONTHS[dmy[2].toLowerCase()]) {
    const day = Number(dmy[1]);
    if (day >= 1 && day <= 31) {
      return {
        dateSpec: {
          kind: "absolute",
          year: dmy[3] ? Number(dmy[3]) : null,
          month: MONTHS[dmy[2].toLowerCase()],
          day,
        },
        rest: dmy[4].trim(),
      };
    }
  }

  return { dateSpec: null, rest: text };
}

function parseExactDateSpec(text) {
  const { dateSpec, rest } = parseLeadingDateSpec((text || "").trim());
  if (!dateSpec || rest.length > 0) return null;
  return dateSpec;
}

// A calendar date with optional calendar shifts: "jan 1", "jan 1 +20 days", "+90d", "20 days ago".
function parseDateExpr(text) {
  const extracted = extractShifts(applyAliases((text || "").trim()));
  if (!extracted || extracted.shift.ms !== 0) return null;
  const { rest, shift } = extracted;
  const base = rest ? parseExactDateSpec(rest) : null;
  if (rest && !base) return null;
  if (shift.count === 0) return base;
  return { kind: "shifted", base, months: shift.months, days: shift.days };
}

function normalizeCountdownUnit(raw) {
  if (!raw) return null;
  const u = raw.toLowerCase();
  if (u === "day" || u === "days") return "days";
  if (u === "week" || u === "weeks" || u === "wk" || u === "wks") return "weeks";
  if (u === "month" || u === "months" || u === "mo" || u === "mos") return "months";
  if (u === "hour" || u === "hours" || u === "hr" || u === "hrs") return "hours";
  return null;
}

function parseCountdown(text) {
  const cleaned = text.replace(/^how\s+many\s+/i, "").trim();

  // 1. Calendar remainders: "days left in month", "hours left in today", "weeks left in this year",
  //    "days left this month", "days remaining in the week"
  const leftMatch = cleaned.match(
    /^(?:(days?|weeks?|wks?|months?|mos?|hours?|hrs?|time)\s+)?(?:left|remaining)\s+(?:in\s+(?:this\s+|the\s+)?|this\s+)(today|day|week|month|year)$/i
  ) || cleaned.match(
    // "end of month", "days until end of the month", "days left till end of the month", "time left to end of day"
    /^(?:(days?|weeks?|wks?|months?|mos?|hours?|hrs?|time)\s+)?(?:(?:left|remaining)\s+)?(?:(?:till|until|til|to|countdown(?:\s+to)?)\s+)?(?:the\s+)?end\s+of\s+(?:the\s+|this\s+)?(today|day|week|month|year)$/i
  );
  if (leftMatch) {
    const rawPeriod = leftMatch[2].toLowerCase();
    const period = rawPeriod === "day" ? "today" : rawPeriod;
    return {
      kind: "countdown",
      mode: "left",
      period,
      unit: normalizeCountdownUnit(leftMatch[1]),
    };
  }

  // 2. Date span: "days between Jan 1 and Jul 4", "between 2026-01-01 and 2026-12-31", "days from Jan 1 to Jul 4"
  const betweenMatch = cleaned.match(
    /^(?:(days?|weeks?|wks?|months?|mos?|hours?|hrs?|time)\s+)?(?:between|from)\s+(.+?)\s+(?:and|to|->|=>)\s+(.+)$/i
  );
  if (betweenMatch) {
    const from = parseDateExpr(betweenMatch[2]);
    const to = parseDateExpr(betweenMatch[3]);
    if (from && to) {
      return {
        kind: "countdown",
        mode: "between",
        from,
        to,
        unit: normalizeCountdownUnit(betweenMatch[1]),
      };
    }
  }

  // 3. Countdown to target date: "until Dec 25", "days until 2027-01-01", "countdown to Dec 25"
  const untilMatch = cleaned.match(
    /^(?:(days?|weeks?|wks?|months?|mos?|hours?|hrs?|time)\s+)?(?:until|till|countdown(?:\s+to)?)\s+(.+)$/i
  );
  if (untilMatch) {
    const target = parseDateExpr(untilMatch[2]);
    if (target) {
      return {
        kind: "countdown",
        mode: "until",
        target,
        unit: normalizeCountdownUnit(untilMatch[1]),
      };
    }
  }

  // 4. Elapsed since target date: "since Jan 1", "days since 2025-06-15"
  const sinceMatch = cleaned.match(
    /^(?:(days?|weeks?|wks?|months?|mos?|hours?|hrs?|time)\s+)?since\s+(.+)$/i
  );
  if (sinceMatch) {
    const target = parseDateExpr(sinceMatch[2]);
    if (target) {
      return {
        kind: "countdown",
        mode: "since",
        target,
        unit: normalizeCountdownUnit(sinceMatch[1]),
      };
    }
  }

  return null;
}

function parseLeadingDateAndTime(text) {
  let dateSpec = null;
  let time = null;
  let rest = text;
  for (;;) {
    if (!time) {
      const t = parseLeadingTime(rest);
      if (t) {
        time = { hour: t.hour, minute: t.minute, second: t.second };
        rest = t.rest;
        continue;
      }
    }
    if (!dateSpec) {
      const d = parseLeadingDateSpec(rest);
      if (d.dateSpec) {
        dateSpec = d.dateSpec;
        rest = d.rest;
        continue;
      }
    }
    return { dateSpec, time, rest };
  }
}

function stripPlacePrefix(text) {
  return text.replace(/^(?:(?:current\s+)?time\s+)?(?:in|at)\s+/i, "").trim();
}

// moment = [date] [time] [source place] [± duration …] [in|to <target place>]
function parseMoment(text) {
  const extracted = extractShifts(applyAliases(text));
  if (!extracted) return null;
  const { shift } = extracted;
  let rest = extracted.rest.replace(/^(?:current\s+)?time\s+(?=(?:in|at)\s)/i, "");

  const at = rest.match(/^at\s+(.+)$/i);
  if (at && (parseLeadingTime(at[1]) || parseLeadingDateSpec(at[1]).dateSpec)) rest = at[1];

  let head = rest;
  let toQuery = null;
  const lead = rest.match(/^(?:in|at|to)\s+(.+)$/i);
  const mid = lead ? null : rest.match(/^(.+?)\s+(?:in|to|->|=>)\s+(.+)$/i);
  if (lead) {
    head = "";
    toQuery = lead[1].trim();
  } else if (mid) {
    head = mid[1];
    toQuery = mid[2].trim();
  }

  // An unsigned duration on its own means from now: "20 days", "2 days in tokyo"
  if (DUR_WHOLE_RE.test(head)) {
    addDuration(shift, head, 1);
    head = "";
  }

  const { dateSpec, time, rest: placeRest } = parseLeadingDateAndTime(head);
  const fromQuery = placeRest || null;

  if (!dateSpec && !time) {
    if (shift.count === 0) return null;
    const placeQuery = fromQuery && toQuery ? stripPlacePrefix(rest) : toQuery || fromQuery;
    return { kind: "moment", dateSpec: null, time: null, fromQuery: null, toQuery: placeQuery, shift };
  }

  if (dateSpec && !time && !fromQuery && !toQuery && shift.ms === 0) {
    return {
      kind: "date",
      dateSpec: shift.count === 0 ? dateSpec : { kind: "shifted", base: dateSpec, months: shift.months, days: shift.days },
    };
  }

  return { kind: "moment", dateSpec, time, fromQuery, toQuery, shift };
}

function parseQuery(rawInput) {
  const text = (rawInput || "").trim().replace(/\s+/g, " ");
  if (!text) return { kind: "pinned" };
  if (/^(?:\?+|help|tips)$/i.test(text)) return { kind: "help" };

  const instant = parseIsoOrEpoch(text);
  if (instant) return instant;

  const countdown = parseCountdown(text);
  if (countdown) return countdown;

  const diff = parseDiff(text);
  if (diff) return diff;

  const moment = parseMoment(text);
  if (moment) return moment;

  const placeQuery = stripPlacePrefix(text);
  if (!placeQuery) return { kind: "pinned" };
  return { kind: "place", placeQuery };
}

const parserModule = { parseQuery };

if (typeof module !== "undefined" && module.exports) {
  module.exports = parserModule;
}
