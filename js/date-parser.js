const MONTHS = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11
};

const WEEKDAYS = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6
};

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function toIsoDate(dateObj) {
  return `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}`;
}

export function toIsoTime(dateObj) {
  return `${pad2(dateObj.getHours())}:${pad2(dateObj.getMinutes())}`;
}

export function formatTime12h(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return "";
  const [hStr, mStr] = hhmm.split(":");
  let h = Number(hStr);
  const m = Number(mStr);
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${pad2(m)} ${ampm}`;
}

export function formatDateLabel(dueDate, dueTime, referenceDate = new Date()) {
  const parts = [];
  if (dueDate) {
    const todayStr = toIsoDate(referenceDate);
    const tmr = new Date(referenceDate);
    tmr.setDate(tmr.getDate() + 1);
    const tmrStr = toIsoDate(tmr);
    if (dueDate === todayStr) {
      parts.push("Today");
    } else if (dueDate === tmrStr) {
      parts.push("Tomorrow");
    } else {
      const [y, m, d] = dueDate.split("-").map(Number);
      const dt = new Date(y, m - 1, d);
      parts.push(dt.toLocaleDateString(undefined, { month: "short", day: "numeric" }));
    }
  }
  if (dueTime) {
    parts.push(formatTime12h(dueTime));
  }
  return parts.join(" • ");
}

/**
 * Zero-dependency natural-language date & time parser.
 * Supports relative phrases, explicit dates, weekdays, and 12h/24h time expressions.
 */
export function parseNaturalDateTime(inputText, referenceDate = new Date()) {
  const raw = String(inputText || "");
  if (!raw.trim()) {
    return {
      hasMatch: false,
      dueDate: null,
      dueTime: null,
      cleanedText: raw.trim(),
      matchedPhrases: [],
      displayLabel: ""
    };
  }

  let working = raw;
  let dueDate = null;
  let dueTime = null;
  const matchedPhrases = [];

  const stripMatch = (match) => {
    matchedPhrases.push(match[0].trim());
    working = (working.slice(0, match.index) + " " + working.slice(match.index + match[0].length))
      .replace(/\s+/g, " ")
      .trim();
  };

  // 1. Relative "in X days / weeks / hours / minutes"
  const relInMatch = working.match(
    /\b(?:in\s+)?(\d+)\s+(day|days|week|weeks|hour|hours|hr|hrs|minute|minutes|min|mins)\b/i
  );
  if (relInMatch && /\bin\b/i.test(relInMatch[0])) {
    const qty = Number(relInMatch[1]);
    const unit = relInMatch[2].toLowerCase();
    const target = new Date(referenceDate);
    if (unit.startsWith("day")) {
      target.setDate(target.getDate() + qty);
      dueDate = toIsoDate(target);
    } else if (unit.startsWith("week")) {
      target.setDate(target.getDate() + qty * 7);
      dueDate = toIsoDate(target);
    } else if (unit.startsWith("hour") || unit.startsWith("hr")) {
      target.setHours(target.getHours() + qty);
      dueDate = toIsoDate(target);
      dueTime = toIsoTime(target);
    } else if (unit.startsWith("min")) {
      target.setMinutes(target.getMinutes() + qty);
      dueDate = toIsoDate(target);
      dueTime = toIsoTime(target);
    }
    stripMatch(relInMatch);
  }

  // 2. Explicit ISO date YYYY-MM-DD
  if (!dueDate) {
    const isoMatch = working.match(/\b(?:on\s+)?(\d{4})-(\d{2})-(\d{2})\b/i);
    if (isoMatch) {
      dueDate = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
      stripMatch(isoMatch);
    }
  }

  // 3. Explicit Month Day(, Year) e.g. "Nov 30", "Dec 4", "on January 15"
  if (!dueDate) {
    const monthMatch = working.match(
      /\b(?:on\s+)?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?\b/i
    );
    if (monthMatch) {
      const monthIdx = MONTHS[monthMatch[1].toLowerCase()];
      const day = Number(monthMatch[2]);
      let year = monthMatch[3] ? Number(monthMatch[3]) : referenceDate.getFullYear();
      if (monthIdx !== undefined && day >= 1 && day <= 31) {
        const candidate = new Date(year, monthIdx, day);
        if (!monthMatch[3]) {
          const todayFloor = new Date(
            referenceDate.getFullYear(),
            referenceDate.getMonth(),
            referenceDate.getDate()
          );
          if (candidate < todayFloor) {
            candidate.setFullYear(year + 1);
          }
        }
        dueDate = toIsoDate(candidate);
        stripMatch(monthMatch);
      }
    }
  }

  // 4. Explicit numeric MM/DD(/YYYY) e.g. "12/05", "12/05/2026"
  if (!dueDate) {
    const slashMatch = working.match(/\b(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/i);
    if (slashMatch) {
      const m = Number(slashMatch[1]);
      const d = Number(slashMatch[2]);
      let y = slashMatch[3] ? Number(slashMatch[3]) : referenceDate.getFullYear();
      if (y < 100) y += 2000;
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        dueDate = `${y}-${pad2(m)}-${pad2(d)}`;
        stripMatch(slashMatch);
      }
    }
  }

  // 5. Relative keywords: today, tonight, tomorrow
  if (!dueDate) {
    const relWordMatch = working.match(/\b(?:by\s+|on\s+)?(today|tonight|tomorrow|tmrw|tmr)\b/i);
    if (relWordMatch) {
      const word = relWordMatch[1].toLowerCase();
      const target = new Date(referenceDate);
      if (word === "tomorrow" || word === "tmr" || word === "tmrw") {
        target.setDate(target.getDate() + 1);
      } else if (word === "tonight" && !dueTime) {
        dueTime = "20:00";
      }
      dueDate = toIsoDate(target);
      stripMatch(relWordMatch);
    }
  }

  // 6. Weekdays: "next Monday", "this Friday", "on Tuesday"
  if (!dueDate) {
    const weekdayMatch = working.match(
      /\b(?:(next|this|on)\s+)?(sunday|sun|monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat)\b/i
    );
    if (weekdayMatch) {
      const mod = (weekdayMatch[1] || "").toLowerCase();
      const targetDay = WEEKDAYS[weekdayMatch[2].toLowerCase()];
      if (targetDay !== undefined) {
        const currentDay = referenceDate.getDay();
        let diff = (targetDay - currentDay + 7) % 7;
        if (diff === 0 || mod === "next") {
          diff = diff === 0 ? 7 : diff + (mod === "next" && diff <= 2 ? 7 : 0);
        }
        const target = new Date(referenceDate);
        target.setDate(target.getDate() + diff);
        dueDate = toIsoDate(target);
        stripMatch(weekdayMatch);
      }
    }
  }

  // 7. Time expressions: 12-hour ("at 5pm", "4:30 pm") or 24-hour ("17:00", "at 08:30")
  const time12Match = working.match(/\b(?:at\s+|by\s+)?(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b/i);
  if (time12Match) {
    let h = Number(time12Match[1]);
    const m = Number(time12Match[2] || 0);
    const mer = time12Match[3].toLowerCase();
    if (h >= 1 && h <= 12) {
      if (mer === "pm" && h < 12) h += 12;
      if (mer === "am" && h === 12) h = 0;
      dueTime = `${pad2(h)}:${pad2(m)}`;
      stripMatch(time12Match);
    }
  } else {
    const time24Match = working.match(/\b(?:at\s+|by\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/i);
    if (time24Match) {
      const h = Number(time24Match[1]);
      const m = Number(time24Match[2]);
      dueTime = `${pad2(h)}:${pad2(m)}`;
      stripMatch(time24Match);
    } else {
      const wordTimeMatch = working.match(/\b(?:at\s+)?(noon|midnight|morning|afternoon|evening)\b/i);
      if (wordTimeMatch) {
        const wt = wordTimeMatch[1].toLowerCase();
        dueTime =
          wt === "noon"
            ? "12:00"
            : wt === "midnight"
            ? "00:00"
            : wt === "morning"
            ? "09:00"
            : wt === "afternoon"
            ? "14:00"
            : "18:00";
        stripMatch(wordTimeMatch);
      }
    }
  }

  // If a time was specified without a date, default to today
  if (dueTime && !dueDate) {
    dueDate = toIsoDate(referenceDate);
  }

  // Clean trailing prepositions left over from stripping
  const cleanedText = working
    .replace(/\s+(?:at|on|by|for|in)\s*$/i, "")
    .replace(/^\s*(?:at|on|by)\s+/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const hasMatch = Boolean(dueDate || dueTime);
  const displayLabel = hasMatch ? formatDateLabel(dueDate, dueTime, referenceDate) : "";

  return {
    hasMatch,
    dueDate,
    dueTime,
    cleanedText: cleanedText || raw.trim(),
    matchedPhrases,
    displayLabel
  };
}
