/**
 * Value formatting for money-path screens.
 *
 * Split out and unit-tested because the failure mode here is silent. Every
 * other band can render a wrong-ish string and an operator shrugs; on this band
 * the string IS the number someone acts on.
 *
 * The rule that matters: an ABSENT amount is not zero. `Number(undefined)` is
 * NaN and renders as "NaN", and the obvious "fix" of `?? 0` is worse — it
 * states a payout is zero, which is a claim, not a gap. Both become "—".
 */

/** Rendered for any value that is not a finite number. Never "0", never "NaN". */
export const ABSENT = "—";

/**
 * Group digits without inventing precision. Deliberately NOT locale-aware:
 * a parallel run compares native output against the web screen character by
 * character, and a device set to th-TH must not render a different string for
 * the same underlying number.
 */
export function formatAmount(value: unknown, currency?: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return ABSENT;
  const fixed = Math.abs(value % 1) > 0 ? value.toFixed(2) : String(value);
  const [whole, fraction] = fixed.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const amount = fraction ? `${grouped}.${fraction}` : grouped;
  return currency ? `${amount} ${currency}` : amount;
}

/**
 * Pass status strings through untouched.
 *
 * Mapping "pending" to "Awaiting review" would make the native screen disagree
 * with the web screen it is being reconciled against, and a reconciliation that
 * has to account for relabelling is one that stops catching real differences.
 */
export function formatStatus(value: unknown): string {
  return typeof value === "string" && value.trim() ? value : ABSENT;
}

/** Any other cell: show what is there, mark what is not. */
export function formatText(value: unknown): string {
  if (typeof value === "string") return value.trim() || ABSENT;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return ABSENT;
}
