import type { SolanaHoldReason } from './solana-claim-state';

/** "The other holds retry after 60 s" (contract v0 §8.2 notes). */
const SOLANA_HOLD_RETRY_MS = 60_000;

const DAY_MS = 86_400_000;

/**
 * When a row that goes back to `reserved` is next due (contract v0 §8.2
 * notes, D-R10):
 *
 * - no hold (a `retry`-class error, T8, T10 with no failure): now;
 * - `day_cap` the first time: the next UTC midnight plus 60 s, server clock;
 *   if it recurs (the row already waited on `day_cap`), every 60 s until the
 *   program's day rolls, never another full day;
 * - any other hold: 60 s.
 */
export function solanaHoldRetryAt(
  holdReason: SolanaHoldReason | null,
  now: Date,
  previousHoldReason?: string | null,
): Date {
  if (holdReason === null) return now;
  if (holdReason === 'day_cap' && previousHoldReason !== 'day_cap') {
    const midnight = Math.floor(now.getTime() / DAY_MS) * DAY_MS + DAY_MS;
    return new Date(midnight + SOLANA_HOLD_RETRY_MS);
  }
  return new Date(now.getTime() + SOLANA_HOLD_RETRY_MS);
}
