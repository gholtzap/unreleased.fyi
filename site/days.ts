const DAY = 86_400_000;

/** "Dec 29". The year is added when the same month could also be read as a nearer one. */
export function shortDate(day: string, near: string): string {
  const far = Math.abs(Date.parse(near) - Date.parse(day)) > 330 * DAY;
  return new Date(day).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...(far && { year: "numeric" }) });
}

/** Findings are dated in UTC, so the newest can already be a day ahead of the reader. */
export function dayLabel(day: string, today: string): string {
  if (day >= today) return "Today";
  if (Date.parse(today) - Date.parse(day) === DAY) return "Yesterday";
  return shortDate(day, today);
}

/** Two days can both be "Today", for the reason above. */
export const LEADING = 2;

/** The days shown open: today's, or the newest one when today has none. Takes days from newest to oldest. */
export function leadingDays(days: string[], today: string): string[] {
  const current = days.filter((day) => dayLabel(day, today) === "Today");
  return current.length ? current.slice(0, LEADING) : days.slice(0, 1);
}
