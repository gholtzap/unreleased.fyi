const DAY = 86_400_000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 29". The year is added when the same month could also be read as a nearer one. Written by hand because the browser's own date formatting took most of the page's script time. */
export function shortDate(day: string, near: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const far = Math.abs(Date.parse(near) - Date.parse(day)) > 330 * DAY;
  return `${MONTHS[(month ?? 0) - 1]} ${date}${far ? `, ${year}` : ""}`;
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
