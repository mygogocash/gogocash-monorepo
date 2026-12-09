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
import { Quest, type QuestDocument } from 'src/point/schemas/quest.schema';
import {
  Conversion,
  type ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { QuestScoreProjectionEvidenceRow } from './quest-provisional-score.evidence';
import {
  QuestProvisionalScoreOperatorPort,
  type QuestScoreConversionWindow,
  type QuestScoreFallbackOfferEvidenceRow,
  type QuestScoreLegacyCanarySeedRows,
  type QuestScoreMoneyBoundarySnapshot,
  type QuestScoreOperatorQuestRow,
  type QuestScoreStateRow,
  type QuestScoreWindowConversionRow,
} from './quest-provisional-score.operator.port';
import { PostgresQuestProvisionalScoreOperatorAdapter } from './quest-provisional-score.operator.postgres.adapter';
import {
  QuestConversionScoreEvent,
  type QuestConversionScoreEventDocument,
} from './schemas/quest-conversion-score-event.schema';
import {
  QuestConversionScoreState,
  type QuestConversionScoreStateDocument,
} from './schemas/quest-conversion-score-state.schema';
import { QuestUserScoreProjection } from './schemas/quest-user-score-projection.schema';

@Injectable()
export class MongoQuestProvisionalScoreOperatorAdapter extends QuestProvisionalScoreOperatorPort {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(QuestUserScoreProjection.name)
    private readonly projectionModel: Model<QuestUserScoreProjection>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<QuestDocument>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<ConversionDocument>,
    @InjectModel(QuestConversionScoreEvent.name)
    private readonly eventModel: Model<QuestConversionScoreEventDocument>,
    @InjectModel(QuestConversionScoreState.name)
    private readonly stateModel: Model<QuestConversionScoreStateDocument>,
  ) {
    super();
  }

  private db() {
    const db = this.connection.db;
    if (!db) throw new Error('Quest score operator database is unavailable.');
    return db;
  }

  async readMoneyBoundary(
    conversionIds: Types.ObjectId[],
    userIds: Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<QuestScoreMoneyBoundarySnapshot> {
    const session = tx ? mongoSessionOf(tx) : undefined;
    const db = this.db();
    const users = await db
      .collection('users')
      .find(
        { _id: { $in: userIds } },
        {
          session,
          projection: {
            _id: 1,
            wallet_frozen: 1,
            wallet_frozen_at: 1,
            withdraw_lock_seq: 1,
            mycashback_linked_ids: 1,
          },
        },
      )
      .sort({ _id: 1 })
      .toArray();
    const linkedCashbacks = users.flatMap((user) =>
      Array.isArray(user.mycashback_linked_ids)
        ? (user.mycashback_linked_ids as Types.ObjectId[])
        : [],
    );
    const linkedCashbackIds = [
      ...new Map(linkedCashbacks.map((id) => [String(id), id])).values(),
    ];
    const [conversions, points, withdrawals, cashbacks] = await Promise.all([
      db
        .collection('conversions')
        .find(
          { _id: { $in: conversionIds } },
          {
            session,
            projection: {
              _id: 1,
              user_id: 1,
              conversion_id: 1,
              conversion_status: 1,
              currency: 1,
              sale_amount: 1,
              payout: 1,
              add_point: 1,
              legacy_point_amount: 1,
              legacy_point_reconciliation_status: 1,
              legacy_point_payout_key: 1,
              legacy_point_reversal_key: 1,
              updatedAt: 1,
            },
          },
        )
        .sort({ _id: 1 })
        .toArray(),
      db
        .collection('points')
        .find(
          { user_id: { $in: userIds } },
          {
            session,
            projection: {
              _id: 1,
              user_id: 1,
              conversion_id: 1,
              point: 1,
              type: 1,
              action: 1,
              idempotency_key: 1,
              createdAt: 1,
              updatedAt: 1,
            },
          },
        )
        .sort({ _id: 1 })
        .toArray(),
      db
        .collection('withdraws')
        .find(
          { user_id: { $in: userIds } },
          {
            session,
            projection: {
              _id: 1,
              user_id: 1,
              amount_total: 1,
              amount_net: 1,
              status: 1,
              currency: 1,
              conversion_id: 1,
              mycashback_id: 1,
              mycashback_voided_at: 1,
              updatedAt: 1,
            },
          },
        )
        .sort({ _id: 1 })
        .toArray(),
      db
        .collection('usermycashbacks')
        .find(
          { _id: { $in: linkedCashbackIds } },
          {
            session,
            projection: {
              _id: 1,
              balance: 1,
              binded: 1,
              updatedAt: 1,
            },
          },
        )
        .sort({ _id: 1 })
        .toArray(),
    ]);
    return { users, conversions, points, withdrawals, cashbacks };
  }

  async readFallbackOffers(
    tx?: TransactionToken,
  ): Promise<QuestScoreFallbackOfferEvidenceRow[]> {
    const session = tx ? mongoSessionOf(tx) : undefined;
    return this.db()
      .collection<QuestScoreFallbackOfferEvidenceRow>('offers')
      .find(
        {
          extra_point: { $gt: 1 },
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
        },
        {
          session,
          projection: {
            _id: 1,
            merchant_id: 1,
            extra_point: 1,
            disabled: 1,
            status: 1,
          },
        },
      )
      .toArray();
  }

  async readQuest(
    questId: Types.ObjectId | string,
    tx?: TransactionToken,
  ): Promise<QuestScoreOperatorQuestRow | null> {
    const query = this.questModel.findById(questId);
    if (tx) query.session(mongoSessionOf(tx));
    return (await query.lean()) as unknown as QuestScoreOperatorQuestRow | null;
  }

  async readWindowConversions(
    window: QuestScoreConversionWindow,
    tx?: TransactionToken,
  ): Promise<QuestScoreWindowConversionRow[]> {
    const query = this.conversionModel
      .find({
        datetime_conversion: {
          $gte: window.start,
          $lt: window.endExclusive,
        },
      })
      .select(
        '_id conversion_id provider_conversion_id provider_account source network_account user_id conversion_status datetime_conversion currency sale_amount payout merchant_id flagged flag_reason quest_synthetic_reward lifecycle_transition_version updatedAt',
      )
      .sort({ datetime_conversion: 1, _id: 1 });
    if (tx) query.session(mongoSessionOf(tx));
    return (await query.lean()) as unknown as QuestScoreWindowConversionRow[];
  }

  async readScoreStateSourceHashes(
    questId: Types.ObjectId,
    projectionVersion: number,
    tx?: TransactionToken,
  ): Promise<QuestScoreStateRow[]> {
    const query = this.stateModel
      .find({
        quest_id: questId,
        projection_version: projectionVersion,
      })
      .select('conversion_id source_payload_hash');
    if (tx) query.session(mongoSessionOf(tx));
    return (await query.lean()) as unknown as QuestScoreStateRow[];
  }

  async readScoreStateActivity(
    questId: Types.ObjectId,
    projectionVersion: number,
    conversionIds: Types.ObjectId[],
    tx?: TransactionToken,
  ): Promise<QuestScoreStateRow[]> {
    const query = this.stateModel
      .find({
        quest_id: questId,
        projection_version: projectionVersion,
        conversion_id: { $in: conversionIds },
      })
      .select('conversion_id score_active');
    if (tx) query.session(mongoSessionOf(tx));
    return (await query.lean()) as unknown as QuestScoreStateRow[];
  }

  async insertLegacyCanarySeed(
    seed: QuestScoreLegacyCanarySeedRows,
    tx: TransactionToken,
  ): Promise<void> {
    const session = mongoSessionOf(tx);
    await this.eventModel.create([seed.event as never], { session });
    await this.stateModel.create([seed.state as never], { session });
  }

  async readRankedProjections(
    questId: Types.ObjectId,
    projectionVersion: number,
    tx?: TransactionToken,
  ): Promise<QuestScoreProjectionEvidenceRow[]> {
    const aggregate =
      this.projectionModel.aggregate<QuestScoreProjectionEvidenceRow>([
        {
          $match: {
            quest_id: questId,
            projection_version: projectionVersion,
            score: { $gt: 0 },
          },
        },
        {
          $lookup: {
            from: 'users',
            localField: 'user_id',
            foreignField: '_id',
            as: '_operator_user',
          },
        },
        { $match: { '_operator_user.0': { $exists: true } } },
        { $sort: { score: -1, user_id: 1 } },
        { $unset: '_operator_user' },
      ]);
    if (tx) {
      aggregate.session(mongoSessionOf(tx));
    }
    return aggregate;
  }
}

export const QUEST_PROVISIONAL_SCORE_OPERATOR_PROVIDER: Provider = {
  provide: QuestProvisionalScoreOperatorPort,
  useFactory: (
    pool?: Pool | null,
    connection?: Connection,
    projectionModel?: Model<QuestUserScoreProjection>,
    questModel?: Model<QuestDocument>,
    conversionModel?: Model<ConversionDocument>,
    eventModel?: Model<QuestConversionScoreEventDocument>,
    stateModel?: Model<QuestConversionScoreStateDocument>,
  ): QuestProvisionalScoreOperatorPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresQuestProvisionalScoreOperatorAdapter(pool);
    }
    if (
      !connection ||
      !projectionModel ||
      !questModel ||
      !conversionModel ||
      !eventModel ||
      !stateModel
    ) {
      throw new Error(
        'MongoQuestProvisionalScoreOperatorAdapter requires Mongoose connection and models when DATA_STORE is mongodb',
      );
    }
    return new MongoQuestProvisionalScoreOperatorAdapter(
      connection,
      projectionModel,
      questModel,
      conversionModel,
      eventModel,
      stateModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getConnectionToken(), optional: true },
    { token: getModelToken(QuestUserScoreProjection.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(QuestConversionScoreEvent.name), optional: true },
    { token: getModelToken(QuestConversionScoreState.name), optional: true },
  ],
};
