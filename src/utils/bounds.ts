/** Truncates a finite number into 1..max, or returns the fallback for anything else. */
export function normalizeBoundedInteger(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(1, Math.min(max, Math.trunc(value)));
}
