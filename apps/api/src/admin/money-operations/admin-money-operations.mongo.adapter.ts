import { Injectable, Optional, type Provider } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  InjectConnection,
  InjectModel,
} from '@nestjs/mongoose';
import {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';
import type { Pool } from 'pg';

import {
  requirePlainString,
  requireStrictFiniteNumber,
  requireValidDate,
  sanitizeMongoRecord,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { ORDER_NUMBER_KEY_FIELDS } from 'src/admin/rewards/compensation-order';
import { buildCohortAggregationPipeline } from 'src/involve/involve-pending-audit.util';
import {
  collectionQuarantineEvidenceLookups,
  type QuarantineEvidenceCollection,
  type QuarantineEvidenceLookups,
} from 'src/involve/quarantine-evidence';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  observeMyCashbackAccount,
  type MyCashbackObservation,
  type MyCashbackObservationModels,
} from 'src/user/mycashback-adjudication-observations';
import { writeAdjudicatedLink } from 'src/user/mycashback-link-subject';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import {
  AdminMoneyOperationsPort,
  type MoneyOperationClaimRow,
  type MoneyOperationConversionRow,
  type MoneyOperationOutcome,
  type MoneyOperationPage,
  type MoneyOperationPreviewRow,
  type MoneyOperationRunRow,
  type NewMoneyOperationPreview,
  type NewMoneyOperationRun,
} from './admin-money-operations.port';
import { PostgresAdminMoneyOperationsAdapter } from './admin-money-operations.postgres.adapter';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
} from './schemas/admin-money-operation.schema';

const QUARANTINED = 'quarantined';

/** Main's `listHeldConversions` projection. */
const HELD_FIELDS = {
  conversion_id: 1,
  offer_id: 1,
  offer_name: 1,
  user_id: 1,
  aff_sub1: 1,
  payout: 1,
  // #3484 S2b (S2a r2 L12): the status word and the sale amount were missing,
  // so every row read `not_quarantined` and "No longer held".
  conversion_status: 1,
  sale_amount: 1,
  currency: 1,
  market: 1,
  flag_reason: 1,
  ingest_fx_pending: 1,
  createdAt: 1,
  datetime_conversion: 1,
  hold_release: 1,
  // #5218: the Keep record, which `kept` reads first.
  hold_keep: 1,
  raw: 1,
  // #5185: the first link is judged by the order's network and merchant.
  merchant_id: 1,
  source: 1,
};

/** Main's `readClaimIndex` projection. */
const CLAIM_FIELDS =
  '_id user_id order_id orderId status offer_snapshot createdAt';

/** Main's `listUnclaimedConversions` projection. */
const UNCLAIMED_FIELDS = [
  ...new Set([
    'conversion_id',
    'source',
    'offer_id',
    'offer_name',
    'market',
    'payout',
    'sale_amount',
    'currency',
    'datetime_conversion',
    'ingest_fx_pending',
    'createdAt',
    'raw.original_conversion_status',
    ...ORDER_NUMBER_KEY_FIELDS,
  ]),
].join(' ');

/**
 * Main's own duplicate test (`isDuplicateKeyError` in
 * `admin-money-operations.service.ts`): exactly code 11000.
 */
function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * #6405 Part 3: `AdminMoneyOperationsPort` on MongoDB, the only file that
 * holds the run journal and preview models. Each method sends the call
 * `AdminMoneyOperationsService` sent on main, with the same filter, update
 * and read mode. Part 4b adds the conversion and missing-order claim reads.
 */
@Injectable()
export class MongoAdminMoneyOperationsAdapter extends AdminMoneyOperationsPort {
  constructor(
    @InjectModel(AdminMoneyOperation.name)
    private readonly operationModel: Model<AdminMoneyOperation>,
    @InjectModel(AdminMoneyOperationPreview.name)
    private readonly previewModel: Model<AdminMoneyOperationPreview>,
    /** #6405 Part 4b: the conversion and claim reads. */
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(MissionOrder.name)
    private readonly claimModel: Model<MissionOrder>,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    @Optional()
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel?: Model<UserMyCashback>,
    @Optional()
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel?: Model<Deeplink>,
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
    @Optional()
    @InjectModel(Withdraw.name)
    private readonly withdrawModel?: Model<Withdraw>,
    @Optional()
    @InjectConnection()
    private readonly connection?: Connection,
  ) {
    super();
  }

  /** Main: `ensureIndexReady`. */
  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.operationModel.createIndexes(),
      this.previewModel.createIndexes(),
    ]);
  }

  /** Main: `savePreview`. */
  async insertPreview(row: NewMoneyOperationPreview): Promise<void> {
    await this.previewModel.create({
      token: row.token,
      kind: row.kind,
      actor_id: row.actor_id,
      params_key: row.params_key,
      state_hash: row.state_hash,
      summary: row.summary,
      expires_at: row.expires_at,
    });
  }

  /** Main: `requirePreview`. */
  async findPreview(token: string): Promise<MoneyOperationPreviewRow | null> {
    const safeToken = requirePlainString(token, 'token');
    return (await this.previewModel
      .findOne({ token: safeToken } as never)
      .lean()
      .exec()) as unknown as MoneyOperationPreviewRow | null;
  }

  /** Main: `runApply` (the replay lookup and the raced re-read) and `replay`. */
  async findRun(idempotencyKey: string): Promise<MoneyOperationRunRow | null> {
    const safeKey = requirePlainString(idempotencyKey, 'idempotency key');
    return (await this.operationModel
      .findOne({ idempotency_key: safeKey } as never)
      .lean()
      .exec()) as unknown as MoneyOperationRunRow | null;
  }

  /** Main: `abandonStaleLock`. */
  async findRunningRun(lockKey: string): Promise<MoneyOperationRunRow | null> {
    const safeLockKey = requirePlainString(lockKey, 'lock key');
    return (await this.operationModel
      .findOne({ lock_key: safeLockKey, status: 'running' } as never)
      .lean()
      .exec()) as unknown as MoneyOperationRunRow | null;
  }

  /** Main: `runApply`, the create and its duplicate catch. */
  async startRun(row: NewMoneyOperationRun): Promise<'started' | 'duplicate'> {
    try {
      await this.operationModel.create({
        idempotency_key: row.idempotency_key,
        operation: row.operation,
        lock_key: row.lock_key,
        status: 'running',
        actor_id: row.actor_id,
        actor_label: row.actor_label,
        reason: row.reason,
        params_key: row.params_key,
        preview_token: row.preview_token,
        started_at: row.started_at,
      });
      return 'started';
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      return 'duplicate';
    }
  }

  /** Main: `rereadInvolveIds`. */
  async pushRunProgress(
    idempotencyKey: string,
    entry: Record<string, unknown>,
  ): Promise<void> {
    const safeKey = requirePlainString(idempotencyKey, 'idempotency key');
    const safeEntry = sanitizeMongoRecord(entry, 'progress entry');
    await this.operationModel
      .updateOne({ idempotency_key: safeKey } as never, {
        $push: { progress: safeEntry },
      })
      .exec();
  }

  /** Main: `finishRun`, the first update. */
  async finishRun(
    idempotencyKey: string,
    outcome: MoneyOperationOutcome,
  ): Promise<'finished' | 'not_running'> {
    const safeKey = requirePlainString(idempotencyKey, 'idempotency key');
    const safeOutcome = sanitizeMongoRecord(
      outcome as unknown as Record<string, unknown>,
      'outcome',
    );
    const finished = await this.operationModel
      .updateOne({ idempotency_key: safeKey, status: 'running' } as never, {
        $set: safeOutcome,
      })
      .exec();
    return finished.matchedCount !== 0 ? 'finished' : 'not_running';
  }

  /** Main: `finishRun`, the second update. */
  async recordLateOutcome(
    idempotencyKey: string,
    outcome: MoneyOperationOutcome,
  ): Promise<void> {
    const safeKey = requirePlainString(idempotencyKey, 'idempotency key');
    const safeOutcome = sanitizeMongoRecord(
      outcome as unknown as Record<string, unknown>,
      'outcome',
    );
    await this.operationModel
      .updateOne({ idempotency_key: safeKey, status: 'abandoned' } as never, {
        $set: { late_outcome: safeOutcome },
      })
      .exec();
  }

  /** Main: `abandonStaleRuns`. */
  async abandonStaleRun(
    idempotencyKey: string,
    startedBefore: Date,
    now: Date,
  ): Promise<void> {
    const safeKey = requirePlainString(idempotencyKey, 'idempotency key');
    const safeStartedBefore = requireValidDate(startedBefore, 'startedBefore');
    const safeNow = requireValidDate(now, 'now');
    await this.operationModel
      .updateMany(
        {
          idempotency_key: safeKey,
          status: 'running',
          started_at: { $lt: safeStartedBefore },
        } as never,
        {
          $set: {
            status: 'abandoned',
            finished_at: safeNow,
            error: 'lock expired',
          },
        },
      )
      .exec();
  }

  // ---------------------------------------------------------------------------
  // #6405 Part 4b: the conversion and missing-order claim reads
  // ---------------------------------------------------------------------------

  /** Main: `listHeldConversions`. */
  async findHeldConversions(
    reasons: readonly string[],
    limit: number,
  ): Promise<MoneyOperationConversionRow[]> {
    const safeReasons = reasons.map((r) => requirePlainString(r, 'reason'));
    return (await this.conversionModel
      .find({
        conversion_status: QUARANTINED,
        flag_reason: { $in: safeReasons },
      } as never)
      .select(HELD_FIELDS)
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean()
      .exec()) as unknown as MoneyOperationConversionRow[];
  }

  /** Main: `listUnclaimedConversions`, the page and its count. */
  async findHeldConversionPage(
    flagReason: string,
    page: MoneyOperationPage,
  ): Promise<{ rows: MoneyOperationConversionRow[]; total: number }> {
    const safeFlagReason = requirePlainString(flagReason, 'flag reason');
    const filter = {
      conversion_status: QUARANTINED,
      flag_reason: safeFlagReason,
    };
    const [found, total] = await Promise.all([
      this.conversionModel
        .find(filter as never)
        .select(UNCLAIMED_FIELDS)
        .sort({ createdAt: 1, _id: 1 })
        .skip(page.skip)
        .limit(page.limit)
        .lean()
        .exec(),
      this.conversionModel.countDocuments(filter as never).exec(),
    ]);
    return {
      rows: found as unknown as MoneyOperationConversionRow[],
      total,
    };
  }

  /** Main: `readClaimIndex`. */
  async findOpenClaims(
    limit: number,
    maxTimeMs: number,
  ): Promise<MoneyOperationClaimRow[]> {
    return (await this.claimModel
      .find({ status: { $ne: 'rejected' } } as never)
      .select(CLAIM_FIELDS)
      .limit(limit)
      .maxTimeMS(maxTimeMs)
      .lean()
      .exec()) as unknown as MoneyOperationClaimRow[];
  }

  /** Main: `claimFence`. */
  async findInvolveConversionOrderKeys(
    conversionId: string,
  ): Promise<MoneyOperationConversionRow | null> {
    const safeConversionId = requirePlainString(conversionId, 'conversion id');
    return (await this.conversionModel
      .findOne({
        conversion_id: safeConversionId,
        source: { $in: ['involve', null] },
      } as never)
      .select(ORDER_NUMBER_KEY_FIELDS.join(' '))
      .lean()
      .exec()) as unknown as MoneyOperationConversionRow | null;
  }

  /** Main: `involveStatusOf`. */
  async findInvolveConversionStatus(
    conversionId: number,
  ): Promise<{ conversion_status?: unknown } | null> {
    const safeConversionId = requireStrictFiniteNumber(
      conversionId,
      'conversion id',
    );
    return (await this.conversionModel
      .findOne(
        {
          conversion_id: safeConversionId,
          // Involve rows only; legacy Involve rows have no `source`.
          source: { $in: ['involve', null] },
        } as never,
        { conversion_status: 1, _id: 0 },
      )
      .lean()
      .exec()) as { conversion_status?: unknown } | null;
  }

  /** Main: `cohortStatsForSource`. */
  async countConversionsMadeBetween(filter: {
    source: string;
    from: Date;
    to: Date;
    offerId?: number;
  }): Promise<number> {
    const safeSource = requirePlainString(filter.source, 'source');
    const safeFrom = requireValidDate(filter.from, 'from');
    const safeTo = requireValidDate(filter.to, 'to');
    const match: Record<string, unknown> = {
      source: safeSource,
      datetime_conversion: { $gte: safeFrom, $lte: safeTo },
    };
    if (filter.offerId !== undefined) {
      match.offer_id = requireStrictFiniteNumber(filter.offerId, 'offer id');
    }
    return this.conversionModel.countDocuments(match).exec();
  }

  /** Main: `loadConversion`. */
  async findConversion(
    conversionId: string,
  ): Promise<MoneyOperationConversionRow | null> {
    const safeConversionId = requirePlainString(conversionId, 'conversion id');
    return (await this.conversionModel
      .findOne({ conversion_id: safeConversionId } as never)
      .lean()
      .exec()) as unknown as MoneyOperationConversionRow | null;
  }

  /** Main: `cohortStats`. */
  async aggregateCohortStats(
    cohort: string,
  ): Promise<Record<string, unknown>[]> {
    return (await this.conversionModel
      .aggregate(
        buildCohortAggregationPipeline({ source: 'involve', cohort }) as never,
      )
      .exec()) as Record<string, unknown>[];
  }

  /** Main: `listStrandedMyCashbackAccounts`. */
  async listStrandedMyCashbackAccounts(): Promise<Record<string, unknown>[]> {
    if (!this.myCashbackModel || !this.userModel) {
      throw new Error(
        'MongoAdminMoneyOperationsAdapter requires userModel and myCashbackModel',
      );
    }
    return (await this.myCashbackModel
      .aggregate([
        {
          $lookup: {
            from: this.userModel.collection.collectionName,
            localField: '_id',
            foreignField: 'mycashback_linked_ids',
            pipeline: [{ $project: { _id: 1 } }],
            as: 'owners',
          },
        },
        { $match: { owners: { $size: 0 }, 'balance.0': { $exists: true } } },
        {
          $project: {
            _id: 1,
            buyerId: 1,
            phoneNumber: 1,
            email: 1,
            balance: 1,
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec()) as Record<string, unknown>[];
  }

  /** Main: `heldMemberNames`. */
  async findMemberUsernamesByIds(
    ids: readonly unknown[],
  ): Promise<Array<{ _id: unknown; username?: unknown }>> {
    if (!this.userModel) {
      throw new Error('MongoAdminMoneyOperationsAdapter requires userModel');
    }
    return (await this.userModel
      .find({ _id: { $in: [...ids] } } as never)
      .select('username')
      .lean()
      .exec()) as unknown as Array<{ _id: unknown; username?: unknown }>;
  }

  /** Main: `observeContest`. */
  async findContestUsersByIds(
    ids: readonly string[],
  ): Promise<Record<string, unknown>[]> {
    if (!this.userModel) {
      throw new Error('MongoAdminMoneyOperationsAdapter requires userModel');
    }
    return (await this.userModel
      .find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } })
      .select({
        _id: 1,
        mobile: 1,
        email: 1,
        verified_phone_e164: 1,
        createdAt: 1,
        disabled: 1,
        mycashback_linked_ids: 1,
        anonymized_at: 1,
        deletion_requested_at: 1,
      })
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
  }

  quarantineEvidenceLookups(clicks: boolean): QuarantineEvidenceLookups {
    if (!this.deeplinkModel || !this.offerModel) {
      throw new Error(
        'MongoAdminMoneyOperationsAdapter requires deeplinkModel and offerModel',
      );
    }
    return collectionQuarantineEvidenceLookups(
      {
        deeplinks: this.deeplinkModel
          .collection as unknown as QuarantineEvidenceCollection,
        offers: this.offerModel
          .collection as unknown as QuarantineEvidenceCollection,
      },
      { clicks },
    );
  }

  async observeMyCashbackAccount(
    accountId: string,
  ): Promise<MyCashbackObservation> {
    if (!this.userModel || !this.myCashbackModel || !this.withdrawModel) {
      throw new Error(
        'MongoAdminMoneyOperationsAdapter requires userModel, myCashbackModel and withdrawModel',
      );
    }
    return observeMyCashbackAccount(
      {
        users: this.userModel,
        accounts: this.myCashbackModel,
        withdraws: this.withdrawModel,
      } as unknown as MyCashbackObservationModels,
      accountId,
    );
  }

  async runInTransaction<T>(
    work: (txSession: unknown) => Promise<T>,
  ): Promise<T> {
    if (!this.connection) {
      throw new Error('MongoAdminMoneyOperationsAdapter requires connection');
    }
    const session = await this.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  async adjudicateMyCashbackLink(input: {
    userId: string;
    accountId: string;
    linkedBy: string;
    afterLink?: (txSession: unknown) => Promise<void>;
  }): Promise<'linked' | 'user_gained_link' | 'account_already_owned'> {
    if (!this.userModel) {
      throw new Error('MongoAdminMoneyOperationsAdapter requires userModel');
    }
    const userModel = this.userModel;
    try {
      return await this.runInTransaction(async (session) => {
        const written = await writeAdjudicatedLink(userModel, {
          userId: new Types.ObjectId(input.userId),
          accountId: new Types.ObjectId(input.accountId),
          linkedBy: input.linkedBy,
          session: session as ClientSession,
        });
        if (written !== 'linked') return written;
        await input.afterLink?.(session);
        return 'linked' as const;
      });
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) return 'account_already_owned' as const;
      throw error;
    }
  }
}

export const ADMIN_MONEY_OPERATIONS_PORT_PROVIDER: Provider = {
  provide: AdminMoneyOperationsPort,
  useFactory: (
    pool: Pool | null | undefined,
    operationModel: Model<AdminMoneyOperation> | undefined,
    previewModel: Model<AdminMoneyOperationPreview> | undefined,
    conversionModel: Model<Conversion> | undefined,
    claimModel: Model<MissionOrder> | undefined,
    userModel: Model<User> | undefined,
    myCashbackModel: Model<UserMyCashback> | undefined,
    deeplinkModel: Model<Deeplink> | undefined,
    offerModel: Model<Offer> | undefined,
    withdrawModel: Model<Withdraw> | undefined,
    connection: Connection | undefined,
  ): AdminMoneyOperationsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminMoneyOperationsAdapter(pool);
    }
    if (!operationModel || !previewModel || !conversionModel || !claimModel) {
      throw new Error(
        'AdminMoneyOperation, AdminMoneyOperationPreview, Conversion, and MissionOrder Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoAdminMoneyOperationsAdapter(
      operationModel,
      previewModel,
      conversionModel,
      claimModel,
      userModel,
      myCashbackModel,
      deeplinkModel,
      offerModel,
      withdrawModel,
      connection,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(AdminMoneyOperation.name), optional: true },
    { token: getModelToken(AdminMoneyOperationPreview.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getConnectionToken(), optional: true },
  ],
};
