import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { InvolveXtraPort } from './involve-xtra.port';
import {
  InvolveCampaign,
  type InvolveCampaignDocument,
} from './schemas/involve-campaign.schema';
import {
  InvolveShop,
  type InvolveShopDocument,
} from './schemas/involve-shop.schema';

/**
 * `InvolveXtraPort` on MongoDB (#6398 Part 8). The queries are the ones
 * `ExploreService` and `CommissionsXtraSyncService` sent before the move.
 */
@Injectable()
export class MongoInvolveXtraAdapter extends InvolveXtraPort {
  constructor(
    @InjectModel(InvolveShop.name)
    private readonly shopModel: Model<InvolveShopDocument>,
    @InjectModel(InvolveCampaign.name)
    private readonly campaignModel: Model<InvolveCampaignDocument>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {
    super();
  }

  async readSystemFeePercent(): Promise<number | undefined> {
    if (!this.feeRateModel) return undefined;
    const row = (await this.feeRateModel
      .findOne()
      .select('system')
      .lean()
      .exec()) as { system?: unknown } | null;
    return row?.system as number | undefined;
  }

  countShops(filter: Record<string, unknown>): Promise<number> {
    return this.shopModel.countDocuments(filter as never).exec();
  }

  async findShops(
    filter: Record<string, unknown>,
    projection: string,
    sort: Record<string, 1 | -1>,
    skip: number | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    let query = this.shopModel
      .find(filter as never)
      .select(projection)
      .sort(sort);
    if (skip !== undefined) query = query.skip(skip);
    const rows = await query.limit(limit).lean().exec();
    return rows as unknown as Record<string, unknown>[];
  }

  async findShopsUnpaged(
    filter: Record<string, unknown>,
    projection: string,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.shopModel
      .find(filter as never)
      .select(projection)
      .lean()
      .exec();
    return rows as unknown as Record<string, unknown>[];
  }

  countCampaigns(filter: Record<string, unknown>): Promise<number> {
    return this.campaignModel.countDocuments(filter as never).exec();
  }

  async findCampaigns(
    filter: Record<string, unknown>,
    projection: string,
    sort: Record<string, 1 | -1>,
    skip: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.campaignModel
      .find(filter as never)
      .select(projection)
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();
    return rows as unknown as Record<string, unknown>[];
  }

  async upsertShop(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    upsert: boolean,
  ): Promise<void> {
    await this.shopModel
      .updateOne(filter as never, update as never, { upsert })
      .exec();
  }

  async softDeleteShops(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number> {
    const res = await this.shopModel
      .updateMany(filter as never, update as never)
      .exec();
    return res.modifiedCount ?? 0;
  }

  async upsertCampaign(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    upsert: boolean,
  ): Promise<void> {
    await this.campaignModel
      .updateOne(filter as never, update as never, { upsert })
      .exec();
  }

  async softDeleteCampaigns(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<number> {
    const res = await this.campaignModel
      .updateMany(filter as never, update as never)
      .exec();
    return res.modifiedCount ?? 0;
  }

  async resolveOfferObjectId(
    filter: Record<string, unknown>,
  ): Promise<string | null> {
    const row = (await this.offerModel
      .findOne(filter as never)
      .select('_id')
      .lean()
      .exec()) as { _id?: Types.ObjectId } | null;
    return row?._id?.toHexString() ?? null;
  }
}

export const INVOLVE_XTRA_PORT_PROVIDER: Provider = {
  provide: InvolveXtraPort,
  useFactory: (
    pool: Pool | null | undefined,
    shopModel: Model<InvolveShopDocument> | undefined,
    campaignModel: Model<InvolveCampaignDocument> | undefined,
    offerModel: Model<Offer> | undefined,
    feeRateModel: Model<FeeRate> | undefined,
  ): InvolveXtraPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      const { PostgresInvolveXtraAdapter } =
        require('./involve-xtra.postgres.adapter') as typeof import('./involve-xtra.postgres.adapter');
      return new PostgresInvolveXtraAdapter(pool);
    }
    if (!shopModel || !campaignModel || !offerModel) {
      throw new Error(
        'InvolveShop, InvolveCampaign, and Offer models are required when DATA_STORE is mongo',
      );
    }
    return new MongoInvolveXtraAdapter(
      shopModel,
      campaignModel,
      offerModel,
      feeRateModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    getModelToken(InvolveShop.name),
    getModelToken(InvolveCampaign.name),
    getModelToken(Offer.name),
    { token: getModelToken(FeeRate.name), optional: true },
  ],
};
