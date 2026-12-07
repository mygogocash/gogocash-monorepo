import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  loadTermsReplacedAfter,
  type OfferTerms,
} from 'src/withdraw/brand-terms-versions';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';

import { FlaggedProgrammeHoldPort } from './flagged-programme-hold.port';
import { PostgresFlaggedProgrammeHoldAdapter } from './flagged-programme-hold.postgres.adapter';

/**
 * MongoDB implementation of `FlaggedProgrammeHoldPort`: reads replaced offer
 * terms from `BrandTermsVersion` when wired.
 */
@Injectable()
export class MongoFlaggedProgrammeHoldAdapter extends FlaggedProgrammeHoldPort {
  constructor(
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly termsVersionModel?: Model<BrandTermsVersion>,
  ) {
    super();
  }

  async loadOfferTermsReplacedAfter(args: {
    purchasedAt: Date;
    offer: { source: string; offerId: number };
  }): Promise<OfferTerms | null> {
    if (!this.termsVersionModel) return null;
    const replaced = await loadTermsReplacedAfter(this.termsVersionModel, {
      purchasedAt: args.purchasedAt,
      offer: args.offer,
    });
    return replaced.offer;
  }
}

/** Provider for `FlaggedProgrammeHoldPort` in `InvolveModule` switching on `DATA_STORE`. */
export const FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER: Provider = {
  provide: FlaggedProgrammeHoldPort,
  useFactory: (
    pool: Pool | null | undefined,
    termsVersionModel: Model<BrandTermsVersion> | undefined,
  ): FlaggedProgrammeHoldPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresFlaggedProgrammeHoldAdapter(pool);
    }
    return new MongoFlaggedProgrammeHoldAdapter(termsVersionModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(BrandTermsVersion.name), optional: true },
  ],
};
