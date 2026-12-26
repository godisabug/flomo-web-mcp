const ZONELESS_DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?)?$/;

/**
 * Parses a date string into epoch milliseconds. Strings without an explicit
 * offset (flomo returns "YYYY-MM-DD HH:mm:ss") are wall-clock times in the
 * given IANA timezone, so the result never depends on the host timezone.
 */
export function parseDateTimeInTimeZone(value: string, timezone: string): number {
  // Date.UTC and Date.parse silently roll invalid calendar fields into the next month.
  const text = value.trim();
  const fields = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?/.exec(text);
  if (fields) {
    const [, date, hour = "0", minute = "0", second = "0", fraction = ""] = fields;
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
  }
  const match = ZONELESS_DATE_TIME_PATTERN.exec(text);
  if (!match) {
    return Date.parse(value);
  }

  const [, year, month, day, hour = "0", minute = "0", second = "0", millisecond = "0"] = match;
  const wallClockAsUtc = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    Number(millisecond.padEnd(3, "0")),
  );
  if (!Number.isFinite(wallClockAsUtc)) {
    return Number.NaN;
  }

  // Resolve the offset at the guessed instant, then once more at the corrected
  // instant so wall-clock times near a DST transition land on the right side.
  const firstGuess = wallClockAsUtc - getTimeZoneOffsetMinutes(timezone, new Date(wallClockAsUtc)) * 60_000;
  return wallClockAsUtc - getTimeZoneOffsetMinutes(timezone, new Date(firstGuess)) * 60_000;
}

export function getTimeZoneOffsetMinutes(timezone: string, date: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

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
