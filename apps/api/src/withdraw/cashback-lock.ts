import type { Logger } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import {
  isConfirmedConversion,
  resolvePaidOnlyWithdrawFrom,
} from 'src/common/confirmed-conversion';

import {
  storedRowFilter,
  type FeeSingletonLike,
} from './purchase-terms-snapshot';
import { isFeeExemptConversion } from './synthetic-payout-conversion';
import {
  purchaseTermsNet,
  storedPurchaseTerms,
  storedTermsCapIsOff,
} from './withdraw-conversion-cap';

/**
 * #3106 — lock each order's member cashback once it is Confirmed.
 *
 * Owner decision (2 Oct 2026): while Pending the amount follows the partner;
 * at Confirmed the member's cashback is locked for good; any later partner
 * change is its own line, never a silent re-price. Confirmed is the #3107 rule
 * (`isConfirmedConversion`).
 *
 * The ingest calls `lockConfirmedCashback` before it writes a partner notice
 * and again as its last write; a reviewed hold release and a claim attach call
 * it right after they approve an order; and the task-v2 reconciliation calls it
 * right after it applies or replays a provider-verified quarantine payload. An
 * order it reads as Confirmed,
 * with saved purchase-time terms and no lock yet, gets `locked_cashback`: the
 * amount every reader already shows for it (`purchaseTermsNet`, cut to 2
 * decimals), with the partner payout it came from (`locked_payout`) and the
 * time (`locked_at`).
 * `payout` keeps the partner's latest amount. Written once: guarded on
 * `locked_cashback` being absent and on the payout and status it read.
 *
 * Not locked, so worked out exactly as before: Pending orders, payouts
 * GoGoCash minted, a stored payout of 0, rows waiting for an exchange rate,
 * and orders without saved terms (stored before #3803 and not stamped since).
 *
 * #6358 Part 2 A2: a caller may pass a `session`. The lock's reads and its
 * compare-and-set then run in that session's transaction, so it reads the
 * order as the transaction sees it and commits or aborts with it. Without
 * one, every call is exactly as before.
 */
export const CASHBACK_LOCK_FIELDS = [
  'locked_cashback',
  'locked_payout',
  'locked_at',
] as const;

/**
 * The kill switch. Fail-closed: only the literal `1` turns the lock on; unset,
 * `0`, `true` or ` 1 ` keep it off. Off, nothing is locked and saved locks are
 * not read, so every amount is worked out exactly as before. Read on every
 * call, never at module load.
 */
export function isCashbackLockEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env.CASHBACK_LOCK_ENABLED === '1';
}

/**
 * The member cashback saved when an order became Confirmed, or null when the
 * switch is off or there is none: that order is worked out exactly as before.
 * Only a number at or above 0 counts, the same test as the wallet
 * aggregation's (`buildConversionPayoutStages`).
 */
export function lockedCashbackOf(
  row:
    { locked_cashback?: unknown; [field: string]: unknown } | null | undefined,
  env: NodeJS.Dict<string> = process.env,
): number | null {
  if (!isCashbackLockEnabled(env)) return null;
  const value = row?.locked_cashback;
  return typeof value === 'number' && value >= 0 ? value : null;
}

export type CashbackLockOutcome =
  | 'off'
  | 'missing'
  | 'already_locked'
  | 'fee_exempt'
  | 'fx_pending'
  | 'not_confirmed'
  | 'no_terms'
  | 'payout_unreadable'
  | 'payout_zero'
  | 'fee_limit_unreadable'
  | 'raced'
  | 'locked';

/** The last argument of a read or write that runs it in the caller's transaction. */
type InSession = { session: ClientSession };

/** The conversion read and the lock write; a Mongoose model fits. */
type CashbackLockConversionStore = {
  findOne: (
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
    options?: InSession,
  ) => { lean: () => PromiseLike<unknown> };
  updateOne: (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: InSession,
  ) => PromiseLike<unknown>;
};

/** The Fee Structure singleton read; a Mongoose FeeRate model fits. */
type CashbackLockFeeReader = {
  findOne: (
    filter?: Record<string, unknown>,
    projection?: null,
    options?: InSession,
  ) => { lean: () => PromiseLike<unknown> };
};

/** `{ session }` as a call's last argument, or nothing, so the call is as before. */
function sessionArgs(
  session: ClientSession | null | undefined,
): [] | [InSession] {
  return session ? [{ session }] : [];
}

/** The stored fields the lock reads. A fresh copy is passed on every read. */
const LOCK_READ_PROJECTION: Record<string, 1> = {
  _id: 1,
  conversion_status: 1,
  source: 1,
  offer_name: 1,
  quest_synthetic_reward: 1,
  datetime_conversion: 1,
  partner_status: 1,
  partner_paid_at: 1,
  partner_approved_at: 1,
  partner_reversal_open_at: 1,
  ingest_fx_pending: 1,
  payout: 1,
  terms_fee_percent: 1,
  terms_max_cap: 1,
  locked_cashback: 1,
};

/**
 * Lock the member cashback of the stored order a conversion payload addresses,
 * once, if it is Confirmed. Returns what it did; never throws on a business
 * reason. A store error is thrown: with a session it escapes the caller's
 * transaction; without one `lockConfirmedCashbackAndLog` logs and swallows
 * it, unless the caller passes `failClosed` (#6358 Q3), when it escapes too.
 */
export async function lockConfirmedCashback(
  deps: {
    conversionModel: CashbackLockConversionStore;
    feeRateModel?: CashbackLockFeeReader | null;
    env?: NodeJS.Dict<string>;
    now?: () => Date;
    /**
     * #6358 Part 2 A2: the caller's transaction. Present, the reads and the
     * compare-and-set run in it. Absent, nothing runs in a transaction.
     */
    session?: ClientSession | null;
  },
  conversion: Record<string, unknown>,
): Promise<CashbackLockOutcome> {
  const env = deps.env ?? process.env;
  if (!isCashbackLockEnabled(env)) return 'off';
  const row = (await deps.conversionModel
    .findOne(
      storedRowFilter(conversion),
      { ...LOCK_READ_PROJECTION },
      ...sessionArgs(deps.session),
    )
    .lean()) as Record<string, unknown> | null;
  if (!row || row._id === undefined) return 'missing';
  if (row.locked_cashback !== undefined) return 'already_locked';
  if (isFeeExemptConversion(row)) return 'fee_exempt';
  if (row.ingest_fx_pending === true) return 'fx_pending';
  if (!isConfirmedConversion(row, resolvePaidOnlyWithdrawFrom(env))) {
    return 'not_confirmed';
  }
  if (storedPurchaseTerms(row, Number.POSITIVE_INFINITY) === null) {
    return 'no_terms';
  }
  const payout = row.payout;
  if (typeof payout !== 'number' || !Number.isFinite(payout) || payout < 0) {
    return 'payout_unreadable';
  }
  // The mappers store 0 when the partner sends no amount, so a stored 0 may
  // not be the partner's amount. It is not locked: the order keeps following
  // the partner until a real amount is Confirmed (#3106).
  if (payout === 0) return 'payout_zero';
  // #2837 / D1: a saved cap that is Off pays the live global limit. Lock it
  // only when that limit is readable, never the fail-closed 0.
  let feeMaxCap = Number.POSITIVE_INFINITY;
  if (storedTermsCapIsOff(row)) {
    const feeRead = deps.session
      ? deps.feeRateModel?.findOne({}, null, { session: deps.session })
      : deps.feeRateModel?.findOne();
    const fee = (await feeRead?.lean()) as FeeSingletonLike | undefined;
    const limit = fee?.max_cap;
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
      return 'fee_limit_unreadable';
    }
    feeMaxCap = limit;
  }
  const terms = storedPurchaseTerms(row, feeMaxCap);
  if (terms === null) return 'no_terms';
  const result = (await deps.conversionModel.updateOne(
    {
      _id: row._id,
      locked_cashback: { $exists: false },
      payout,
      conversion_status: row.conversion_status,
    },
    {
      $set: {
        locked_cashback: purchaseTermsNet(payout, terms),
        locked_payout: payout,
        locked_at: deps.now ? deps.now() : new Date(),
      },
    },
    ...sessionArgs(deps.session),
  )) as { modifiedCount?: number } | null;
  return (result?.modifiedCount ?? 0) > 0 ? 'locked' : 'raced';
}

/** Where a lock attempt ran; the `cashback_*` log lines name it (#3106). */
export type CashbackLockStage =
  | 'before_write'
  | 'after_write'
  | 'after_release'
  | 'after_claim_attach'
  | 'after_reconciliation';

/**
 * `lockConfirmedCashback` with the log lines the rollout watches, shared by
 * every caller so each stage logs the same way. Without a session and without
 * `failClosed` it never throws: any error the lock throws is warned as
 * `cashback_lock_failed` and swallowed, so the write that called it goes
 * ahead and the order keeps today's computation until a later call locks it.
 *
 * #6358 Part 2 A2: with a session, any error the lock throws (a store error,
 * or a fault in the lock itself) escapes unlogged. Inside a transaction a
 * failed lock cannot be skipped: MongoDB may already have aborted the
 * transaction, and only an error that reaches `withTransaction` lets it
 * retry a write conflict. The caller logs it. Business outcomes
 * (`raced`, `payout_zero`, `no_terms` and the rest) still return quietly.
 *
 * #6358 founder decision "Q3 legacy: A": `failClosed` makes such an error
 * escape unlogged without a session too, for the first lock of a write made
 * under the scheduler write fence on the legacy lifecycle path, which has no
 * transaction. The caller logs it and delays the notice. Business outcomes
 * still return quietly.
 *
 * A stored payout of 0 (`payout_zero`) is expected, because the mappers store 0
 * for a missing commission, and repeats on every re-read of an order that stays
 * at 0, so it is logged, not warned. `raced`, `payout_unreadable` and
 * `fee_limit_unreadable` are warnings. Every other outcome is silent.
 */
export async function lockConfirmedCashbackAndLog(
  deps: Parameters<typeof lockConfirmedCashback>[0],
  conversion: Record<string, unknown>,
  stage: CashbackLockStage,
  logger: Pick<Logger, 'log' | 'warn'>,
  options: { failClosed?: boolean } = {},
): Promise<void> {
  try {
    const outcome = await lockConfirmedCashback(deps, conversion);
    if (outcome === 'locked') {
      logger.log(
        `cashback_locked conversion_id=${String(conversion.conversion_id)} stage=${stage}`,
      );
    } else if (outcome === 'payout_zero') {
      logger.log(
        `cashback_not_locked conversion_id=${String(conversion.conversion_id)} stage=${stage} reason=${outcome}`,
      );
    } else if (
      outcome === 'raced' ||
      outcome === 'payout_unreadable' ||
      outcome === 'fee_limit_unreadable'
    ) {
      logger.warn(
        `cashback_not_locked conversion_id=${String(conversion.conversion_id)} stage=${stage} reason=${outcome}`,
      );
    }
  } catch (error) {
    if (deps.session || options.failClosed) throw error;
    logger.warn(
      `cashback_lock_failed conversion_id=${String(conversion.conversion_id)} stage=${stage} reason=${
        error instanceof Error ? error.name : 'UnknownError'
      }`,
    );
  }
}
