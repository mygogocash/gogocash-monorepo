import { createHash } from 'node:crypto';

import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model } from 'mongoose';
import { amountBand } from '@gogocash/analytics-schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { hashAnalyticsId } from 'src/analytics/actor-key';
import {
  foldPaidToApproved,
  movesFinalConversionStatusBackwards,
} from 'src/common/conversion-status';
import type { WriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  enrichConversionWithUserId,
  parseUserIdFromAffSub1,
} from 'src/withdraw/conversion-user-id.util';
import {
  Conversion,
  ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';

import {
  QuestConversionQuarantine,
  QuestConversionQuarantineDocument,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionDocument,
} from './schemas/quest-conversion-transition.schema';
import {
  QuestOutbox,
  QuestOutboxDocument,
} from './schemas/quest-outbox.schema';
import { QuestTaskTransactionService } from './quest-task-transaction.service';
import {
  canonicalConversionAddress,
  CanonicalConversionAddress,
  canonicalConversionIdentity,
} from './conversion-provider-identity';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import {
  MERCHANT_ORDER_CLAIMS_COLLECTION,
  MERCHANT_ORDER_IDENTITY_CONFLICT_REASON,
  type MerchantOrderIdentityStrategy,
  merchantOrderAdvSubFields,
  merchantOrderClaim,
  merchantOrderExistingOwnerFilter,
  resolveMerchantOrderIdentity,
} from './merchant-order-claim';

/** Plain words for the ops email; the strategy names are for logs. */
const MERCHANT_ORDER_MATCH_LABEL: Record<
  MerchantOrderIdentityStrategy,
  string
> = {
  shopee_adv_sub1: 'Shopee order number and item',
  trip_booking: 'Trip.com booking number',
  adv_sub2_line: 'Order number and item',
  adv_sub2: 'Order number',
};

export type ConversionLifecycleAdapter =
  | 'postback'
  | 'authoritative_pull'
  | 'admin'
  | 'break_glass'
  | 'reconciliation';

export type ConversionLifecycleOptions = {
  adapter?: ConversionLifecycleAdapter;
  authoritative?: boolean;
  provider_transition_version?: number;
  occurred_at?: Date;
  /**
   * Required forensic side effect that must commit with a newly applied
   * conversion. Internal only: callers must never use it for network I/O.
   */
  afterApplyInTransaction?: (
    session: ClientSession | undefined,
    outcome: ConversionLifecycleOutcome,
  ) => Promise<void>;
  /**
   * Opt in to running `afterApplyInTransaction` WITHOUT a transaction when the
   * database has no durable journal yet (pre-task-v2). Default is to refuse,
   * which is why this is an explicit flag and not a silent fallback: a caller
   * must state that a non-atomic forensic write is acceptable for its own
   * operation.
   *
   * #1874 — the quarantine release is the one operation where refusing is worse
   * than a weaker guarantee. Production has no canonical fence, so the admin
   * Release button returned a permanent 503 and real members' money stayed
   * stuck. The released conversion row itself carries `released_at`,
   * `released_by` and `release_note`, so the primary forensic record lives on
   * the row either way; this option only decides whether the
   * `admin_activity_events` mirror is written inside the same transaction.
   */
  allowNonTransactionalAudit?: boolean;
  /**
   * #5185 (#5740 review L4): a filter the stored row must still match when
   * the write lands, for a caller that checked the row before it asked for
   * the write. It is part of the write itself: the legacy path adds it to
   * its conditional update, and the task-v2 path reads it in the
   * transaction, before any write, and adds it to its compare-and-set (a
   * write that lands meanwhile conflicts, so the retry reads it again).
   * When the row no longer matches, nothing is written, no audit or
   * analytics runs, and the outcome is `precondition_failed`. Left out,
   * the ingest is unchanged.
   *
   * The reviewed release passes "still an open hold", so of two releases
   * of one row at once only one writes (`releaseQuarantinedAttribution`).
   */
  onlyIfStoredMatches?: Record<string, unknown>;
  /**
   * #6358 Part 2 A3: the scheduler write fence of the run this write belongs
   * to. Only the conversion ingest passes it, and only when the run has one
   * (`currentWriteFence()`), always with `beforeWriteInTransaction`. On the
   * legacy path (no transaction) `assertHeld()` runs before the hook and
   * before each conversion write, and the update guard is on whatever
   * CONVERSION_UPDATE_GUARD_ENABLED says. The task-v2 path checks the fence
   * in the hook, as the first write of its transaction. Left out, the ingest
   * is unchanged.
   */
  writeFence?: WriteFence;
  /**
   * #6358 Part 2 A3: writes that must commit with this notice, run before
   * any read or write of the ingest. On the task-v2 path it runs first
   * inside the transaction, on every attempt, with that session, so its
   * writes commit or abort with the notice. On the legacy path it runs
   * once, with no session. `{ refuseNotice: true }` stops the notice:
   * nothing more is written, what the hook wrote stands, and the outcome is
   * `ignored_regression`, with no record of its own. A duplicate key it raises
   * is retried once in a new transaction, never read as a merchant-order
   * claim. Internal only, like `afterApplyInTransaction`: no network I/O.
   */
  beforeWriteInTransaction?: (
    session: ClientSession | undefined,
  ) => Promise<{ refuseNotice: boolean }>;
};

export type ConversionLifecycleOutcome = {
  outcome:
    | 'legacy_applied'
    | 'applied'
    | 'duplicate'
    | 'stale'
    | 'quarantined'
    | 'excluded_synthetic'
    /** #3107 — the notice would move a final row back to open (or, on the
     * legacy path, re-approve a rejected row without authority); not written. */
    | 'ignored_regression'
    /** #5185 — the stored row no longer matched `onlyIfStoredMatches`; not
     * written. */
    | 'precondition_failed';
  event_type?: string;
  from_status?: string;
  to_status?: string;
  transition_version?: number;
  source_event_id?: string;
  high_water_version?: number;
  /** Immutable purchase/conversion time — the original occurrence timestamp,
   * distinct from `occurred_at` on the transition record (when we learned of
   * this particular status). Only set on `applied`. */
  conversion_at?: Date;
  /**
   * Set only on a `quarantined` outcome from the merchant-order fence (#3093),
   * so the conflict can be logged and alerted once the quarantine row has
   * committed. Other quarantine reasons leave it unset.
   */
  quarantine_reason?: typeof MERCHANT_ORDER_IDENTITY_CONFLICT_REASON;
  /** Set only on an `ignored_regression` outcome. */
  ignore_reason?: typeof STATUS_REGRESSION_IGNORED_REASON;
  /**
   * #6358 Part 2 (A1b): set only on the `stale` of the legacy update guard,
   * when every try found the row moved on since its read. Nothing was
   * written and nothing judged the row, so a caller that records refusals
   * treats it as a lost race (the reviewed release does).
   */
  stale_reason?: typeof CONVERSION_UPDATE_RACED_REASON;
  /**
   * #6358 Part 2 A3: the transaction that ran the caller's
   * `beforeWriteInTransaction` aborted, so nothing the hook wrote committed,
   * yet this outcome is still answered (a duplicate key read as another
   * order's merchant-order claim, parked after the abort). The caller must
   * not report the hook's writes as made.
   */
  before_write_rolled_back?: true;
};

/**
 * #6358 Part 2 (A1b): the `stale_reason` of a guard `stale`, and the word its
 * log line starts with.
 */
export const CONVERSION_UPDATE_RACED_REASON = 'conversion_update_raced';

/**
 * One status transition as the analytics builder needs it. The journal path
 * fills it from the applied outcome. The legacy path has no journal event, so
 * it sends no `eventType` and keys its `insertKey` on the canonical provider
 * identity (source, provider account, provider conversion id), which every
 * legacy row has.
 */
type LifecycleAnalyticsTransition = {
  fromStatus: string | undefined;
  toStatus: string;
  /** Hashed into the insertId, so a replay of the same key dedupes. */
  insertKey: string | undefined;
  occurredAt: Date | undefined;
  eventType?: string;
  /** Used for conversion_id_hash only when the row carries no conversion_id. */
  conversionIdFallback?: string;
};

/**
 * #3107 — reason on the `quest_conversion_quarantine` record of a partner
 * notice or re-read that was not written because it would have moved a final
 * conversion back to an open status, or (legacy path) because a notice that is
 * not authoritative would have re-approved a rejected conversion. Recorded as
 * already `dismissed`: there is nothing to release, the stored row stays as it
 * was.
 */
const STATUS_REGRESSION_IGNORED_REASON = 'status_regression_ignored';

/**
 * #6358 Part 2 A3: the caller's `beforeWriteInTransaction` refused the notice
 * (the take-back line stands for it). Nothing of the notice was written and
 * no quarantine record is kept; the caller answers it from its own verdict.
 */
function refusedBeforeWrite(): ConversionLifecycleOutcome {
  return { outcome: 'ignored_regression' };
}

/**
 * `ingest_mode` for analytics: 'live' is the ordinary automated path (postback
 * webhook, routine authoritative-pull cron); 'backfill' is a manual or
 * exceptional correction path (admin override, reconciliation sweep, or an
 * emergency break-glass write) — worth separating so a dashboard doesn't
 * conflate a backlog replay with real-time funnel activity.
 */
function ingestMode(
  adapter: ConversionLifecycleAdapter | undefined,
): 'live' | 'backfill' {
  return adapter === 'admin' ||
    adapter === 'break_glass' ||
    adapter === 'reconciliation'
    ? 'backfill'
    : 'live';
}

const REJECTED_STATUSES = new Set([
  'rejected',
  'reversed',
  'cancelled',
  'declined',
]);

type Address = CanonicalConversionAddress;

type MerchantOrderClaimCollection = {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: Record<string, unknown>,
  ): Promise<unknown>;
  findOne(
    filter: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
};

/**
 * Write-path normalizer: defaults a missing status to `pending` and folds
 * `paid` into the single canonical approved state via the shared rule.
 */
function status(value: unknown): string {
  return foldPaidToApproved(
    String(value ?? 'pending')
      .trim()
      .toLowerCase(),
  );
}

function asDate(value: unknown): Date | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function immutableConversionDate(value: unknown): Date | undefined {
  const date = asDate(value);
  return date && date.getTime() > 0 ? date : undefined;
}

function number(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, stable(child)]),
    );
  }
  return value instanceof Date ? value.toISOString() : value;
}

const IMMUTABLE_ATTRIBUTION_FIELDS = [
  'activation_event_id',
  'attribution_source',
  'catalog_offer_id',
  'catalog_offer_source',
  'catalog_max_cap',
  'catalog_currency',
  'catalog_policy_version',
] as const;
const IMMUTABLE_FINANCIAL_IDENTITY_FIELDS = [
  'source',
  'provider_account',
  'provider_conversion_id',
  'offer_id',
  'merchant_id',
  'user_id',
  'aff_sub1',
  // One canonical conversion may never reserve different merchant orders on
  // later postbacks.
  'adv_sub2',
  // Manual conversion provider identity is merchant + order. Bind the exact
  // member/offer/amount/currency effect separately so an authoritative replay
  // cannot rewrite the first pending money command.
  'admin_manual_effect_hash',
] as const;

function immutableAttributionBundle(
  conversion: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    IMMUTABLE_ATTRIBUTION_FIELDS.flatMap((field) =>
      conversion[field] === undefined ? [] : [[field, conversion[field]]],
    ),
  );
}

/**
 * The `lifecycle_payload_hash` a stored conversion carries: what a re-pull or
 * postback of the same order is compared with (duplicate, new transition or
 * quarantine). `QuestConversionLifecycleService.payloadHash` is this function.
 * The hash covers the owner (`user_id`, else `aff_sub1`), so the member merge
 * (#4336 slice B2, review L-e on #5196) recomputes it when it moves a row.
 */
export function conversionLifecyclePayloadHash(
  conversion: Record<string, unknown>,
): string {
  const address = canonicalConversionAddress(conversion);
  return createHash('sha256')
    .update(
      JSON.stringify(
        stable({
          ...address,
          status: status(conversion.conversion_status),
          offer_id: number(conversion.offer_id),
          merchant_id: number(conversion.merchant_id),
          user_id: conversion.user_id
            ? String(conversion.user_id)
            : String(conversion.aff_sub1 ?? ''),
          datetime_conversion:
            asDate(conversion.datetime_conversion)?.toISOString() ?? null,
          currency: String(conversion.currency ?? 'THB').toUpperCase(),
          sale_amount: number(conversion.sale_amount),
          payout: number(conversion.payout),
          base_payout: number(conversion.base_payout),
          bonus_payout: number(conversion.bonus_payout),
          adv_sub2:
            typeof conversion.adv_sub2 === 'string'
              ? conversion.adv_sub2.normalize('NFKC').trim()
              : null,
          quest_synthetic_reward: conversion.quest_synthetic_reward === true,
          ...immutableAttributionBundle(conversion),
        }),
      ),
    )
    .digest('hex');
}

function immutableFinancialIdentityBundle(
  conversion: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    IMMUTABLE_FINANCIAL_IDENTITY_FIELDS.flatMap((field) =>
      conversion[field] === undefined ? [] : [[field, conversion[field]]],
    ),
  );
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * #6358 Part 2 (A1): the guard on the legacy update path has its own switch
 * (founder decision, 15 Nov 2026). Fail-closed: only the literal `1` turns it
 * on; unset, `0`, `true` and ` 1 ` keep it off, and then every legacy read,
 * filter and write is exactly as before. Read on every ingest, never at
 * module load. Written as `env.CONVERSION_UPDATE_GUARD_ENABLED`, so
 * audit/kill-switch-inventory.spec.ts sees the read.
 */
function isConversionUpdateGuardEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env.CONVERSION_UPDATE_GUARD_ENABLED === '1';
}

/**
 * #6358 Part 2 (A1): how often one notice may try the guarded legacy write
 * while other writers keep moving the row: the first try and at most two
 * re-runs, each from a fresh read. After that it writes nothing and answers
 * `stale`.
 */
const LEGACY_UPDATE_ATTEMPTS = 3;

/**
 * What one guarded legacy try returns when its write found the row moved on
 * since its read (or a row that appeared after it read none). Nothing was
 * written. Never leaves `ingestLegacy`.
 */
const LEGACY_UPDATE_RACED = Symbol('legacy_update_raced');

/**
 * #6358 Part 2 (A1): the fields the guarded legacy write must always still
 * find on the row as the read saw it. `updatedAt` moves on a write through
 * the model in a later millisecond; status and payout are compared as well,
 * because some bookkeeping writers pass `timestamps: false`.
 *
 * #7121: Mongoose stamps `updatedAt` from the clock, to the millisecond, so
 * a rival write in the same millisecond keeps it. The guard therefore also
 * compares every field the write itself sets (`legacyReadState`), so a
 * rival change to one of those fields is never written over, whatever the
 * clock reads.
 */
const LEGACY_READ_STATE_FIELDS = [
  'updatedAt',
  'conversion_status',
  'payout',
] as const;

/**
 * #6358 Part 2 (A1b): the guard's clause, built from the row as stored (a
 * lean read), never as the model casts it. A1 compared the cast values, so
 * a row whose payout is stored as text, NaN or Decimal128, or whose
 * `updatedAt` is not a date (written outside the model), never matched its
 * own unchanged read and answered `stale` on every write.
 *
 * It is an `$expr`, because Mongoose casts a plain equality to the schema
 * type (text `'40'` becomes the number 40, which never matches). Mongoose also
 * casts `$expr` comparisons whose left side is a bare `'$path'`, even through
 * `$literal` (`helpers/query/cast$expr.js`, mongoose 9.11.4); a left side of
 * `$ifNull` is not cast. `$ifNull` also makes a missing field read as null,
 * and a value the read did not see is null, so missing and null match each
 * other as before. `$literal` keeps a stored text that starts with `$` from
 * reading as a field path.
 *
 * `writtenFields` are the fields the guarded write sets (#7121). The
 * first-attribution backfill is not one of them: its own `$exists: false`
 * fence guards it, with its own answer.
 */
function legacyReadState(
  storedRow: Record<string, unknown>,
  writtenFields: readonly string[],
): Record<string, unknown> {
  const fields = new Set<string>([
    ...LEGACY_READ_STATE_FIELDS,
    ...writtenFields,
  ]);
  return {
    $expr: {
      $and: [...fields].map((field) => ({
        $eq: [
          { $ifNull: [`$${field}`, null] },
          { $literal: storedRow[field] ?? null },
        ],
      })),
    },
  };
}

function immutableAttributionConflict(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): boolean {
  return IMMUTABLE_ATTRIBUTION_FIELDS.some((field) => {
    if (existing[field] === undefined || incoming[field] === undefined) {
      return false;
    }
    return String(existing[field]) !== String(incoming[field]);
  });
}

function immutableFinancialIdentityConflict(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): boolean {
  if (
    incoming.admin_manual_effect_hash !== undefined &&
    existing.admin_manual_effect_hash === undefined &&
    (existing.raw as { source?: unknown } | undefined)?.source ===
      'admin_manual'
  ) {
    // A row written by an older replica cannot prove it represents the same
    // reviewed effect. Quarantine during a mixed-fleet rollout; never backfill
    // the hash from a potentially different concurrent request.
    return true;
  }
  return IMMUTABLE_FINANCIAL_IDENTITY_FIELDS.some((field) => {
    if (existing[field] === undefined || incoming[field] === undefined) {
      return false;
    }
    return String(existing[field]) !== String(incoming[field]);
  });
}

function preserveImmutableAttribution(
  existing: Record<string, unknown> | null,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...incoming,
    ...(existing ? immutableAttributionBundle(existing) : {}),
  };
}

@Injectable()
export class QuestConversionLifecycleService {
  /** Analytics emits are fire-and-forget; a rejection must be logged, not thrown. */
  private readonly logger = new Logger(QuestConversionLifecycleService.name);
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(QuestConversionTransition.name)
    private readonly transitionModel: Model<QuestConversionTransitionDocument>,
    @InjectModel(QuestConversionQuarantine.name)
    private readonly quarantineModel: Model<QuestConversionQuarantineDocument>,
    @InjectModel(QuestOutbox.name)
    private readonly outboxModel: Model<QuestOutboxDocument>,
    private readonly transactions: QuestTaskTransactionService,
    private readonly revisionFence: QuestRevisionFenceService,
    @Optional() private readonly analytics?: AnalyticsService,
    // #3093: a parked approval must never be silent again. Optional so scripts
    // that build this service by hand keep working; the module spec asserts
    // QuestTaskEngineModule imports OpsAlertModule.
    @Optional() private readonly opsAlerts?: OpsAlertService,
  ) {}

  payloadHash(conversion: Record<string, unknown>): string {
    return conversionLifecyclePayloadHash(conversion);
  }

  /**
   * The pre-task-v2 path. #6358 Part 2 (A1): with the update guard on, a
   * write that finds the row moved on since its read writes nothing, and the
   * notice is judged again from a fresh read (backwards moves included), at
   * most `LEGACY_UPDATE_ATTEMPTS` tries in all. Off, one try, as before.
   */
  private async ingestLegacy(
    conversion: Record<string, unknown>,
    address: Address,
    options: ConversionLifecycleOptions,
  ): Promise<ConversionLifecycleOutcome> {
    // #6358 Part 2 A3: no transaction here, so the hook runs once, before
    // the first read, right after a check that the run still holds the lock.
    if (options.beforeWriteInTransaction) {
      await options.writeFence?.assertHeld();
      const before = await options.beforeWriteInTransaction(undefined);
      if (before.refuseNotice) return refusedBeforeWrite();
    }
    const guardUpdate = this.legacyUpdateGuardOn(options);
    for (let attempt = 1; ; attempt += 1) {
      const outcome = await this.ingestLegacyOnce(
        conversion,
        address,
        options,
        guardUpdate,
      );
      if (outcome !== LEGACY_UPDATE_RACED) return outcome;
      if (attempt >= LEGACY_UPDATE_ATTEMPTS) {
        return this.reportLegacyUpdateRaced(address, options, attempt);
      }
    }
  }

  /**
   * #6358 Part 2 (A1): whether the legacy write must still find the row it
   * read: when its own switch is on, and (A3, founder decision Q1) for
   * every write made under the scheduler lock's write fence, whatever the
   * switch says.
   */
  private legacyUpdateGuardOn(options: ConversionLifecycleOptions): boolean {
    return isConversionUpdateGuardEnabled() || options.writeFence !== undefined;
  }

  /**
   * #6358 Part 2 (A1): every try found the row moved on since its read.
   * Nothing was written; the notice waits for the next one (the pull reads
   * the order again). The log carries ids only: no member, amount or order
   * number.
   */
  private reportLegacyUpdateRaced(
    address: Address,
    options: ConversionLifecycleOptions,
    attempts: number,
  ): ConversionLifecycleOutcome {
    this.logger.warn(
      [
        CONVERSION_UPDATE_RACED_REASON,
        `source=${address.source}`,
        `provider_conversion_id=${address.provider_conversion_id}`,
        `attempts=${attempts}`,
        `adapter=${options.adapter ?? 'unspecified'}`,
      ].join(' '),
    );
    return { outcome: 'stale', stale_reason: CONVERSION_UPDATE_RACED_REASON };
  }

  /**
   * #6358 Part 2 (A1): the guarded first write of the legacy path inserts
   * only. On a row that is already there (one that appeared after the read)
   * it changes nothing, not even `updatedAt`, and answers false. An answer
   * that does not say which happened is uncertain storage state, not
   * permission to go on with a money write.
   */
  private async insertLegacyConversionIfAbsent(
    filter: Record<string, unknown>,
    fields: Record<string, unknown>,
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.conversionModel.findOneAndUpdate(
      filter,
      { $setOnInsert: { ...fields, createdAt: now, updatedAt: now } },
      { upsert: true, includeResultMetadata: true, timestamps: false },
    );
    const updatedExisting = result?.lastErrorObject?.updatedExisting;
    if (typeof updatedExisting !== 'boolean') {
      throw new Error('Conversion first write could not be verified.');
    }
    return !updatedExisting;
  }

  /** One try of the pre-task-v2 path, from its own read of the row. */
  private async ingestLegacyOnce(
    conversion: Record<string, unknown>,
    address: Address,
    options: ConversionLifecycleOptions,
    guardUpdate: boolean,
  ): Promise<ConversionLifecycleOutcome | typeof LEGACY_UPDATE_RACED> {
    // Keep the pre-task-v2 Involve identity contract while the rollout flag
    // is off and its migration fence has not been created. Existing rows
    // have only conversion_id, so matching on the new provider tuple here
    // would insert a second balance-bearing conversion.
    const legacyCompatibleFilter =
      address.source === 'involve' &&
      conversion.conversion_id !== undefined &&
      conversion.conversion_id !== null
        ? { conversion_id: conversion.conversion_id }
        : address;
    // #6358 Part 2 (A1b): with the update guard on, the row is read as
    // stored (lean), the guard's clause is built from those stored types, and
    // the judgement below reads the same row through the model, as before.
    // Off, the read is main's.
    let existing: Record<string, unknown> | null;
    let storedRow: Record<string, unknown> | null = null;
    if (guardUpdate) {
      storedRow = (await this.conversionModel.findOne(
        legacyCompatibleFilter,
        null,
        { lean: true },
      )) as unknown as Record<string, unknown> | null;
      existing = storedRow
        ? (this.conversionModel.hydrate(storedRow) as unknown as Record<
            string,
            unknown
          >)
        : null;
    } else {
      existing = (await this.conversionModel.findOne(
        legacyCompatibleFilter,
      )) as unknown as Record<string, unknown> | null;
    }
    // #5185: a conditional caller checked a row that must still be there;
    // it never inserts one.
    const storedGuard = options.onlyIfStoredMatches;
    if (storedGuard && !existing) {
      return { outcome: 'precondition_failed' };
    }
    if (
      existing &&
      (immutableAttributionConflict(existing, conversion) ||
        immutableFinancialIdentityConflict(existing, conversion))
    ) {
      return this.quarantineImmutableTimestamp(
        address,
        0,
        conversion,
        'immutable_attribution_conflict',
      );
    }
    // #3107 — production still writes through this path, which used to save
    // whichever notice arrived last: a late or repeated "pending" after
    // "approved" moved the order back and pulled the money out of Available.
    // The same last-write-wins let a stale "approved" re-approve a rejected
    // order, so that move is refused here too unless it is authoritative.
    if (
      existing &&
      (this.refusesBackwardsMove(existing, conversion, options) ||
        this.refusesUnconfirmedReapproval(existing, conversion, options))
    ) {
      return this.recordIgnoredRegression(
        address,
        0,
        existing,
        conversion,
        options,
      );
    }
    // #6358 Part 2 A3: the merchant-order claim below is a write.
    if (
      options.writeFence &&
      this.shouldFenceMerchantOrder(conversion, options) &&
      merchantOrderClaim(conversion, address)
    ) {
      await options.writeFence.assertHeld();
    }
    if (
      this.shouldFenceMerchantOrder(conversion, options) &&
      !(await this.claimMerchantOrder(conversion, address))
    ) {
      // No transaction on this path: the quarantine row is already written.
      const parked = await this.quarantineMerchantOrderConflict(
        address,
        0,
        conversion,
      );
      this.reportMerchantOrderConflict(conversion, address);
      return parked;
    }
    const canonicalConversion = preserveImmutableAttribution(
      existing,
      enrichConversionWithUserId({
        ...conversion,
        ...address,
        conversion_status: status(conversion.conversion_status),
      } as never),
    );
    const immutableBundle = immutableAttributionBundle(canonicalConversion);
    const immutableFinancialBundle =
      immutableFinancialIdentityBundle(canonicalConversion);
    const immutableInsertBundle = {
      ...immutableFinancialBundle,
      ...immutableBundle,
    };
    const mutableProjection = { ...canonicalConversion };
    for (const field of [
      ...IMMUTABLE_ATTRIBUTION_FIELDS,
      ...IMMUTABLE_FINANCIAL_IDENTITY_FIELDS,
    ]) {
      delete mutableProjection[field];
    }
    if (existing) {
      const attributionBackfillFields = IMMUTABLE_ATTRIBUTION_FIELDS.filter(
        (field) =>
          existing[field] === undefined && immutableBundle[field] !== undefined,
      );
      const financialIdentityBackfillFields =
        IMMUTABLE_FINANCIAL_IDENTITY_FIELDS.filter(
          (field) =>
            existing[field] === undefined &&
            canonicalConversion[field] !== undefined,
        );
      const backfillFields = [
        ...attributionBackfillFields,
        ...financialIdentityBackfillFields,
      ];
      // #5185: the caller's guard is a clause of this one write, so two
      // conditional writers cannot both match the row they checked.
      // #6358 Part 2 (A1): with the update guard on, so is the row as it
      // was read (`readState`, from the stored types), so a writer that
      // landed since is never overwritten.
      const readState = storedRow
        ? legacyReadState(storedRow, Object.keys(mutableProjection))
        : undefined;
      const writeConditions = [
        ...backfillFields.map((field) => ({
          [field]: { $exists: false },
        })),
        ...(storedGuard ? [storedGuard] : []),
        ...(readState ? [readState] : []),
      ];
      // #6358 Part 2 A3: the run still holds the lock, just before it writes.
      if (options.writeFence) await options.writeFence.assertHeld();
      const updated = await this.conversionModel.findOneAndUpdate(
        {
          ...legacyCompatibleFilter,
          ...(writeConditions.length > 0 ? { $and: writeConditions } : {}),
        },
        {
          $set: {
            ...mutableProjection,
            ...Object.fromEntries(
              attributionBackfillFields.map((field) => [
                field,
                immutableBundle[field],
              ]),
            ),
            ...Object.fromEntries(
              financialIdentityBackfillFields.map((field) => [
                field,
                immutableFinancialBundle[field],
              ]),
            ),
          },
        },
        { upsert: false, returnDocument: 'after' },
      );
      // #5185: the row moved on since the caller checked it (another
      // writer won). Nothing was written; the backfill fence answers
      // only when the guard still matches. With the update guard on, a
      // miss can also be the row moving on, so the caller's guard is read
      // again even when nothing was backfilled.
      if (
        !updated &&
        storedGuard &&
        ((backfillFields.length === 0 && !readState) ||
          !(await this.conversionModel.findOne(
            { ...legacyCompatibleFilter, $and: [storedGuard] },
            { _id: 1 },
          )))
      ) {
        return { outcome: 'precondition_failed' };
      }
      // #6358 Part 2 (A1): the row is no longer the one read above.
      // Nothing was written; judge the notice again on the row as it is
      // now. A row still as read means the backfill fence missed, which
      // keeps its answer below.
      if (
        !updated &&
        readState &&
        !(await this.conversionModel.findOne(
          { ...legacyCompatibleFilter, $and: [readState] },
          { _id: 1 },
        ))
      ) {
        return LEGACY_UPDATE_RACED;
      }
      if (!updated && backfillFields.length > 0) {
        return this.quarantineImmutableTimestamp(
          address,
          0,
          conversion,
          'immutable_attribution_conflict',
        );
      }
    } else {
      const firstWriteFilter = {
        ...legacyCompatibleFilter,
        $and: Object.entries(immutableInsertBundle).map(([field, value]) => ({
          [field]: value,
        })),
      };
      // #6358 Part 2 A3: the run still holds the lock, just before it writes.
      // A fenced write always takes the guarded insert below, so the
      // lost-insert overwrite after it is never reached under a fence.
      if (options.writeFence) await options.writeFence.assertHeld();
      try {
        if (guardUpdate) {
          // #6358 Part 2 (A1): insert only. A row that appeared after the
          // read above is never written over; the notice is judged again
          // on that row.
          if (
            !(await this.insertLegacyConversionIfAbsent(
              legacyCompatibleFilter,
              { ...mutableProjection, ...immutableInsertBundle },
            ))
          ) {
            return LEGACY_UPDATE_RACED;
          }
        } else {
          await this.conversionModel.findOneAndUpdate(
            firstWriteFilter,
            {
              $set: mutableProjection,
              ...(Object.keys(immutableInsertBundle).length > 0
                ? { $setOnInsert: immutableInsertBundle }
                : {}),
            },
            { upsert: true, returnDocument: 'after' },
          );
        }
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        const winner = (await this.conversionModel.findOne(
          legacyCompatibleFilter,
        )) as unknown as Record<string, unknown> | null;
        if (
          !winner ||
          immutableAttributionConflict(winner, canonicalConversion) ||
          immutableFinancialIdentityConflict(winner, canonicalConversion)
        ) {
          return this.quarantineImmutableTimestamp(
            address,
            0,
            conversion,
            'immutable_attribution_conflict',
          );
        }
        // #6358 Part 2 (A1): with the update guard on, the loser never
        // writes over the winner: it runs again from the winner's row, so
        // a backwards move is refused there.
        if (guardUpdate) return LEGACY_UPDATE_RACED;
        const retried = await this.conversionModel.findOneAndUpdate(
          firstWriteFilter,
          { $set: mutableProjection },
          { upsert: false, returnDocument: 'after' },
        );
        if (!retried) {
          return this.quarantineImmutableTimestamp(
            address,
            0,
            conversion,
            'immutable_attribution_conflict',
          );
        }
      }
    }
    // #2066 — production is still this pre-v2 path. An identical provider
    // retry finds `existing` and $sets the same status; that must not look
    // like a first write to ingest (quest-score enqueue keys off
    // `legacy_applied`). A real status change (pending → approved) is still
    // `legacy_applied` so the one transition can credit once.
    const fromStatus = existing
      ? status(existing.conversion_status)
      : undefined;
    const toStatus = status(canonicalConversion.conversion_status);
    const legacyOutcome: ConversionLifecycleOutcome =
      existing && fromStatus === toStatus
        ? { outcome: 'duplicate' }
        : { outcome: 'legacy_applied' };
    if (legacyOutcome.outcome === 'legacy_applied') {
      // #3923: emitted before the audit callback below. The row has already
      // moved, so a throwing callback must not also lose the analytics event.
      try {
        this.emitConversionLifecycleEvent(
          conversion,
          {
            fromStatus,
            toStatus,
            insertKey: `legacy:${canonicalConversionIdentity(conversion)}:${toStatus}`,
            // Same rule as the v2 path: the stored purchase time wins, then the
            // incoming one. Pull rows send datetime_conversion as a string.
            occurredAt:
              immutableConversionDate(existing?.datetime_conversion) ??
              immutableConversionDate(conversion.datetime_conversion),
          },
          options,
        );
      } catch (error) {
        // Analytics must never break the money write or skip the audit
        // callback below.
        this.logger.error(
          `Analytics emit failed on the legacy lifecycle path: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        );
      }
    }
    if (
      options.afterApplyInTransaction &&
      legacyOutcome.outcome === 'legacy_applied'
    ) {
      // Only reachable with allowNonTransactionalAudit, and deliberately
      // AFTER the row moved: on a database with no transaction there is no
      // rollback, so the choice is which record can be missing. A status
      // change with no audit mirror is recoverable (the row carries
      // released_at/released_by); an audit row claiming a release that never
      // applied is a false record. A throwing callback therefore propagates —
      // the operator must hear that the mirror is missing rather than read a
      // clean success.
      await options.afterApplyInTransaction(undefined, legacyOutcome);
    }
    return legacyOutcome;
  }

  async ingest(
    conversion: Record<string, unknown>,
    options: ConversionLifecycleOptions = {},
  ): Promise<ConversionLifecycleOutcome> {
    const address = canonicalConversionAddress(conversion);
    if (!(await this.transactions.durableJournalRequired())) {
      if (
        options.afterApplyInTransaction &&
        !options.allowNonTransactionalAudit
      ) {
        throw new ServiceUnavailableException(
          'Transactional conversion auditing is not ready in this environment.',
        );
      }
      return this.ingestLegacy(conversion, address, options);
    }

    await this.transactions.assertReady();
    // MongoDB does not retry a transactional upsert that loses on a unique
    // key. Retry once ourselves only after proving that the duplicate belongs
    // to this exact order claim. A different owner is a business conflict; an
    // unrelated duplicate remains an infrastructure failure.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.connection.startSession();
      let outcome: ConversionLifecycleOutcome | undefined;
      // #6358 Part 2 A3: the duplicate came from the caller's hook (its
      // take-back line key), not from this ingest's own writes.
      let hookDuplicate = false;
      try {
        await session.withTransaction(async () => {
          hookDuplicate = false;
          // #6358 Part 2 A3: first, on every attempt (its first write is the
          // fence check), so its writes commit or abort with the notice.
          if (options.beforeWriteInTransaction) {
            let before: { refuseNotice: boolean };
            try {
              before = await options.beforeWriteInTransaction(session);
            } catch (error) {
              hookDuplicate = isDuplicateKeyError(error);
              throw error;
            }
            if (before.refuseNotice) {
              outcome = refusedBeforeWrite();
              return;
            }
          }
          outcome = await this.ingestInSession(
            conversion,
            address,
            options,
            session,
          );
          if (
            outcome.outcome === 'applied' &&
            options.afterApplyInTransaction
          ) {
            await options.afterApplyInTransaction(session, outcome);
          }
        });
      } catch (error) {
        // #6358 Part 2 A3: a racing writer stored the same line first. The
        // retry, a new transaction, reads it and answers as a repeat. Never
        // read as a merchant-order claim, which would park the notice as a
        // conflict with another order.
        if (hookDuplicate && isDuplicateKeyError(error)) {
          if (attempt === 0) continue;
          throw error;
        }
        if (isDuplicateKeyError(error)) {
          const owner = await this.merchantOrderClaimOwner(conversion, address);
          if (owner === 'different') {
            const parked = await this.quarantineMerchantOrderConflict(
              address,
              0,
              conversion,
            );
            this.reportMerchantOrderConflict(conversion, address);
            // #6358 Part 2 A3: answered after the abort, so the hook's
            // writes were rolled back with it.
            return options.beforeWriteInTransaction
              ? { ...parked, before_write_rolled_back: true }
              : parked;
          }
          if (owner === 'same' && attempt === 0) continue;
        }
        throw error;
      } finally {
        await session.endSession();
      }
      if (!outcome) {
        throw new Error('Conversion lifecycle produced no outcome.');
      }
      // Emit AFTER commit — never inside withTransaction (retries double-fire).
      if (
        outcome.quarantine_reason === MERCHANT_ORDER_IDENTITY_CONFLICT_REASON
      ) {
        this.reportMerchantOrderConflict(conversion, address);
      }
      this.captureLifecycleAnalytics(conversion, outcome, options);
      return outcome;
    }
    throw new Error('Conversion lifecycle merchant-order retry was exhausted.');
  }

  /**
   * PH-2.2: `outcome.outcome === 'applied'` is the only outcome that ever
   * reaches here (duplicate/stale/quarantined/excluded_synthetic all no-op
   * upstream), so a replayed postback naturally produces nothing — this
   * function is never a second place idempotency has to be re-checked.
   * `conversion_recorded` and `conversion_status_changed` are mutually
   * exclusive: a brand-new conversion (`!fromStatus`) is "recorded"; an
   * existing conversion changing status is "status_changed". Never both for
   * the same transition.
   */
  private captureLifecycleAnalytics(
    conversion: Record<string, unknown>,
    outcome: ConversionLifecycleOutcome,
    options: ConversionLifecycleOptions,
  ): void {
    const toStatus = outcome.to_status;
    if (outcome.outcome !== 'applied' || !toStatus) return;
    this.emitConversionLifecycleEvent(
      conversion,
      {
        fromStatus: outcome.from_status,
        toStatus,
        insertKey: outcome.source_event_id,
        occurredAt: outcome.conversion_at,
        eventType: outcome.event_type,
        conversionIdFallback: outcome.source_event_id,
      },
      options,
    );
  }

  /**
   * #3923: the single builder for lifecycle analytics. The journal path above
   * and the pre-task-v2 legacy path both call it, so both emit the same event
   * names and property keys.
   */
  private emitConversionLifecycleEvent(
    conversion: Record<string, unknown>,
    transition: LifecycleAnalyticsTransition,
    options: ConversionLifecycleOptions,
  ): void {
    if (!this.analytics) return;
    const { fromStatus, toStatus } = transition;

    const affSub =
      typeof conversion.aff_sub1 === 'string' ? conversion.aff_sub1 : undefined;
    const userId =
      conversion.user_id != null
        ? String(conversion.user_id)
        : (parseUserIdFromAffSub1(affSub) ?? undefined);
    if (!userId) return;

    const brandId = String(
      conversion.merchant_id ?? conversion.offer_id ?? 'unknown',
    );
    const network = String(conversion.source ?? 'involve');
    const amount =
      typeof conversion.payout === 'number' ? conversion.payout : undefined;
    const mode = ingestMode(options.adapter);
    const occurredAtIso = transition.occurredAt?.toISOString();
    // insertKey is unique per transition (v2: source_event_id, never reused
    // across replays of the same version; legacy: the provider identity and
    // status).
    // HMAC-ing it gives PostHog a deterministic, non-guessable $insert_id for
    // outbox/SDK dedup without exposing the readable identity string itself.
    const insertId = transition.insertKey
      ? hashAnalyticsId('conversion', transition.insertKey)
      : undefined;
    // Pseudonymizes the conversion's own identity (stable across every
    // status transition it goes through) — distinct from `insertId`, which
    // is keyed per-transition so replays of the same version dedupe.
    const rawConversionId =
      conversion.conversion_id != null
        ? String(conversion.conversion_id)
        : transition.conversionIdFallback;
    const conversionIdHash = rawConversionId
      ? hashAnalyticsId('conversion', rawConversionId)
      : undefined;

    if (!fromStatus) {
      this.analytics
        .capture(
          'conversion_recorded',
          { userId, platform: 'api' },
          {
            brand_id: brandId,
            network,
            source: network,
            status: toStatus,
            amount_band: amountBand(amount),
            has_user: true,
            ingest_mode: mode,
            ...(occurredAtIso ? { occurred_at: occurredAtIso } : {}),
            ...(conversionIdHash
              ? { conversion_id_hash: conversionIdHash }
              : {}),
            ...(insertId ? { insertId } : {}),
          },
        )
        .catch((error: unknown) =>
          this.logger.error(
            `Analytics emit failed for conversion_recorded: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          ),
        );
    } else if (fromStatus !== toStatus) {
      this.analytics
        .capture(
          'conversion_status_changed',
          { userId, platform: 'api' },
          {
            from_status: fromStatus,
            to_status: toStatus,
            reason: transition.eventType,
            amount_band: amountBand(amount),
            ingest_mode: mode,
            ...(occurredAtIso ? { occurred_at: occurredAtIso } : {}),
            ...(conversionIdHash
              ? { conversion_id_hash: conversionIdHash }
              : {}),
            ...(insertId ? { insertId } : {}),
          },
        )
        .catch((error: unknown) =>
          this.logger.error(
            `Analytics emit failed for conversion_status_changed: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          ),
        );
    }

    if (REJECTED_STATUSES.has(toStatus)) {
      this.analytics
        .capture(
          'conversion_rejected',
          { userId, platform: 'api' },
          {
            brand_id: brandId,
            network,
            rejection_reason: transition.eventType ?? toStatus,
            amount_band: amountBand(
              typeof conversion.payout === 'number'
                ? conversion.payout
                : undefined,
            ),
          },
        )
        .catch((error: unknown) =>
          this.logger.error(
            `Analytics emit failed for conversion_rejected: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          ),
        );
    }
  }

  private snapshot(
    conversion: Record<string, unknown>,
    address: Address,
    immutableAt?: Date,
  ) {
    const enriched = enrichConversionWithUserId(conversion as never) as Record<
      string,
      unknown
    >;
    return {
      ...address,
      conversion_id: conversion.conversion_id,
      offer_id: number(conversion.offer_id),
      offer_name: String(conversion.offer_name ?? ''),
      merchant_id: number(conversion.merchant_id),
      user_id: enriched.user_id,
      aff_sub1: conversion.aff_sub1,
      adv_sub2:
        typeof conversion.adv_sub2 === 'string'
          ? conversion.adv_sub2.normalize('NFKC').trim()
          : undefined,
      conversion_status: status(conversion.conversion_status),
      datetime_conversion:
        immutableAt ??
        immutableConversionDate(conversion.datetime_conversion) ??
        (() => {
          throw new Error(
            'Conversion immutable datetime_conversion is unavailable.',
          );
        })(),
      currency: String(conversion.currency ?? 'THB').toUpperCase(),
      sale_amount: number(conversion.sale_amount),
      payout: number(conversion.payout),
      base_payout: number(conversion.base_payout),
      bonus_payout: number(conversion.bonus_payout),
      quest_synthetic_reward: conversion.quest_synthetic_reward === true,
      // #4336 review round 2 (MR2-2): the account whose tag or click made a
      // moved or forwarded order, so the quest referral half reads the same
      // friend as the cash bonus. Only on such rows; not in the payload hash.
      ...(conversion.merged_from_user_id != null
        ? { merged_from_user_id: String(conversion.merged_from_user_id) }
        : {}),
      ...immutableAttributionBundle(conversion),
    };
  }

  private explicitVersion(
    conversion: Record<string, unknown>,
    options: ConversionLifecycleOptions,
  ): number | undefined {
    const candidate =
      options.provider_transition_version ??
      conversion.provider_transition_version ??
      conversion.transition_version;
    const parsed = Number(candidate);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  }

  private providerOccurredAt(
    conversion: Record<string, unknown>,
    options: ConversionLifecycleOptions,
    initial: boolean,
  ): Date | undefined {
    return (
      options.occurred_at ??
      asDate(conversion.datetime_updated) ??
      asDate(conversion.updated_at) ??
      asDate(conversion.provider_occurred_at) ??
      (initial ? asDate(conversion.datetime_conversion) : undefined)
    );
  }

  private eventType(
    previous: Record<string, unknown> | null,
    current: Record<string, unknown>,
  ): string {
    const before = status(previous?.conversion_status);
    const after = status(current.conversion_status);
    const beforeEligible = before === 'approved';
    const afterEligible = after === 'approved';
    if (!previous) return afterEligible ? 'approved' : 'pending';
    if (beforeEligible && afterEligible) {
      const financialChanged =
        number(previous.sale_amount) !== number(current.sale_amount) ||
        String(previous.currency ?? 'THB').toUpperCase() !==
          String(current.currency ?? 'THB').toUpperCase();
      return financialChanged ? 'correction' : 'approved';
    }
    if (!beforeEligible && afterEligible) {
      return ['rejected', 'reversed', 'cancelled', 'declined'].includes(before)
        ? 'requalified'
        : 'approved';
    }
    if (beforeEligible && !afterEligible) return 'reversed';
    return 'pending';
  }

  private async ingestInSession(
    conversion: Record<string, unknown>,
    address: Address,
    options: ConversionLifecycleOptions,
    session: ClientSession,
  ): Promise<ConversionLifecycleOutcome> {
    let existing = (await this.conversionModel.findOne(address, null, {
      session,
    })) as unknown as Record<string, unknown> | null;
    if (!existing && address.source === 'involve') {
      const legacyConversionId = Number(
        conversion.conversion_id ?? address.provider_conversion_id,
      );
      if (Number.isFinite(legacyConversionId)) {
        existing = (await this.conversionModel.findOne(
          {
            conversion_id: legacyConversionId,
            provider_conversion_id: { $exists: false },
            $or: [{ source: 'involve' }, { source: { $exists: false } }],
          },
          null,
          { session },
        )) as unknown as Record<string, unknown> | null;
      }
    }
    const highWater = number(existing?.lifecycle_transition_version);
    // #5185: read in this transaction, before any write. A writer that
    // changes the row after this read makes the write below conflict, and
    // the retry reads the guard again.
    const storedGuard = options.onlyIfStoredMatches;
    if (
      storedGuard &&
      !(
        existing &&
        (await this.conversionModel.findOne(
          { _id: existing._id, $and: [storedGuard] },
          { _id: 1 },
          { session },
        ))
      )
    ) {
      return { outcome: 'precondition_failed', high_water_version: highWater };
    }
    const lifecycleInitialized = highWater > 0;
    const storedConversionAt = immutableConversionDate(
      existing?.datetime_conversion,
    );
    const incomingConversionAt = immutableConversionDate(
      conversion.datetime_conversion,
    );
    if (
      existing &&
      (immutableAttributionConflict(existing, conversion) ||
        immutableFinancialIdentityConflict(existing, conversion))
    ) {
      return this.quarantineImmutableTimestamp(
        address,
        highWater,
        conversion,
        'immutable_attribution_conflict',
        session,
      );
    }
    if (!storedConversionAt && !incomingConversionAt) {
      return this.quarantineImmutableTimestamp(
        address,
        highWater,
        conversion,
        'missing_immutable_datetime_conversion',
        session,
      );
    }
    if (
      storedConversionAt &&
      incomingConversionAt &&
      storedConversionAt.getTime() !== incomingConversionAt.getTime() &&
      options.authoritative !== true
    ) {
      return this.quarantineImmutableTimestamp(
        address,
        highWater,
        conversion,
        'immutable_datetime_conversion_conflict',
        session,
      );
    }
    const conversionAt = storedConversionAt ?? incomingConversionAt!;
    // #3107 — before versions and ordering: a newer or authoritative payload
    // still may not move a final row back to open.
    if (existing && this.refusesBackwardsMove(existing, conversion, options)) {
      return this.recordIgnoredRegression(
        address,
        highWater,
        existing,
        conversion,
        options,
        session,
      );
    }
    const canonicalConversion = {
      ...preserveImmutableAttribution(existing, conversion),
      datetime_conversion: conversionAt,
    };
    const hash = this.payloadHash(canonicalConversion);
    let version = this.explicitVersion(conversion, options);
    const occurredAt = this.providerOccurredAt(
      conversion,
      options,
      !existing || !lifecycleInitialized,
    );

    if (version !== undefined && version <= highWater) {
      if (
        version === highWater &&
        lifecycleInitialized &&
        existing?.lifecycle_payload_hash !== hash
      ) {
        return this.quarantineImmutableTimestamp(
          address,
          highWater,
          canonicalConversion,
          'provider_version_payload_conflict',
          session,
        );
      }
      return {
        outcome:
          version === highWater &&
          lifecycleInitialized &&
          existing?.lifecycle_payload_hash === hash
            ? 'duplicate'
            : 'stale',
        high_water_version: highWater,
      };
    }
    if (
      version === undefined &&
      lifecycleInitialized &&
      existing?.lifecycle_payload_hash === hash
    ) {
      return { outcome: 'duplicate', high_water_version: highWater };
    }

    if (version === undefined) {
      if (!existing || !lifecycleInitialized) {
        version = 1;
      } else if (options.authoritative === true) {
        version = highWater + 1;
      } else {
        const previousOccurredAt = asDate(existing.lifecycle_occurred_at);
        if (occurredAt && previousOccurredAt) {
          if (occurredAt.getTime() < previousOccurredAt.getTime()) {
            return { outcome: 'stale', high_water_version: highWater };
          }
          if (occurredAt.getTime() > previousOccurredAt.getTime()) {
            version = highWater + 1;
          }
        }
        if (version === undefined) {
          const ambiguityKey = createHash('sha256')
            .update(
              `${address.source}\0${address.provider_account}\0${address.provider_conversion_id}\0${highWater}\0${hash}`,
            )
            .digest('hex');
          await this.quarantineModel.updateOne(
            { ambiguity_key: ambiguityKey },
            {
              $setOnInsert: {
                ambiguity_key: ambiguityKey,
                ...address,
                reason: 'provider_order_ambiguous',
                observed_high_water_version: highWater,
                payload: this.snapshot(
                  canonicalConversion,
                  address,
                  conversionAt,
                ),
                status: 'pending',
              },
            },
            { upsert: true, session },
          );
          return { outcome: 'quarantined', high_water_version: highWater };
        }
      }
    }

    const effectiveOccurredAt = occurredAt ?? new Date();
    const canonicalIdentity = canonicalConversionIdentity(address);
    const sourceEventId = `conversion:${canonicalIdentity}:transition:v${version}`;
    const current = this.snapshot(canonicalConversion, address, conversionAt);
    // Reserve only after immutable fields, timestamps, versions, duplicates,
    // staleness and provider ordering have all passed. Provider rejection rows
    // do not need a payout fence; an admin pending row does because it is an
    // intentional candidate for later approval.
    //
    // #3093: the fence reads the merchant order from every adv_sub field
    // (Shopee keeps it in adv_sub1). They are added for the fence only, so the
    // journalled snapshot does not start carrying more order data.
    const fenceSubject = {
      ...current,
      ...merchantOrderAdvSubFields(canonicalConversion),
    };
    if (
      this.shouldFenceMerchantOrder(fenceSubject, options) &&
      !(await this.claimMerchantOrder(fenceSubject, address, session))
    ) {
      return this.quarantineMerchantOrderConflict(
        address,
        highWater,
        conversion,
        session,
      );
    }
    const eventType = this.eventType(
      lifecycleInitialized ? existing : null,
      current,
    );
    const orderingKey = `${effectiveOccurredAt.toISOString()}:${hash}`;
    const projection = {
      ...canonicalConversion,
      ...address,
      conversion_status: current.conversion_status,
      lifecycle_transition_version: version,
      lifecycle_transition_id: sourceEventId,
      lifecycle_occurred_at: effectiveOccurredAt,
      lifecycle_ordering_key: orderingKey,
      lifecycle_payload_hash: hash,
    };
    const expectedFilter = existing
      ? {
          ...(lifecycleInitialized
            ? {
                _id: existing._id,
                lifecycle_transition_version: highWater,
              }
            : {
                _id: existing._id,
                $or: [
                  { lifecycle_transition_version: 0 },
                  { lifecycle_transition_version: { $exists: false } },
                ],
              }),
          // #5185: the caller's guard is part of the compare-and-set too.
          ...(storedGuard ? { $and: [storedGuard] } : {}),
        }
      : address;
    const projected = await this.conversionModel.findOneAndUpdate(
      expectedFilter,
      { $set: enrichConversionWithUserId(projection as never) },
      { upsert: !existing, returnDocument: 'after', session },
    );
    if (!projected) {
      // Another writer advanced the high-water mark after our snapshot. Do not
      // emit an event for a projection this transaction did not win.
      throw new Error(
        'Conversion projection CAS lost; retry lifecycle ingestion.',
      );
    }

    if (conversion.quest_synthetic_reward === true) {
      return {
        outcome: 'excluded_synthetic',
        transition_version: version,
        high_water_version: version,
      };
    }

    await this.revisionFence.freezeMatchingInSession(conversionAt, session);

    const transition = {
      transition_id: sourceEventId,
      ...address,
      transition_version: version,
      ...(existing?._id ? { conversion_id: existing._id } : {}),
      ...(lifecycleInitialized && existing
        ? { from_status: status(existing.conversion_status) }
        : {}),
      to_status: status(current.conversion_status),
      event_type: eventType,
      occurred_at: effectiveOccurredAt,
      ordering_key: orderingKey,
      payload_hash: hash,
      ...(lifecycleInitialized && existing
        ? { previous: this.snapshot(existing, address, conversionAt) }
        : {}),
      current,
      quarantined: false,
    };
    await this.transitionModel.create(
      [transition as unknown as QuestConversionTransition],
      { session },
    );
    await this.outboxModel.create(
      [
        {
          source_type: 'affiliate_conversion',
          source_event_id: sourceEventId,
          aggregate_id: canonicalIdentity,
          event_type: eventType,
          transition_version: version,
          occurred_at: effectiveOccurredAt,
          payload: transition,
          status: 'pending',
          attempts: 0,
          available_at: effectiveOccurredAt,
        },
      ],
      { session },
    );
    return {
      outcome: 'applied',
      event_type: eventType,
      from_status:
        lifecycleInitialized && existing
          ? status(existing.conversion_status)
          : undefined,
      to_status: status(current.conversion_status),
      transition_version: version,
      source_event_id: sourceEventId,
      high_water_version: version,
      conversion_at: conversionAt,
    };
  }

  /**
   * Reserve one merchant order for one canonical conversion identity.
   *
   * The collection's built-in `_id` index is the concurrency primitive, so it
   * is present even though application schemas use `autoIndex: false`. A
   * different provider identity losing this claim is quarantined before any
   * balance-bearing conversion projection is written.
   */
  private async claimMerchantOrder(
    conversion: Record<string, unknown>,
    address: Address,
    session?: ClientSession,
  ): Promise<boolean> {
    const claim = merchantOrderClaim(conversion, address);
    if (!claim) return true;

    // Protect rows created before the claim collection existed. The exact
    // normalized order is what new admin writes persist; the atomic claim
    // below closes the race between two new ingresses. Line claims skip the
    // scan, because siblings share one order id and must not block each other
    // (#3093). Line-item programmes still look for a manual admin row of the
    // same order.
    const existingOwnerFilter = merchantOrderExistingOwnerFilter(claim);
    const existingOrder = existingOwnerFilter
      ? ((await this.conversionModel.findOne(
          existingOwnerFilter,
          null,
          session ? { session } : undefined,
        )) as unknown as Record<string, unknown> | null)
      : null;
    if (existingOrder) {
      try {
        if (
          canonicalConversionIdentity(existingOrder) !== claim.canonicalIdentity
        ) {
          return false;
        }
      } catch {
        // An existing payable row whose identity cannot be established is a
        // conflict, never permission to create another one.
        return false;
      }
    }

    const claims = this.connection.collection(
      MERCHANT_ORDER_CLAIMS_COLLECTION,
    ) as unknown as MerchantOrderClaimCollection;
    try {
      await claims.updateOne(
        { _id: claim.claimId },
        {
          $setOnInsert: {
            _id: claim.claimId,
            canonical_identity: claim.canonicalIdentity,
            merchant_id: claim.merchantId,
            source: address.source,
            provider_account: address.provider_account,
            provider_conversion_id: address.provider_conversion_id,
            created_at: new Date(),
          },
        },
        {
          upsert: true,
          ...(session ? { session } : {}),
        },
      );
    } catch (error) {
      // A concurrent non-transactional upsert can lose on _id after both
      // writers observed absence. The winner is readable below. Inside
      // withTransaction the error MUST escape: MongoDB may have aborted the
      // transaction, and the driver's retry loop only works when it sees it.
      if (!session && isDuplicateKeyError(error)) {
        // Continue to the owner read.
      } else {
        throw error;
      }
    }

    const owner = await claims.findOne(
      { _id: claim.claimId },
      session ? { session } : undefined,
    );
    if (!owner) {
      // Acknowledged claim write followed by no readable owner is uncertain
      // storage state, not permission to continue a money write.
      throw new Error('Merchant order claim owner could not be verified.');
    }
    return owner.canonical_identity === claim.canonicalIdentity;
  }

  private shouldFenceMerchantOrder(
    conversion: Record<string, unknown>,
    options: ConversionLifecycleOptions,
  ): boolean {
    const conversionStatus = status(conversion.conversion_status);
    return (
      conversionStatus === 'approved' ||
      (options.adapter === 'admin' && conversionStatus === 'pending')
    );
  }

  /**
   * #3107 — statuses only move forward: a partner notice or re-read never moves
   * a final (approved / paid / rejected) row back to an open status, the same
   * rule the Involve re-read applies before it calls ingest (#3098). Operator
   * writes (admin, break-glass) are not partner notices and keep their own
   * guards.
   */
  private refusesBackwardsMove(
    existing: Record<string, unknown>,
    conversion: Record<string, unknown>,
    options: ConversionLifecycleOptions,
  ): boolean {
    if (options.adapter === 'admin' || options.adapter === 'break_glass') {
      return false;
    }
    return movesFinalConversionStatusBackwards(
      existing.conversion_status,
      status(conversion.conversion_status),
    );
  }

  /**
   * Legacy path only. A partner notice there carries no provider update time
   * or version, so a stale "approved" redelivered after a newer "rejected"
   * cannot be told apart from a genuine re-approval, and it used to win by
   * arriving last, putting the order back into the withdrawable balance. Only
   * an authoritative source (the partner re-read, an operator write) may move
   * a rejected row to approved; anything else is ignored like a backwards
   * move. Approved -> rejected is never refused: it never pays out. The
   * durable path orders notices by `occurred_at` instead.
   */
  private refusesUnconfirmedReapproval(
    existing: Record<string, unknown>,
    conversion: Record<string, unknown>,
    options: ConversionLifecycleOptions,
  ): boolean {
    return (
      options.authoritative !== true &&
      REJECTED_STATUSES.has(status(existing.conversion_status)) &&
      status(conversion.conversion_status) === 'approved'
    );
  }

  /**
   * Record an ignored notice without touching the conversion. Insert-only on a
   * key of the conversion, the high-water version and the two statuses, so a
   * partner repeating the same notice adds nothing. The record carries ids and
   * statuses only: no member, amount or order number.
   */
  private async recordIgnoredRegression(
    address: Address,
    highWater: number,
    existing: Record<string, unknown>,
    incoming: Record<string, unknown>,
    options: ConversionLifecycleOptions,
    session?: ClientSession,
  ): Promise<ConversionLifecycleOutcome> {
    const fromStatus = String(existing.conversion_status ?? '')
      .trim()
      .toLowerCase();
    const toStatus = status(incoming.conversion_status);
    const adapter = options.adapter ?? 'unspecified';
    const ambiguityKey = createHash('sha256')
      .update(
        `${address.source}\0${address.provider_account}\0${address.provider_conversion_id}\0${highWater}\0${fromStatus}\0${toStatus}\0${STATUS_REGRESSION_IGNORED_REASON}`,
      )
      .digest('hex');
    const now = new Date();
    await this.quarantineModel.updateOne(
      { ambiguity_key: ambiguityKey },
      {
        $setOnInsert: {
          ambiguity_key: ambiguityKey,
          ...address,
          reason: STATUS_REGRESSION_IGNORED_REASON,
          observed_high_water_version: highWater,
          payload: {
            from_status: fromStatus,
            to_status: toStatus,
            adapter,
            conversion_id: incoming.conversion_id ?? existing.conversion_id,
          },
          status: 'dismissed',
          resolved_at: now,
        },
      },
      { upsert: true, ...(session ? { session } : {}) },
    );
    this.logger.warn(
      [
        STATUS_REGRESSION_IGNORED_REASON,
        `source=${address.source}`,
        `provider_conversion_id=${address.provider_conversion_id}`,
        `from=${fromStatus}`,
        `to=${toStatus}`,
        `adapter=${adapter}`,
      ].join(' '),
    );
    return {
      outcome: 'ignored_regression',
      from_status: fromStatus,
      to_status: toStatus,
      high_water_version: highWater,
      ignore_reason: STATUS_REGRESSION_IGNORED_REASON,
    };
  }

  /** Resolve only a duplicate from the dedicated order-claim namespace. */
  private async merchantOrderClaimOwner(
    conversion: Record<string, unknown>,
    address: Address,
  ): Promise<'same' | 'different' | null> {
    const claim = merchantOrderClaim(conversion, address);
    if (!claim) return null;
    const claims = this.connection.collection(
      MERCHANT_ORDER_CLAIMS_COLLECTION,
    ) as unknown as MerchantOrderClaimCollection;
    const owner = await claims.findOne({ _id: claim.claimId });
    if (!owner) return null;
    return owner.canonical_identity === claim.canonicalIdentity
      ? 'same'
      : 'different';
  }

  /** Park a merchant-order conflict and mark the outcome for reporting. */
  private async quarantineMerchantOrderConflict(
    address: Address,
    highWater: number,
    conversion: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<ConversionLifecycleOutcome> {
    const outcome = await this.quarantineImmutableTimestamp(
      address,
      highWater,
      conversion,
      MERCHANT_ORDER_IDENTITY_CONFLICT_REASON,
      session,
    );
    return {
      ...outcome,
      quarantine_reason: MERCHANT_ORDER_IDENTITY_CONFLICT_REASON,
    };
  }

  /**
   * #3093 — the fence used to park an approval with no log and no alert, so
   * 715 Shopee TH cashbacks sat on Pending unnoticed. Call only once the
   * quarantine row has committed.
   *
   * Every conflict is logged with the ids an operator searches by. The email
   * is one per shop per Bangkok day (the ledger dedupes the rest), so a
   * misread order field cannot flood the mailbox. Neither carries the order
   * number, the product name or the member. Fire-and-forget: a mail outage
   * must not fail ingestion.
   */
  private reportMerchantOrderConflict(
    conversion: Record<string, unknown>,
    address: Address,
  ): void {
    const identity = resolveMerchantOrderIdentity(conversion);
    const rawMerchantId = Number(conversion.merchant_id);
    const merchantId =
      identity?.merchantId ??
      (Number.isSafeInteger(rawMerchantId) && rawMerchantId > 0
        ? rawMerchantId
        : undefined);
    this.logger.warn(
      [
        MERCHANT_ORDER_IDENTITY_CONFLICT_REASON,
        `source=${address.source}`,
        `provider_conversion_id=${address.provider_conversion_id}`,
        `merchant_id=${merchantId ?? 'unknown'}`,
        `strategy=${identity?.strategy ?? 'none'}`,
      ].join(' '),
    );
    if (!this.opsAlerts) return;
    const now = new Date();
    const shop =
      typeof conversion.offer_name === 'string'
        ? conversion.offer_name.trim()
        : '';
    void this.opsAlerts
      .dispatch({
        event: 'ops.conversion.merchant_order_identity_conflict',
        occurrenceId: `merchant-order-conflict:${bangkokDayKey(now)}:${merchantId ?? 'unknown'}`,
        vars: {
          ...(shop ? { shop } : {}),
          reference: address.provider_conversion_id,
          ...(identity
            ? { method: MERCHANT_ORDER_MATCH_LABEL[identity.strategy] }
            : {}),
          occurredAt: now.toISOString(),
        },
      })
      .catch((error: unknown) =>
        this.logger.error(
          `Ops alert failed for ${MERCHANT_ORDER_IDENTITY_CONFLICT_REASON}: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  private async quarantineImmutableTimestamp(
    address: Address,
    highWater: number,
    conversion: Record<string, unknown>,
    reason: string,
    session?: ClientSession,
  ): Promise<ConversionLifecycleOutcome> {
    const ambiguityKey = createHash('sha256')
      .update(
        `${address.source}\0${address.provider_account}\0${address.provider_conversion_id}\0${highWater}\0${reason}\0${this.payloadHash(conversion)}`,
      )
      .digest('hex');
    await this.quarantineModel.updateOne(
      { ambiguity_key: ambiguityKey },
      {
        $setOnInsert: {
          ambiguity_key: ambiguityKey,
          ...address,
          reason,
          observed_high_water_version: highWater,
          payload: { ...conversion, ...address },
          status: 'pending',
        },
      },
      { upsert: true, ...(session ? { session } : {}) },
    );
    return { outcome: 'quarantined', high_water_version: highWater };
  }
}
