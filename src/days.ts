/**
 * Calendar days as "YYYY-MM-DD" strings, shared by every feature that counts
 * days (dances, cycles, the activity clock). Worked at noon UTC, so adding a
 * day never lands on the wrong date across a clock change.
 */

/** The day `n` days after (or, for a negative n, before) `iso`. */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
