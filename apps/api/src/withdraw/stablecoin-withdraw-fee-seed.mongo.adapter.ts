import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { FeeRate } from './schemas/feeRate.schema';
import {
  StablecoinWithdrawFeeSeedPort,
  type StablecoinFeeRateRow,
  type StablecoinUsdRegionRule,
} from './stablecoin-withdraw-fee-seed.port';
import { PostgresStablecoinWithdrawFeeSeedAdapter } from './stablecoin-withdraw-fee-seed.postgres.adapter';

/**
 * #6405 Part 8: the only file that holds the FeeRate model for the
 * stablecoin withdraw fee seed. Each method sends the query
 * `StablecoinWithdrawFeeSeed.seedUsdLaneRules` sent on main, call for call.
 */
@Injectable()
export class MongoStablecoinWithdrawFeeSeedAdapter extends StablecoinWithdrawFeeSeedPort {
  constructor(
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
  ) {
    super();
  }

  async firstFeeRate(): Promise<StablecoinFeeRateRow | null> {
    return (await this.feeRateModel
      .findOne()
      .lean()
      .exec()) as unknown as StablecoinFeeRateRow | null;
  }

  async pushUsdRegion(
    feeRateId: Types.ObjectId,
    countryCode: string,
    rule: StablecoinUsdRegionRule,
  ): Promise<boolean> {
    const result = await this.feeRateModel.updateOne(
      {
        _id: feeRateId,
        withdraw_regions: {
          $not: {
            $elemMatch: { countryCode, currency: 'USD' },
          },
        },
      },
      {
        $push: {
          withdraw_regions: rule,
        },
      },
    );
    return result.modifiedCount > 0;
  }
}

export const STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER: Provider = {
  provide: StablecoinWithdrawFeeSeedPort,
  useFactory: (
    pool?: Pool | null,
    feeRateModel?: Model<FeeRate>,
  ): StablecoinWithdrawFeeSeedPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresStablecoinWithdrawFeeSeedAdapter(pool);
    }
    if (!feeRateModel) {
      throw new Error('FeeRateModel is required when DATA_STORE is mongo');
    }
    return new MongoStablecoinWithdrawFeeSeedAdapter(feeRateModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
};
