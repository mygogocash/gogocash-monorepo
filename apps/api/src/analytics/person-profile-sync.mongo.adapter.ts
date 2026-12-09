import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { purposeCodeAliases } from '@gogocash/analytics-schema';
import { Model, type PipelineStage } from 'mongoose';
import type { Pool } from 'pg';

import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  PersonProfileSyncPort,
  type AggregatedProfileRow,
} from './person-profile-sync.port';
import { PostgresPersonProfileSyncAdapter } from './person-profile-sync.postgres.adapter';

const PRODUCT_ANALYTICS_ALIASES = purposeCodeAliases('product_analytics');

/**
 * The person-profile sync's one read on MongoDB (#6466 Part 12): the
 * aggregation `PersonProfileSyncService.aggregateActiveProfiles` sent on main,
 * stage for stage, with `allowDiskUse` and `.exec()` as before.
 */
@Injectable()
export class MongoPersonProfileSyncAdapter extends PersonProfileSyncPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
  ) {
    super();
  }

  async activeProfiles(since: Date): Promise<AggregatedProfileRow[]> {
    const pipeline: PipelineStage[] = [
      {
        $match: {
          user_id: { $type: 'objectId' },
          datetime_conversion: { $gte: since },
          // Only approved conversions count as earned cashback — pending and
          // rejected rows must never inflate the "approved" aggregates below.
          // Matches every stored spelling: rows written before the ingest fold
          // still carry `paid`, which means the same thing as `approved`.
          conversion_status: approvedConversionStatusMongoMatch(),
        },
      },
      {
        $group: {
          _id: '$user_id',
          approved_conversion_count_90d: { $sum: 1 },
          approved_cashback_90d: { $sum: { $ifNull: ['$payout', 0] } },
          last_approved_conversion_at: { $max: '$datetime_conversion' },
        },
      },
      {
        $lookup: {
          from: 'points',
          let: { uid: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$user_id', '$$uid'] },
                    { $eq: ['$type', 'add'] },
                  ],
                },
              },
            },
            { $group: { _id: null, total: { $sum: '$point' } } },
          ],
          as: 'point_rows',
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user_rows',
        },
      },
      {
        $lookup: {
          from: 'pdpa-consent',
          let: { uid: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$userId', '$$uid'] },
                method: { $ne: 'ACCOUNT_LINK' },
              },
            },
            { $sort: { createdAt: -1, _id: -1 } },
            { $limit: 1 },
          ],
          as: 'consent_rows',
        },
      },
      {
        $addFields: {
          lifetime_points: {
            $ifNull: [{ $arrayElemAt: ['$point_rows.total', 0] }, 0],
          },
          region: { $arrayElemAt: ['$user_rows.country', 0] },
          locale: { $arrayElemAt: ['$user_rows.locale', 0] },
          consent: { $arrayElemAt: ['$consent_rows', 0] },
          user_disabled: { $arrayElemAt: ['$user_rows.disabled', 0] },
          user_anonymized_at: {
            $arrayElemAt: ['$user_rows.anonymized_at', 0],
          },
        },
      },
      // PH-1.3: a disabled or already-anonymized account has no PII left to
      // profile and — for the anonymized case — a PostHog person-deletion job
      // may already be in flight for it, so re-identifying here would race
      // that deletion and resurrect the exact profile it is meant to remove.
      {
        $match: {
          user_disabled: { $ne: true },
          user_anonymized_at: null,
          'consent.purposes': {
            $elemMatch: {
              purposeCode: { $in: PRODUCT_ANALYTICS_ALIASES },
              granted: true,
            },
          },
        },
      },
      {
        $project: {
          _id: 1,
          approved_conversion_count_90d: 1,
          approved_cashback_90d: 1,
          last_approved_conversion_at: 1,
          lifetime_points: 1,
          region: 1,
          locale: 1,
        },
      },
    ];

    return this.conversionModel
      .aggregate<AggregatedProfileRow>(pipeline)
      .allowDiskUse(true)
      .exec();
  }
}

export const PERSON_PROFILE_SYNC_PORT_PROVIDER: FactoryProvider<PersonProfileSyncPort> =
  {
    provide: PersonProfileSyncPort,
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(Conversion.name), optional: true },
    ],
    useFactory: (
      pool: Pool | null | undefined,
      conversionModel: Model<Conversion> | undefined,
    ): PersonProfileSyncPort => {
      if (resolveDataStoreConfig(process.env).store === 'postgres') {
        if (!pool) {
          throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        }
        return new PostgresPersonProfileSyncAdapter(pool);
      }
      if (!conversionModel) {
        throw new Error(
          'Conversion model is missing for MongoDB person-profile sync.',
        );
      }
      return new MongoPersonProfileSyncAdapter(conversionModel);
    },
  };
