/** The bordered count chip beside a list's title; the board's class set. */
export const COUNT_BADGE_CLASS =
  "rounded-ggc-pill border-ggc-line bg-ggc-subtle text-ggc-caption text-ggc-ink-muted border px-2 py-0.5 tabular-nums";

export type CountBadgeProps = {
  /** What the server said: a number, or a line such as "5 of 20". Left out until it has answered. */
  value?: number | string | null;
  /** "total", "requests": drawn after the value, and after the dash too. */
  unit?: string;
  /** The list is loading. The badge shows "—", whatever `value` holds. */
  loading?: boolean;
  /** The list failed to load. The badge shows "—", whatever `value` holds. */
  failed?: boolean;
};

/**
 * The CountBadge card (#5710, UX audit 17): a count that is not known is a
 * dash, never 0. While a list loads, after it failed, or before the server
 * has answered, the badge reads "—"; only an answer puts a number in it, and
 * a real 0 from the server stays 0. Every list page draws its count here, so
 * a slow or failed read never says "0 total".
 */
export default function CountBadge(props: CountBadgeProps) {
  return <span className={COUNT_BADGE_CLASS}>{countWords(props)}</span>;
}

/**
 * The words of a count: "5 total", or "— total" while the count is not known.
 * For a chip a part draws as text, such as a `DrillBlock` chip beside a list
 * that loads or fails (#5710 E5); `CountBadge` draws the same words.
 */
export function countWords({
  value,
  unit,
  loading = false,
  failed = false,
}: CountBadgeProps): string {
  const known = !loading && !failed && value !== undefined && value !== null;
  const shown = known ? String(value) : "—";
  return unit ? `${shown} ${unit}` : shown;
}
