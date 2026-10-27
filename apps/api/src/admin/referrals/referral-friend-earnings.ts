/**
 * What one friend has earned their inviter, for the admin Referrals table.
 *
 * BOTH NUMBERS COME FROM THE PAYOUT LEDGER, deliberately. The obvious reading of
 * "friend conversion(s)" is every approved purchase the friend made — but an
 * approved purchase only pays the inviter when it also cleared the nightly
 * reconciliation, landed inside the friend's paying limit, and survived the
 * per-payout cap. Counted that way the column would routinely read higher than
 * the money beside it, and an operator comparing the two would report the payout
 * engine as broken. Counting payout rows instead makes the pair reconcile by
 * construction: one row is one purchase that paid, and its `bonus_amount` is
 * what it paid.
 *
 * A payout row is written only after the inviter's wallet has been credited, so
 * nothing here is a promise. The one error this cannot avoid is under-counting:
 * a crash between the wallet credit and the audit row leaves money paid with no
 * row. It can never over-count.
 */

import { sumMoneyLines } from 'src/withdraw/cut-money';

export interface FriendEarnings {
  /** Purchases by this friend that actually paid the inviter. */
  conversions: number;
  /** Money credited to the inviter for them, in the payout's own currency. */
  earned: number;
}

/** Mongo hands ids back as ObjectIds; the page carries them as strings. */
function idOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return String(value);
}

function amountOf(value: unknown): number {
  // A negative can only be corrupt data: the schema floors bonus_amount at 0.
  // Subtracting it would understate money that was genuinely paid out.
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

/**
 * One entry per friend on the page — including the ones who have earned
 * nothing, so the table never has to tell a missing key from a real zero.
 *
 * `payoutRows` is every payout row touching this page's friends;
 * `friendIds` is the page, in any order.
 */
export function summariseFriendEarnings(
  payoutRows: { referee_id?: unknown; bonus_amount?: unknown }[],
  friendIds: string[],
): Map<string, FriendEarnings> {
  const out = new Map<string, FriendEarnings>();
  for (const id of friendIds) {
    out.set(id, { conversions: 0, earned: 0 });
  }

  const earnedLines = new Map<FriendEarnings, number[]>();
  for (const row of payoutRows) {
    const entry = out.get(idOf(row.referee_id));
    // A row for someone outside this page is not an error — the caller is free
    // to over-fetch — it simply belongs to no row being rendered.
    if (!entry) continue;
    entry.conversions += 1;
    const lines = earnedLines.get(entry) ?? [];
    lines.push(amountOf(row.bonus_amount));
    earnedLines.set(entry, lines);
  }

  // #3106: each bonus is already cut to the satang; the total adds them in
  // whole satang, so no binary-fraction dust, and is never rounded.
  for (const [entry, lines] of earnedLines) {
    entry.earned = sumMoneyLines(lines);
  }

  return out;
}

/**
 * The Conversions filter on one member's Referrals tab (#4067).
 *
 * Each band is a range of the count the table prints in its Conversions
 * column, read against the limit printed under it ("3 of 10"). It is counted
 * from the same payout rows as that column, so a friend the filter keeps
 * always shows a count inside the band it was kept for.
 */
export const FRIEND_CONVERSION_BANDS = [
  'none',
  'under_limit',
  'at_limit',
] as const;

export type FriendConversionBand = (typeof FRIEND_CONVERSION_BANDS)[number];

/**
 * Which band a friend's paid-conversion count falls in. The same rule the
 * admin table uses to warn at the limit: reached means at or past a limit
 * above zero, so with no limit nobody reaches it.
 */
export function friendConversionBand(
  conversions: number,
  maxConversions: number,
): FriendConversionBand {
  if (conversions <= 0) return 'none';
  if (maxConversions > 0 && conversions >= maxConversions) return 'at_limit';
  return 'under_limit';
}
