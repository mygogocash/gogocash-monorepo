/**
 * Calendar date behind the upsize box's "Now to {date}" line.
 *
 * A fixed month table rather than `Intl`: en-GB ICU prints "30 Sept 2026"
 * where the owner approved "30 Sep 2026", and Hermes/Android does not
 * guarantee th-TH data. Thai shows the Buddhist year, as the account page's
 * dates do. The value is read as a calendar date (YYYY-MM-DD prefix), never
 * through `new Date(string)`, so no timezone can shift it by a day.
 */
const EN_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const TH_MONTHS = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
] as const;

const BUDDHIST_YEAR_OFFSET = 543;

type CalendarDate = { year: number; month: number; day: number };

function parseCalendarDate(value: unknown): CalendarDate | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return { year, month, day };
}

function twoDigits(n: number): string {
  return String(n).padStart(2, "0");
}

/** `locale` is the active IntlProvider locale ("en" | "th" | "vi"); unknown values format as English. */
export function formatUpsizeEndDate(
  value: string | null | undefined,
  locale: string,
): string | null {
  const date = parseCalendarDate(value);
  if (!date) return null;
  const { year, month, day } = date;
  switch (locale) {
    case "th":
      return `${day} ${TH_MONTHS[month - 1]} ${year + BUDDHIST_YEAR_OFFSET}`;
    case "vi":
      return `${twoDigits(day)}/${twoDigits(month)}/${year}`;
    default:
      return `${day} ${EN_MONTHS[month - 1]} ${year}`;
  }
}
