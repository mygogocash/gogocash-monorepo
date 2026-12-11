import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  OPEN_CLAIM_STATUSES,
  awaitingPartnerPaymentMongoMatch,
  openNotPendingConversionMongoMatch,
} from './involve-reconciliation-cohorts';
import {
  WithdrawCronjobPort,
  type StoredInvolveConversionRow,
} from './withdraw-cronjob.port';
import { PostgresWithdrawCronjobAdapter } from './withdraw-cronjob.postgres.adapter';

/** Involve rows only; legacy Involve rows have no `source`. */
const INVOLVE_SOURCE_MATCH = { $in: ['involve', null] };

/** The grouped month keys, as text, in the order the store answered them. */
function monthKeys(rows: ReadonlyArray<{ _id: unknown }>): string[] {
  return rows.map((row) => String(row._id ?? '').trim());
}

/**
 * #6405 Part 18: the only file that holds the Conversion and MissionOrder
 * models for the Involve re-read. Each method sends the query `JobService`
 * sent on main, call for call. Every module that provides `JobService`
 * registers Conversion; MissionOrder stays optional because TasksModule does
 * not register it, and there the claim lookup answers an empty list, as it
 * did without the model.
 */
@Injectable()
export class MongoWithdrawCronjobAdapter extends WithdrawCronjobPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @Optional()
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel?: Model<MissionOrder>,
  ) {
    super();
  }

  async pendingInvolveCohorts(): Promise<string[]> {
    const rows = await this.conversionModel
      .aggregate<{ _id: unknown }>([
        {
          $match: {
            conversion_status: 'pending',
            source: INVOLVE_SOURCE_MATCH,
            conversion_id: { $gt: 0 },
            datetime_conversion: { $type: 'date' },
          },
        },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m', date: '$datetime_conversion' },
            },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return monthKeys(rows);
  }

  async recentFinalInvolveCohorts(
    statuses: readonly string[],
    changedSince: Date,
  ): Promise<string[]> {
    const rows = await this.conversionModel
      .aggregate<{ _id: unknown }>([
        {
          $match: {
            conversion_status: { $in: [...statuses] },
            source: INVOLVE_SOURCE_MATCH,
            conversion_id: { $gt: 0 },
            datetime_conversion: { $type: 'date' },
            updatedAt: { $gte: changedSince },
          },
        },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m', date: '$datetime_conversion' },
            },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return monthKeys(rows);
  }

  openNotPendingInvolveCohorts(): Promise<string[]> {
    return this.cohortsMatching(openNotPendingConversionMongoMatch());
  }

  awaitingPaymentInvolveCohorts(now: Date): Promise<string[]> {
    return this.cohortsMatching(awaitingPartnerPaymentMongoMatch(now));
  }

  async openClaimCohorts(): Promise<string[]> {
    if (!this.missionOrderModel) return [];
    const rows = await this.missionOrderModel
      .aggregate<{ _id: unknown }>([
        { $match: { status: { $in: [...OPEN_CLAIM_STATUSES] } } },
        {
          $project: {
            purchase: {
              $ifNull: [
                '$purchase_date',
                {
                  $dateFromString: {
                    dateString: '$purchaseDate',
                    onError: null,
                    onNull: null,
                  },
                },
              ],
            },
          },
        },
        { $match: { purchase: { $type: 'date' } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m', date: '$purchase' } },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return monthKeys(rows);
  }

  async storedInvolveRows(
    ids: readonly number[],
  ): Promise<StoredInvolveConversionRow[]> {
    return this.conversionModel
      .find(
        { conversion_id: { $in: [...ids] }, source: INVOLVE_SOURCE_MATCH },
        {
          conversion_id: 1,
          conversion_status: 1,
          updatedAt: 1,
          source: 1,
          datetime_conversion: 1,
          partner_approved_at: 1,
          partner_paid_at: 1,
          partner_status: 1,
          // #3107: payouts GoGoCash minted are never waiting for Involve.
          offer_name: 1,
          quest_synthetic_reward: 1,
          // #3107 D3-B: an old take-back leaves the until-paid re-read.
          partner_reversal_open_at: 1,
        },
      )
      .lean<StoredInvolveConversionRow[]>()
      .exec();
  }

  /**
   * #3107: the purchase months (UTC) of the Involve rows `match` finds;
   * `match` is one of the fresh filters from involve-reconciliation-cohorts.ts.
   */
  private async cohortsMatching(
    match: Record<string, unknown>,
  ): Promise<string[]> {
    const rows = await this.conversionModel
      .aggregate<{ _id: unknown }>([
        { $match: match as never },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m', date: '$datetime_conversion' },
            },
          },
        },
        { $sort: { _id: 1 } },
      ])
      .exec();
    return monthKeys(rows);
  }
}

export const WITHDRAW_CRONJOB_PORT_PROVIDER: Provider = {
  provide: WithdrawCronjobPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    conversionModel?: Model<Conversion>,
    missionOrderModel?: Model<MissionOrder>,
  ): WithdrawCronjobPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresWithdrawCronjobAdapter(
        pool,
        Boolean(missionOrderModel),
      );
    }
    if (!conversionModel) {
      throw new Error('Conversion model is required when DATA_STORE is mongo');
    }
    return new MongoWithdrawCronjobAdapter(conversionModel, missionOrderModel);
  },
};
