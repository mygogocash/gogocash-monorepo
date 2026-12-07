import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  loadTermsReplacedAfter,
  type OfferTerms,
} from 'src/withdraw/brand-terms-versions';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';

import { FlaggedProgrammeHoldPort } from './flagged-programme-hold.port';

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

/** MongoDB provider for `FlaggedProgrammeHoldPort` in `InvolveModule`. */
export const FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER: Provider = {
  provide: FlaggedProgrammeHoldPort,
  useClass: MongoFlaggedProgrammeHoldAdapter,
};
