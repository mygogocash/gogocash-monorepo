import { Injectable, type Provider } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  InjectConnection,
  InjectModel,
} from '@nestjs/mongoose';
import type { Connection, Model, Types } from 'mongoose';
import type { Pool } from 'pg';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  lockConfirmedCashbackAndLog,
  type CashbackLockStage,
} from 'src/withdraw/cashback-lock';
import {
  Conversion,
  type ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  QuestReconciliationPort,
  type AccountTransitionRow,
  type CashbackLockLogger,
  type ConversionTransitionRow,
  type ReconciliationCursor,
  type ReconciliationHighWaterField,
  type TransitionIdRange,
  type VerifiedQuarantineRow,
} from './quest-reconciliation.port';
import { PostgresQuestReconciliationAdapter } from './quest-reconciliation.postgres.adapter';
import {
  QuestAccountTransition,
  type QuestAccountTransitionDocument,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionQuarantine,
  type QuestConversionQuarantineDocument,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  type QuestConversionTransitionDocument,
} from './schemas/quest-conversion-transition.schema';

/**
 * One document holds the scheduled scan's lease and where it got to. Transition
 * rows are append-only and every field is immutable, so a row scanned once
 * never needs scanning again: the tick resumes after the stored `_id`.
 */
const RECONCILIATION_CURSOR_COLLECTION = 'quest_reconciliation_cursors';
const OUTBOX_RECONCILIATION_CURSOR_ID =
  'quest-task-v2:outbox-reconciliation:v1';

/** A hydrated row as a plain object, an empty object inside a Mixed path kept. */
function plainQuarantineRow(doc: unknown): VerifiedQuarantineRow {
  const value = doc as { toObject?: (options: object) => unknown };
  return (
    typeof value.toObject === 'function'
      ? value.toObject({ minimize: false })
      : doc
  ) as VerifiedQuarantineRow;
}

/** A hydrated row as `toObject()` gives it, which the service read before. */
function plainRow<T>(doc: unknown): T {
  const value = doc as { toObject?: () => unknown };
  return (typeof value.toObject === 'function' ? value.toObject() : doc) as T;
}

/**
 * `QuestReconciliationPort` on MongoDB (#6403 Part 3c-2). Each method is one
 * of the calls `QuestReconciliationService` made on its models and on the
 * cursor collection, with the same filter, update and options.
 */
@Injectable()
export class MongoQuestReconciliationAdapter extends QuestReconciliationPort {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(QuestAccountTransition.name)
    private readonly accountTransitionModel: Model<QuestAccountTransitionDocument>,
    @InjectModel(QuestConversionTransition.name)
    private readonly conversionTransitionModel: Model<QuestConversionTransitionDocument>,
    @InjectModel(QuestConversionQuarantine.name)
    private readonly quarantineModel: Model<QuestConversionQuarantineDocument>,
    // #3106: the cashback lock after a verified resolution reads and writes the
    // order, and reads the live global Max cap for an order whose cap is Off.
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRate>,
  ) {
    super();
  }

  async findVerifiedPendingQuarantine(
    limit: number,
  ): Promise<VerifiedQuarantineRow[]> {
    const rows = await this.quarantineModel
      .find({
        status: 'pending',
        authoritative_payload: { $type: 'object' },
        authoritative_verified_at: { $type: 'date' },
      })
      .sort({ createdAt: 1 })
      .limit(limit);
    return rows.map(plainQuarantineRow);
  }

  async dismissPendingQuarantine(
    id: Types.ObjectId,
    resolvedAt: Date,
  ): Promise<void> {
    await this.quarantineModel.updateOne(
      { _id: id, status: 'pending' },
      { $set: { status: 'dismissed', resolved_at: resolvedAt } },
    );
  }

  async resolvePendingQuarantine(
    id: Types.ObjectId,
    resolvedAt: Date,
    resolutionTransitionId: string | undefined,
  ): Promise<boolean> {
    const update = await this.quarantineModel.updateOne(
      { _id: id, status: 'pending' },
      {
        $set: {
          status: 'resolved',
          resolved_at: resolvedAt,
          ...(resolutionTransitionId
            ? { resolution_transition_id: resolutionTransitionId }
            : {}),
        },
      },
    );
    return update.matchedCount === 1;
  }

  async accountTransitionPage(
    range: TransitionIdRange,
    size: number,
  ): Promise<AccountTransitionRow[]> {
    const rows = await this.accountTransitionModel
      .find(idFilter(range))
      .sort({ _id: 1 })
      .limit(size);
    return rows.map((row) => plainRow<AccountTransitionRow>(row));
  }

  async conversionTransitionPage(
    range: TransitionIdRange,
    size: number,
  ): Promise<ConversionTransitionRow[]> {
    const rows = await this.conversionTransitionModel
      .find({ quarantined: { $ne: true }, ...idFilter(range) })
      .sort({ _id: 1 })
      .limit(size);
    return rows.map((row) => plainRow<ConversionTransitionRow>(row));
  }

  async acquireCursorLease(
    ownerToken: string,
    now: Date,
    leaseExpiresAt: Date,
  ): Promise<ReconciliationCursor | null> {
    try {
      return await this.cursorCollection().findOneAndUpdate(
        {
          _id: OUTBOX_RECONCILIATION_CURSOR_ID,
          $or: [
            { lease_expires_at: { $lte: now } },
            { lease_expires_at: { $exists: false } },
          ],
        },
        {
          $set: {
            owner_token: ownerToken,
            lease_expires_at: leaseExpiresAt,
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (error) {
      // A held lease fails the filter, so the upsert collides on `_id`.
      if ((error as { code?: number })?.code === 11000) return null;
      throw error;
    }
  }

  async advanceCursor(
    ownerToken: string,
    field: ReconciliationHighWaterField,
    highWater: Types.ObjectId,
  ): Promise<boolean> {
    const advanced = await this.cursorCollection().updateOne(
      {
        _id: OUTBOX_RECONCILIATION_CURSOR_ID,
        owner_token: ownerToken,
      },
      { $set: { [field]: highWater } },
    );
    return advanced.matchedCount === 1;
  }

  async releaseCursorLease(
    ownerToken: string,
    releasedAt: Date,
  ): Promise<void> {
    await this.cursorCollection().updateOne(
      { _id: OUTBOX_RECONCILIATION_CURSOR_ID, owner_token: ownerToken },
      {
        $set: { lease_expires_at: releasedAt },
        $unset: { owner_token: 1 },
      },
    );
  }

  async lockConfirmedCashback(
    conversion: Record<string, unknown>,
    stage: CashbackLockStage,
    logger: CashbackLockLogger,
  ): Promise<void> {
    await lockConfirmedCashbackAndLog(
      {
        conversionModel: this.conversionModel as never,
        feeRateModel: this.feeRateModel as never,
      },
      conversion,
      stage,
      logger,
    );
  }

  private cursorCollection() {
    return this.connection.db!.collection<ReconciliationCursor>(
      RECONCILIATION_CURSOR_COLLECTION,
    );
  }
}

/** The `_id` filter of a range: each bound only when it is given. */
function idFilter(range: TransitionIdRange): Record<string, unknown> {
  const idRange = {
    ...(range.after ? { $gt: range.after } : {}),
    ...(range.before ? { $lt: range.before } : {}),
  };
  return Object.keys(idRange).length > 0 ? { _id: idRange } : {};
}

export const QUEST_RECONCILIATION_PORT_PROVIDER: Provider = {
  provide: QuestReconciliationPort,
  useFactory: (
    pool: Pool | null | undefined,
    connection: Connection | null | undefined,
    accountTransitionModel:
      Model<QuestAccountTransitionDocument> | null | undefined,
    conversionTransitionModel:
      Model<QuestConversionTransitionDocument> | null | undefined,
    quarantineModel:
      Model<QuestConversionQuarantineDocument> | null | undefined,
    conversionModel: Model<ConversionDocument> | null | undefined,
    feeRateModel: Model<FeeRate> | null | undefined,
  ): QuestReconciliationPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresQuestReconciliationAdapter(pool);
    }
    if (
      !connection ||
      !accountTransitionModel ||
      !conversionTransitionModel ||
      !quarantineModel ||
      !conversionModel ||
      !feeRateModel
    ) {
      throw new Error(
        'Mongoose connection or models are missing for QuestReconciliationPort',
      );
    }
    return new MongoQuestReconciliationAdapter(
      connection,
      accountTransitionModel,
      conversionTransitionModel,
      quarantineModel,
      conversionModel,
      feeRateModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getConnectionToken(), optional: true },
    { token: getModelToken(QuestAccountTransition.name), optional: true },
    { token: getModelToken(QuestConversionTransition.name), optional: true },
    { token: getModelToken(QuestConversionQuarantine.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
};
