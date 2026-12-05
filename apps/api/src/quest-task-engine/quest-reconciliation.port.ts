import type { Logger } from '@nestjs/common';
import type { Types } from 'mongoose';
import type { CashbackLockStage } from 'src/withdraw/cashback-lock';

/**
 * A quarantine row the resolution reads: every stored field, as the schema
 * casts it, with ids still ObjectIds and dates still Dates. The verified
 * payload is kept as stored, an empty object inside it included.
 */
export type VerifiedQuarantineRow = {
  _id: Types.ObjectId;
  ambiguity_key: string;
  source: string;
  provider_account: string;
  provider_conversion_id: string;
  reason: string;
  observed_high_water_version: number;
  payload: Record<string, unknown>;
  authoritative_payload: Record<string, unknown>;
  authoritative_verified_at: Date;
  authoritative_source?: string;
  status: string;
  resolved_at?: Date;
  resolution_transition_id?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** An account transition row: every stored field, as the schema casts it. */
export type AccountTransitionRow = {
  _id: Types.ObjectId;
  transition_id: string;
  user_id: Types.ObjectId;
  version: number;
  registration_source: string;
  referrer_id?: Types.ObjectId;
  occurred_at: Date;
  payload_hash: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/**
 * A conversion transition row: the whole stored row, as the schema casts it
 * (`toObject()`), which the outbox repair copies into the outbox payload.
 */
export type ConversionTransitionRow = Record<string, unknown> & {
  _id: Types.ObjectId;
  transition_id: string;
  event_type: string;
  transition_version: number;
  occurred_at: Date;
};

/** An `_id` window: after `after` and before `before`, each bound exclusive and optional. */
export type TransitionIdRange = {
  after?: Types.ObjectId;
  before?: Types.ObjectId;
};

/** The cursor field that holds one source's high water. */
export type ReconciliationHighWaterField =
  'account_high_water_id' | 'conversion_high_water_id';

/**
 * The scheduled scan's one cursor row: its lease and where each source got to.
 */
export type ReconciliationCursor = {
  _id: string;
  owner_token?: string;
  lease_expires_at?: Date;
  account_high_water_id?: Types.ObjectId;
  conversion_high_water_id?: Types.ObjectId;
};

/** The logger the cashback lock writes its lines to. */
export type CashbackLockLogger = Pick<Logger, 'log' | 'warn'>;

/**
 * The quest reconciliation's port of the data-access layer (#6403 Part 3c-2).
 * `QuestReconciliationService` reads the quarantine and both transition
 * collections, keeps its scan cursor and locks a verified order's cashback
 * only through it. `MongoQuestReconciliationAdapter` is the MongoDB side.
 *
 * The resolution is a money path: the verified payload it replays can make an
 * order Confirmed, and the cashback lock after it fixes the member's cashback.
 * The cursor lease decides which process scans, so a lease two processes
 * both hold, or a high water a stale owner moves, repairs or skips award
 * events.
 *
 * Every method throws when the store fails, except `lockConfirmedCashback`,
 * which warns and swallows as it always has. None answers an empty list,
 * `null` or `false` for a store that is down.
 */
export abstract class QuestReconciliationPort {
  /**
   * Up to `limit` quarantine rows, oldest `createdAt` first, that are
   * `pending`, hold a verified payload that is a document (or a list holding
   * one), and hold a verified time that is a date.
   */
  abstract findVerifiedPendingQuarantine(
    limit: number,
  ): Promise<VerifiedQuarantineRow[]>;

  /**
   * Marks quarantine row `id` `dismissed` at `resolvedAt`, only while it is
   * still `pending`. A row another writer settled first is left as it is.
   */
  abstract dismissPendingQuarantine(
    id: Types.ObjectId,
    resolvedAt: Date,
  ): Promise<void>;

  /**
   * Marks quarantine row `id` `resolved` at `resolvedAt`, with
   * `resolutionTransitionId` when one is given (no such field otherwise),
   * only while it is still `pending`. `true` when exactly that row matched.
   */
  abstract resolvePendingQuarantine(
    id: Types.ObjectId,
    resolvedAt: Date,
    resolutionTransitionId: string | undefined,
  ): Promise<boolean>;

  /** Up to `size` account transitions in `range`, lowest `_id` first. */
  abstract accountTransitionPage(
    range: TransitionIdRange,
    size: number,
  ): Promise<AccountTransitionRow[]>;

  /**
   * Up to `size` conversion transitions in `range` that are not marked
   * `quarantined: true`, lowest `_id` first.
   */
  abstract conversionTransitionPage(
    range: TransitionIdRange,
    size: number,
  ): Promise<ConversionTransitionRow[]>;

  /**
   * Leases the cursor to `ownerToken` until `leaseExpiresAt` when its lease
   * time is at or before `now` or absent (never one stored as null), and
   * creates the cursor, leased, when there is none. Answers the cursor as it
   * is after the write, or `null` when another process holds the lease.
   */
  abstract acquireCursorLease(
    ownerToken: string,
    now: Date,
    leaseExpiresAt: Date,
  ): Promise<ReconciliationCursor | null>;

  /**
   * Sets the cursor's `field` to `highWater`, only while `ownerToken` holds
   * it. `false` when another process took the lease.
   */
  abstract advanceCursor(
    ownerToken: string,
    field: ReconciliationHighWaterField,
    highWater: Types.ObjectId,
  ): Promise<boolean>;

  /**
   * Ends `ownerToken`'s lease at `releasedAt` and removes its token, only
   * while it holds the cursor. A lease another process took is left as it is.
   */
  abstract releaseCursorLease(
    ownerToken: string,
    releasedAt: Date,
  ): Promise<void>;

  /**
   * #3106: locks the member cashback of the stored order `conversion`
   * addresses, once, if it is Confirmed (`lockConfirmedCashbackAndLog`, run
   * unchanged, with no session and not fail-closed). Off while
   * CASHBACK_LOCK_ENABLED is not `1`: nothing is read, written or logged.
   * A lock writes `cashback_locked conversion_id=<id> stage=<stage>` to
   * `logger.log`. A store failure is warned on `logger` as
   * `cashback_lock_failed` and swallowed. It answers nothing.
   */
  abstract lockConfirmedCashback(
    conversion: Record<string, unknown>,
    stage: CashbackLockStage,
    logger: CashbackLockLogger,
  ): Promise<void>;
}
