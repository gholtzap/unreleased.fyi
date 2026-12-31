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
