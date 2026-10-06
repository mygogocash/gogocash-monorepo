import { Types } from 'mongoose';

/**
 * #3123 — per-member daily limits of the Solana rail (contract v0 §7.6, D-A7,
 * D-R27). Counted per UTC day over this member's `method: 'solana_usdc'` rows
 * whose `solana_claim_state` is not `released` and whose `createdAt` is at or
 * after 00:00:00.000Z today. Refused with `409 SOLANA_DAILY_LIMIT` when the
 * count is already at the claim limit, or when the day's atomic sum plus this
 * payout exceeds the amount limit. Sums are `bigint`: never a Number.
 *
 * The limits are inputs (`SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY`, default 3, and
 * `SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY`, default 20000000): the rail config
 * owns parsing them.
 */

export const SOLANA_DAILY_LIMIT_DEFAULTS = {
  maxClaimsPerDay: 3,
  maxAtomicPerDay: 20_000_000n,
} as const;

/** u64 decimal string, at least 1 (§5.5 payout amounts). */
const PAYOUT_ATOMIC = /^[1-9][0-9]{0,19}$/;
const U64_MAX = 18_446_744_073_709_551_615n;

/** 00:00:00.000Z of `now`'s UTC day. */
export function solanaUtcDayStart(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

/**
 * The `withdraws` filter for today's counted rows of one member. Rows from
 * other lanes never match (`method`), and a released row returned its
 * reservation, so it no longer counts.
 */
export function buildSolanaDailyLimitFilter(userId: Types.ObjectId, now: Date) {
  return {
    user_id: userId,
    method: 'solana_usdc',
    solana_claim_state: { $ne: 'released' },
    createdAt: { $gte: solanaUtcDayStart(now) },
  } as const;
}

/** The only field the evaluator reads from each counted row. */
export const SOLANA_DAILY_LIMIT_PROJECTION = {
  _id: 0,
  solana_amount_atomic: 1,
} as const;

export interface SolanaDailyLimitInput {
  /** Today's counted rows (`buildSolanaDailyLimitFilter`). */
  readonly rows: readonly { readonly solana_amount_atomic?: unknown }[];
  /** This request's payout, in USDC atomic units. */
  readonly payoutAtomic: bigint;
  readonly maxClaimsPerDay: number;
  readonly maxAtomicPerDay: bigint;
}

export type SolanaDailyLimitResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: 409;
      readonly code: 'SOLANA_DAILY_LIMIT';
      /** Logged, never returned (§7.2 carries no extra field). */
      readonly cause: SolanaDailyLimitCause;
    };

type SolanaDailyLimitCause =
  'claims' | 'amount' | 'unreadable_row' | 'invalid_input';

function refused(cause: SolanaDailyLimitCause): SolanaDailyLimitResult {
  return { ok: false, status: 409, code: 'SOLANA_DAILY_LIMIT', cause };
}

function parsePayoutAtomic(value: unknown): bigint | null {
  if (typeof value !== 'string' || !PAYOUT_ATOMIC.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= U64_MAX ? parsed : null;
}

export function evaluateSolanaDailyLimit(
  input: SolanaDailyLimitInput,
): SolanaDailyLimitResult {
  const { rows, payoutAtomic, maxClaimsPerDay, maxAtomicPerDay } = input;
  // Fail closed on inputs no comparison can trust: a NaN or fractional claim
  // limit makes `>=` false for every count, and a non-positive payout would
  // lower the sum it is checked against.
  if (
    !Number.isSafeInteger(maxClaimsPerDay) ||
    maxClaimsPerDay < 0 ||
    typeof maxAtomicPerDay !== 'bigint' ||
    maxAtomicPerDay < 0n ||
    typeof payoutAtomic !== 'bigint' ||
    payoutAtomic <= 0n
  ) {
    return refused('invalid_input');
  }
  if (rows.length >= maxClaimsPerDay) return refused('claims');

  let sum = 0n;
  for (const row of rows) {
    const amount = parsePayoutAtomic(row.solana_amount_atomic);
    // A counted row whose amount cannot be read could be any size: refuse
    // rather than undercount the day.
    if (amount === null) return refused('unreadable_row');
    sum += amount;
  }
  // Inclusive of this request (D-R27).
  if (sum + payoutAtomic > maxAtomicPerDay) return refused('amount');
  return { ok: true };
}
