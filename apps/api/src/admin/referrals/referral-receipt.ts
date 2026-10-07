/**
 * The receipt behind one referral row: every conversion of a friend's that paid
 * the inviter, with the arithmetic that produced each bonus.
 *
 * WHY THE TOTALS ARE SUMMED FROM THE LINES. This screen is opened to check a
 * figure. A total read from anywhere else could disagree with the rows above it
 * — and the operator would go looking for a fault in the payout engine that was
 * really a fault here. There is deliberately no second source.
 *
 * THE DATE IS WHEN THE BONUS WAS CREDITED, not the instant the conversion was
 * approved. The exact approval moment is held in the immutable transition log,
 * which carries no index on the conversion — reading it would scan an
 * append-only event collection behind a click. The two differ by at most the
 * gap to the next nightly run, and the screen labels what it shows.
 */

export interface ReferralReceiptLine {
  /** Printed and copyable. A string because newer networks namespace theirs. */
  conversion_id: string;
  /** ISO-8601, or null when the record carries no usable date. */
  paid_at: string | null;
  /** What the friend actually received. Null on rows written before it was recorded. */
  friend_received: number | null;
  /** The rate applied that day, as a snapshot — not today's rate. */
  percent: number;
  /** What the inviter was credited. */
  bonus: number;
}

export interface ReferralReceiptTotals {
  conversions: number;
  friend_received: number;
  earned: number;
}

export interface ReferralReceipt {
  lines: ReferralReceiptLine[];
  totals: ReferralReceiptTotals;
}

function money(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

/**
 * Null, never a substitute figure. `source_net_cashback` only began being
 * written on 2026-09-10, when the bonus became a share of the friend's
 * cashback. Older rows hold the brand's raw payout in a different field — a
 * larger number that would be a lie under this heading.
 */
function received(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

function when(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

/** Two places is past the smallest unit either supported currency has (#3106 cut). */
function round(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(Number((value * 100).toFixed(6))) / 100;
}

/** Newest first — the run of a payout is read backwards from the latest. */
export function buildReferralReceipt(
  rows: Record<string, unknown>[],
): ReferralReceipt {
  const lines: ReferralReceiptLine[] = rows.map((row) => ({
    conversion_id: String(row.source_conversion_id ?? ''),
    paid_at: when(row.createdAt),
    friend_received: received(row.source_net_cashback),
    percent: money(row.percent),
    bonus: money(row.bonus_amount),
  }));

  // A line with no date sorts last rather than vanishing: it is still a payout
  // that happened, and dropping it would make the count disagree with the table.
  lines.sort((a, b) => (b.paid_at ?? '').localeCompare(a.paid_at ?? ''));

  return {
    lines,
    totals: {
      conversions: lines.length,
      friend_received: round(
        lines.reduce((sum, line) => sum + (line.friend_received ?? 0), 0),
      ),
      earned: round(lines.reduce((sum, line) => sum + line.bonus, 0)),
    },
  };
}
