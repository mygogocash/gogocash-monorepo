import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { FeeRate } from './schemas/feeRate.schema';
import {
  StablecoinWithdrawFeeSeedPort,
  type StablecoinFeeRateRow,
  type StablecoinUsdRegionRule,
} from './stablecoin-withdraw-fee-seed.port';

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
  useClass: MongoStablecoinWithdrawFeeSeedAdapter,
};
