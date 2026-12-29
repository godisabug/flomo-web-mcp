/**
 * Parses a date string into epoch milliseconds. Strings without an explicit
 * offset (flomo returns "YYYY-MM-DD HH:mm:ss") are wall-clock times in the
 * given IANA timezone, so the result never depends on the host timezone.
 */
export function parseDateTimeInTimeZone(value: string, timezone: string): number {
  // Date.UTC and Date.parse silently roll invalid calendar fields into the next month.
  const text = value
    .trim()
    .replace(
      /^([A-Za-z]{3}) ([A-Za-z]{3}) (\d{2}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT([+-]\d{4})(?: \([^()]*\))?$/,
      "$1, $3 $2 $4 $5 $6",
    )
    .replace(/^(\d{4}-\d{2}-\d{2}[ T][\d:.]+) (?:GMT|UTC)$/i, "$1Z")
    .replace(/ (?=[+-]\d{2}:?\d{2}$)/, "");
  const fields = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(
    text,
  );
  if (!fields) {
    // Validate the RFC wall time before applying its offset.
    const rfc =
      /^(?:([a-z]{3}), )?(\d{1,2}) ([a-z]{3}) (\d{4}) (\d{2}:\d{2}(?::\d{2})?) ?(GMT|UTC|[+-]\d{2}:?\d{2})$/i.exec(
        text,
      );
    if (!rfc) return Number.NaN;
    const [, weekday, day, month, year, clock, offset] = rfc;
    const wall = new Date(year + " " + month + " " + day + " " + clock + " GMT");
    if (
      wall.getUTCDate() !== Number(day) ||
      wall.getUTCFullYear() !== Number(year) ||
      (weekday && wall.toUTCString().slice(0, 3).toLowerCase() !== weekday.toLowerCase())
    )
      return Number.NaN;
    const zone = /^[+-]/.test(offset) ? offset : "Z";
    return Date.parse(wall.toISOString().slice(0, -1) + zone);
  }
  const [, date, hour = "0", minute = "0", second = "0", fraction = "", zone] = fields;
  const parsed = new Date(date + "T00:00:00Z");
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date ||
    Number(hour) > 24 ||
    (hour === "24" && (Number(minute) !== 0 || Number(second) !== 0 || /[1-9]/.test(fraction))) ||
    Number(minute) > 59 ||
    Number(second) > 59
  )
    return Number.NaN;
  if (zone) return Date.parse(text.replace(" ", "T"));
  const wallClockAsUtc = parsed.setUTCHours(
    Number(hour),
    Number(minute),
    Number(second),
    Number(fraction.slice(0, 3).padEnd(3, "0")),
  );

  // Resolve the offset at the guessed instant, then once more at the corrected
  // instant so wall-clock times near a DST transition land on the right side.
  const firstGuess = wallClockAsUtc - getTimeZoneOffsetMinutes(timezone, new Date(wallClockAsUtc)) * 60_000;
  return wallClockAsUtc - getTimeZoneOffsetMinutes(timezone, new Date(firstGuess)) * 60_000;
}

// Keep only the last formatter. Offsets still depend on each instant (DST).
let cached: { timezone: string; formatter: Intl.DateTimeFormat } | undefined;

function formatterFor(timezone: string): Intl.DateTimeFormat {
  if (cached?.timezone === timezone) return cached.formatter;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  cached = { timezone, formatter };
  return formatter;
}

export function getTimeZoneOffsetMinutes(timezone: string, date: Date): number {
  const parts = formatterFor(timezone).formatToParts(date);

  const values = new Map(parts.map((part) => [part.type, part.value]));
  const utcMilliseconds = Date.UTC(
    Number(values.get("year")),
    Number(values.get("month")) - 1,
    Number(values.get("day")),
    Number(values.get("hour")),
    Number(values.get("minute")),
    Number(values.get("second")),
  );

  return Math.round((utcMilliseconds - date.getTime()) / 60_000);
}
