import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type { RewardedAdPermitStatus } from './schemas/rewarded-ad-permit.schema';

/**
 * The rewarded-ad permit's port of the data-access layer (Neon move, S1.5,
 * #6395 Part 5). `RewardedAdsService` and `RewardedAdsDoubleService` read
 * and write the permit collection only through it;
 * `MongoRewardedAdPermitAdapter` is the MongoDB side, and every adapter runs
 * the shared contract in `rewarded-ad-permit.port.contract.ts`.
 *
 * Only the permit collection is behind this port. The Point ledger the ads
 * module reads (the double's grants) and writes (the mint, through
 * `PointService`) stays where it is until #6403 (decision 1 on #6395).
 *
 * A permit is one ad view's nonce. The store keeps four fences the money
 * path relies on, as unique indexes: one permit per id, one issued permit per
 * member, one permit per SSV transaction, one consumed permit per doubled
 * grant. A write one of them refuses is a named result (`'duplicate'`) where
 * the services decide what it means, so no service reads a store's error
 * code. Member ids are the ObjectIds the services hold today; a store that
 * keeps them another way maps them in its adapter.
 */

/**
 * How long the settlement sweep's page read may run on the database (#9046
 * review). Its index serves the read in milliseconds; this only ends a read
 * the database never answers, well inside the cron's run bound.
 */
export const UNSETTLED_READ_MAX_MS = 20_000;

/**
 * Why a consumed permit was marked settled without the points it was
 * consumed for, or (`double_reversal_unverified`) with points a person must
 * check (#9046 review). Stored with the first settle mark, for operators to
 * find the permit and its ledger key without any id in a log. A permit paid
 * in full has none.
 */
export type PermitSettledReason =
  | 'key_conflict'
  | 'double_incomplete'
  | 'member_merged'
  | 'member_closed'
  | 'member_missing'
  | 'double_reversal_unverified';

/**
 * The one reason a permit is marked with although its points were written
 * (#9095): every other reason means nothing was paid.
 */
export const PAID_SETTLED_REASON = 'double_reversal_unverified' as const;

/**
 * A permit's settle mark as one read sees it (#9095 follow-up): the reason
 * stored with it (null for no mark, or a mark with no reason), and whether
 * the store can hold a mark at all (false only on a Postgres database that
 * migration 0067 has not reached, or for no such permit).
 */
export type PermitSettleMark = {
  reason: PermitSettledReason | null;
  markable: boolean;
};

/** A permit as stored. */
export type StoredRewardedAdPermit = {
  permit_id: string;
  user_id: Types.ObjectId;
  placement_id: string;
  status: RewardedAdPermitStatus;
  /** The Bangkok day (YYYY-MM-DD) the permit counts toward. */
  day_key: string;
  expires_at: Date;
  ssv_transaction_id?: string;
  point_idempotency_key?: string;
  /** Double reward only: the grant's source and identity, fixed at issue. */
  grant_source?: string;
  grant_key?: string;
  /**
   * The points the permit pays, fixed when its callback consumes it (a
   * double's from issue too). A daily-bonus permit consumed before the
   * amount was stored has none.
   */
  reward_points?: number;
  createdAt?: Date;
  updatedAt?: Date;
};

/**
 * Where the settlement sweep's read resumes: strictly after this permit in
 * the read's (`updatedAt`, `permit_id`) order. `permit_id` is unique, so the
 * order is total and a permit that shares its `updatedAt` with the cursor's
 * is never skipped. A store that keeps finer times than a Date (Postgres
 * keeps microseconds) resumes after the cursor permit's own stored time, so
 * a read never returns that permit again. `{ updatedAt: new Date(0),
 * permitId: '' }` starts from the oldest.
 */
export type UnsettledCursor = {
  readonly updatedAt: Date;
  readonly permitId: string;
};

/** A permit to add, as `RewardedAdsService.issuePermit` builds it. */
export type NewRewardedAdPermit = {
  permit_id: string;
  user_id: Types.ObjectId;
  placement_id: string;
  status: 'issued';
  day_key: string;
  expires_at: Date;
  grant_source?: string;
  grant_key?: string;
  reward_points?: number;
};

/** What a daily-bonus SSV callback stores on the permit it consumes. */
export type DailyBonusReceipt = {
  ssvTransactionId: string;
  /** The Point idempotency key the mint uses. */
  pointIdempotencyKey: string;
  /**
   * The points the mint writes, fixed here so a later write of this permit
   * (a retried callback or the settlement sweep) writes the same amount.
   */
  rewardPoints: number;
};

/**
 * What a double's SSV callback stores on the permit it consumes; its
 * `rewardPoints` is re-resolved at the callback.
 */
export type DoubleReceipt = DailyBonusReceipt;

export type ConsumeDoubleResult =
  | { readonly outcome: 'consumed'; readonly permit: StoredRewardedAdPermit }
  /** No permit with this id is issued and unexpired at `now`. */
  | { readonly outcome: 'not_issued' }
  /**
   * A unique index refused the write (another permit for this grant, or
   * for this SSV transaction, was consumed first). The permit is unchanged.
   */
  | { readonly outcome: 'duplicate' };

export abstract class RewardedAdPermitPort {
  /**
   * Adds the permit as given. A permit a unique index refuses (the member
   * already holds an issued permit, or the id is taken) is `'duplicate'` and
   * changes nothing; any other failure throws.
   */
  abstract issue(permit: NewRewardedAdPermit): Promise<'issued' | 'duplicate'>;

  /**
   * The member's issued permit that is still live at `now` (its `expires_at`
   * strictly after `now`), or null.
   */
  abstract findOutstanding(
    userId: Types.ObjectId,
    now: Date,
  ): Promise<StoredRewardedAdPermit | null>;

  /** The permit with this exact id, whatever its status, or null. */
  abstract findByPermitId(
    permitId: string,
  ): Promise<StoredRewardedAdPermit | null>;

  /**
   * The member's consumed permit updated last whose points were written, or
   * null (#9095, the founder's server-only rule of 12 Dec 2026): it carries
   * a settle mark with no reason, or with `PAID_SETTLED_REASON`. A permit
   * consumed but not marked yet (its callback still writing, or left for the
   * sweep) and one marked without its points are not. Its `updatedAt` is the
   * member's last grant time. A Postgres database that migration 0067 has
   * not reached keeps no settle mark, so there every consumed permit counts,
   * as before.
   */
  abstract findLastGranted(
    userId: Types.ObjectId,
  ): Promise<StoredRewardedAdPermit | null>;

  /**
   * How many of the member's permits were consumed on this Bangkok day
   * (`day_key`): the count the daily cap is held against.
   */
  abstract countConsumedOnDay(
    userId: Types.ObjectId,
    dayKey: string,
  ): Promise<number>;

  /** Marks this permit expired if it is issued; any other status stays. */
  abstract expire(permitId: string): Promise<void>;

  /**
   * Marks every issued permit of the member whose `expires_at` is at or
   * before `now` expired, so the one-issued-permit fence frees up.
   */
  abstract expireStale(userId: Types.ObjectId, now: Date): Promise<void>;

  /**
   * The daily bonus's SSV callback: consumes the permit if it is issued and
   * live at `now` (`expires_at` strictly after `now`), storing the receipt.
   * Returns the permit as stored after the write, or null when it was not
   * issued and live, so a retried callback changes nothing. A write a unique
   * index refuses throws, as it did before the move: the daily bonus has no
   * answer for it.
   */
  abstract consumeDailyBonus(
    permitId: string,
    now: Date,
    receipt: DailyBonusReceipt,
  ): Promise<StoredRewardedAdPermit | null>;

  /**
   * A double's SSV callback: as `consumeDailyBonus`, and it also fixes the
   * points the double pays. A write a unique index refuses is `'duplicate'`.
   */
  abstract consumeDouble(
    permitId: string,
    now: Date,
    receipt: DoubleReceipt,
  ): Promise<ConsumeDoubleResult>;

  /** Whether a consumed permit doubles this grant identity. */
  abstract isGrantConsumed(grantKey: string): Promise<boolean>;

  /**
   * The reason stored with this permit's settle mark, or null: no such
   * permit, no mark, a mark with no reason, or a Postgres database that
   * migration 0067 has not reached (it can hold no mark). The SSV callback
   * reads it before it writes a retried callback again, so a refusal stays
   * final (#9095).
   */
  abstract findSettledReason(
    permitId: string,
  ): Promise<PermitSettledReason | null>;

  /**
   * The permit's settle mark as `tx` sees it, read in the caller's
   * transaction (null: on its own) (#9095 follow-up). The rewarded-ad points
   * write reads it under the member lock, in its own transaction: a refusal
   * another write stored before that lock is seen, and the write knows
   * whether the store can take the paid mark it writes with its points.
   */
  abstract findSettleMark(
    permitId: string,
    tx: TransactionToken | null,
  ): Promise<PermitSettleMark>;

  /**
   * Records that this consumed permit's points write finished, at `at`, with
   * `reason` when it ended without its points or needs a person to look
   * (else `null`).
   * Only a consumed permit with no such record changes: the first record,
   * reason included, stays. The permit's `updatedAt` stays the consume time,
   * the member's last grant time the status reports. A settled permit drops
   * out of `findUnsettled`; `findLastGranted` and `findSettledReason` read
   * the record back, and operators read the reason in the store. Only this
   * method and `findUnsettled` need the store to hold it: a Postgres
   * database before migration 0067 serves every other method, those two
   * reads included. With a token, the record is written in the caller's
   * transaction and commits or rolls back with it (#9095 follow-up: the
   * rewarded-ad points write stores its paid mark, or a closed member's
   * refusal, with its own write); with `null` it is written on its own. The
   * token is required, so a caller inside a transaction cannot leave it out
   * by mistake and write outside it (#6557).
   */
  abstract markSettled(
    permitId: string,
    at: Date,
    reason: PermitSettledReason | null,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * The settlement sweep's read: consumed permits that carry a ledger key
   * and no settled record, with `updatedAt` strictly before `before`, in
   * (`updatedAt`, `permit_id`) order strictly after `after`, at most `limit`
   * of them. Bounded by the database: a read past `UNSETTLED_READ_MAX_MS`
   * is cancelled and throws (MongoDB `maxTimeMS`, PostgreSQL
   * `statement_timeout`), so a run never waits on it for good.
   */
  abstract findUnsettled(
    after: UnsettledCursor,
    before: Date,
    limit: number,
  ): Promise<StoredRewardedAdPermit[]>;
}
