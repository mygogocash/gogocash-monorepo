/**
 * The date locale to format with, for a given app language.
 *
 * A date rendered against the browser's locale instead of the screen's is the
 * defect this exists to stop: the invite-record card once read "December 15,
 * 2026" inside an otherwise Thai paragraph, because `toLocaleDateString` was
 * handed `undefined`.
 *
 * `en-GB` rather than `en-US` for the fallback: day-then-month is what the rest
 * of the app shows, and a member reading "9/17" where they expect "17/9" reads
 * the wrong day.
 *
 * The same three-way mapping is currently written out by hand in Account
 * Settings, Activity and the invite-record card. Those are deliberately not
 * migrated here — each is a screen this change does not otherwise touch — but
 * this is where the fourth copy would have gone.
 */
export function dateLocaleFor(locale: string): string {
  if (locale === "th") return "th-TH";
  if (locale === "vi") return "vi-VN";
  return "en-GB";
}

/** A day, in the reader's language, or null when there is no usable date. */
export function formatDayIn(iso: string | null | undefined, locale: string): string | null {
  if (typeof iso !== "string" || !iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleDateString(dateLocaleFor(locale), {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    // An unsupported locale must not take the row down with it.
    return iso.slice(0, 10);
  }
}
