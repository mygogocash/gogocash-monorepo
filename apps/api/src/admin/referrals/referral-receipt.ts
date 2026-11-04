/**
 * The receipt behind one referral row: every conversion of a friend's that
 * earned the inviter a bonus, with the arithmetic that produced each bonus and
 * the state that bonus is in.
 *
 * WHY THE TOTALS ARE SUMMED FROM THE LINES. This screen is opened to check a
 * figure. A total read from anywhere else could disagree with the rows above it
 * — and the operator would go looking for a fault in the payout engine that was
 * really a fault here. There is deliberately no second source.
 *
 * #3484 S2b: THE TOTALS COUNT PAID LINES ONLY. A bonus still waiting for the
 * partner, or voided, is shown on its line with its state, but it is not money
 * the inviter was paid, so it is left out of every total.
 *
 * THE DATE IS WHEN THE BONUS WAS PAID: its promotion, or its mint for a bonus
 * minted approved before the cut-over. A waiting or voided line has no paid date.
 * The screen labels what it shows.
 */

import { sumMoneyLines } from 'src/withdraw/cut-money';
import {
  referralBonusPaidAt,
  referralBonusStateOf,
  referralBonusTakenBackOf,
  type ReferralBonusState,
  type ReferralBonusStateInput,
  type ReferralBonusTakenBack,
} from 'src/point/referral-bonus-state';

export interface ReferralReceiptLine {
  /** Printed and copyable. A string because newer networks namespace theirs. */
  conversion_id: string;
  /** Where this line's bonus stands (#3484 S2b). */
  state: ReferralBonusState;
  /** 18B (#4812): a paid bonus taken back; it stays paid and in the totals. */
  taken_back?: ReferralBonusTakenBack;
  /** ISO-8601 when the bonus was paid, or null unless it is paid. */
  paid_at: string | null;
  /** What the friend actually received. Null on rows written before it was recorded. */
  friend_received: number | null;
  /** The rate applied that day, as a snapshot — not today's rate. */
  percent: number;
  /** What the inviter was credited. */
  bonus: number;
}

export interface ReferralReceiptTotals {
  /**
   * The friend's slots: every bonus but a voided one (#3484 S2b M2) or a final
   * take-back, whose slot the clawback freed (18B, #4812).
   */
  slots: number;
  /** Paid conversions only (#3484 S2b). */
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

/**
 * Newest first, by the day each line was paid, so the run of a payout is read
 * backwards from the latest. A line not yet paid is ordered by when it was minted,
 * so it is not lost at the bottom of the list.
 *
 * `bonusByKey` holds the bonus row behind each payout, keyed by payout key. A
 * payout with no bonus row reads from its own row alone.
 */
export function buildReferralReceipt(
  rows: Record<string, unknown>[],
  bonusByKey: ReadonlyMap<string, ReferralBonusStateInput['bonus']> = new Map(),
): ReferralReceipt {
  const dated = rows.map((row) => {
    const input: ReferralBonusStateInput = {
      bonus: bonusByKey.get(String(row.idempotency_key ?? '')) ?? null,
      payout: row,
    };
    const paidAt = referralBonusPaidAt(input);
    const takenBack = referralBonusTakenBackOf(input);
    const line: ReferralReceiptLine = {
      conversion_id: String(row.source_conversion_id ?? ''),
      state: referralBonusStateOf(input),
      ...(takenBack ? { taken_back: takenBack } : {}),
      paid_at: paidAt ? paidAt.toISOString() : null,
      friend_received: received(row.source_net_cashback),
      percent: money(row.percent),
      bonus: money(row.bonus_amount),
    };
    return { line, order: line.paid_at ?? when(row.createdAt) ?? '' };
  });

  // A line with no date sorts last rather than vanishing: it is still a payout
  // that happened, and dropping it would make the count disagree with the table.
  dated.sort((a, b) => b.order.localeCompare(a.order));
  const lines = dated.map((entry) => entry.line);
  const paid = lines.filter((line) => line.state === 'paid');

  return {
    lines,
    totals: {
      // The friend's slots: every bonus but a voided one, as the row counts them
      // (M2), and but a final take-back, whose slot the clawback freed (18B).
      slots: lines.filter(
        (line) => line.state !== 'voided' && line.taken_back !== 'final',
      ).length,
      conversions: paid.length,
      // #3106: totals add the lines in whole satang and are never rounded.
      friend_received: sumMoneyLines(
        paid.map((line) => line.friend_received ?? 0),
      ),
      earned: sumMoneyLines(paid.map((line) => line.bonus)),
    },
  };
}
