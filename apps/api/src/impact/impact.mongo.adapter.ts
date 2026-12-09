import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import {
  manualFeeFlagBefore,
  manualFeeFlagPercent,
} from 'src/offer/program-fee-mode';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { PostgresImpactAdapter } from './impact.postgres.adapter';

import {
  IMPACT_REFRESH_STORED_FILTER,
  type ImpactRefreshSet,
} from './impact-catalogue-refresh';
import {
  ImpactPort,
  type ImpactMintReceipt,
  type ImpactOfferRow,
  type ImpactRefreshOutcome,
  type ImpactStoredProgramme,
} from './impact.port';

/**
 * `ImpactPort` on MongoDB (#6398 Part 3). The queries are the ones
 * `ImpactAffiliateProvider` sent before the move. A store error is rethrown
 * as the driver raised it, except the fee percent and the fee-flag read,
 * which the helpers in `offer/program-fee-mode.ts` already log and swallow.
 */
@Injectable()
export class MongoImpactAdapter extends ImpactPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    // #4969: Fee Structure's fee for the Manual fee flag. Optional only for
    // hand-built specs; impact.module.spec asserts the model is registered.
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
  ) {
    super();
  }

  manualFeePercent(): Promise<number | undefined> {
    return manualFeeFlagPercent(this.feeRateModel);
  }

  async readStoredProgrammes(limit: number): Promise<ImpactStoredProgramme[]> {
    const rows = (await this.offerModel
      .find(IMPACT_REFRESH_STORED_FILTER)
      .select('offer_id commissions')
      .limit(limit)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
    return rows.map((row) => pick(row, ['offer_id', 'commissions']));
  }

  manualFeeBefore(
    offerId: number,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null> {
    return manualFeeFlagBefore(
      this.offerModel,
      refreshWriteFilter(offerId),
      feePercent,
    );
  }

  async refreshProgramme(
    offerId: number,
    set: ImpactRefreshSet,
  ): Promise<ImpactRefreshOutcome> {
    const result = await this.offerModel.updateOne(
      refreshWriteFilter(offerId),
      { $set: set },
      { timestamps: false },
    );
    if (result.modifiedCount === 1) return 'written';
    return result.matchedCount === 0 ? 'unmatched' : 'unchanged';
  }

  async readOffer(offerId: number): Promise<ImpactOfferRow | null> {
    const row = await this.offerModel
      .findOne({ source: 'impact', offer_id: offerId })
      .lean()
      .exec();
    if (!row) return null;
    return pick(row as unknown as Record<string, unknown>, [
      'tracking_link',
      'allows_deep_linking',
      'commissions',
    ]);
  }

  async recordMintReceipt(
    receipt: ImpactMintReceipt,
    tappedAt: Date,
  ): Promise<void> {
    await this.deeplinkModel.updateOne(
      {
        source: 'impact',
        user_id: new Types.ObjectId(receipt.userId),
        offer_id: receipt.offerId,
        merchant_id: receipt.merchantId,
        destination_hash: receipt.destinationHash,
      },
      {
        $set: {
          deeplink: receipt.deeplink,
          destination_url: receipt.destinationUrl,
        },
        $push: { click_date: tappedAt },
      },
      { upsert: true },
    );
  }
}

/** The impact port, switching on DATA_STORE and failing closed without POSTGRES_POOL. */
export const IMPACT_PORT_PROVIDER: Provider = {
  provide: ImpactPort,
  useFactory: (
    pool?: Pool | null,
    offerModel?: Model<Offer>,
    deeplinkModel?: Model<Deeplink>,
    feeRateModel?: Model<FeeRate>,
  ): ImpactPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresImpactAdapter(pool);
    }
    if (!offerModel || !deeplinkModel) {
      throw new Error(
        'ImpactPort requires Offer and Deeplink models on MongoDB.',
      );
    }
    return new MongoImpactAdapter(offerModel, deeplinkModel, feeRateModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
    { token: getModelToken(FeeRate.name), optional: true },
  ],
};

/** The row a refresh write and the read before it both match. */
function refreshWriteFilter(offerId: number) {
  return {
    source: 'impact' as const,
    offer_id: offerId,
    sync_mode: { $ne: 'manual' as const },
  };
}

/** The named fields only, each present only when the stored row has it. */
function pick<K extends string>(
  row: Record<string, unknown>,
  keys: readonly K[],
): Partial<Record<K, unknown>> {
  const plain: Partial<Record<K, unknown>> = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(row, key)) plain[key] = row[key];
  }
  return plain;
}
