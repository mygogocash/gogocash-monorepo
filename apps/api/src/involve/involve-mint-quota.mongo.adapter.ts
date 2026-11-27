import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Deeplink } from './schemas/deeplink.schema';
import {
  INVOLVE_MINT_QUOTA_MATCH,
  InvolveMintQuotaPort,
  type InvolveMintQuotaBrandCountRow,
  type InvolveMintQuotaWindowRow,
} from './involve-mint-quota.port';

/**
 * `InvolveMintQuotaPort` on MongoDB (#6398 Part 3). The queries are the ones
 * `InvolveMintQuotaService` sent before the move.
 */
@Injectable()
export class MongoInvolveMintQuotaAdapter extends InvolveMintQuotaPort {
  constructor(
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
  ) {
    super();
  }

  async listWindowMints(since: Date): Promise<InvolveMintQuotaWindowRow[]> {
    return this.deeplinkModel
      .find({
        ...INVOLVE_MINT_QUOTA_MATCH,
        createdAt: { $gte: since },
      })
      .select('user_id')
      .lean()
      .exec();
  }

  async aggregateBrandCountsPerMember(): Promise<
    InvolveMintQuotaBrandCountRow[]
  > {
    return this.deeplinkModel.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: INVOLVE_MINT_QUOTA_MATCH },
      {
        $group: {
          _id: '$user_id',
          merchants: { $addToSet: '$merchant_id' },
        },
      },
      { $project: { n: { $size: '$merchants' } } },
    ]);
  }

  async distinctMerchantsForMember(userId: string): Promise<unknown[]> {
    return this.deeplinkModel.distinct('merchant_id', {
      user_id: new Types.ObjectId(userId),
      ...INVOLVE_MINT_QUOTA_MATCH,
    });
  }
}

export const INVOLVE_MINT_QUOTA_PORT_PROVIDER: Provider = {
  provide: InvolveMintQuotaPort,
  useClass: MongoInvolveMintQuotaAdapter,
};
