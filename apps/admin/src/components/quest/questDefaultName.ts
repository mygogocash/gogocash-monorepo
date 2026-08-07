/**
 * The quest name the admin offers before the operator types anything.
 *
 * Quests carried no name at all until now, and the founder has been writing
 * "GGQ August" by hand in announcements. This suggests that same shape from
 * the campaign's own start date, and stays a suggestion — the field is
 * editable and optional.
 */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/**
 * Read straight off the `datetime-local` string rather than through `Date`.
 *
 * `new Date("2026-03-01T00:00")` parses as browser-local time; anything that
 * later normalises through UTC slides a midnight-on-the-first start date back
 * into February. A quest named for the wrong month is the kind of error nobody
 * notices until the announcement goes out, so the month is never converted.
 */
export function defaultQuestName(startDate: string): string {
  const parsed = /^(\d{4})-(\d{2})/.exec(startDate.trim());
  if (!parsed) return "";

  const month = MONTHS[Number(parsed[2]) - 1];
  if (!month) return "";

  return `GGQ ${month} ${parsed[1]}`;
}
