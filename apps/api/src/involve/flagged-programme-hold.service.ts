import { Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import {
  capCurrencyMismatchFor,
  type CapCurrencyMismatch,
} from 'src/affiliate/cap-currency-guard';
import { programmeForbidsCashbackFor } from 'src/offer/cashback-allowed';
import { Offer, type OfferSource } from 'src/offer/schemas/offer.schema';
import { resolveBrandTermsHistoryFrom } from 'src/withdraw/brand-terms-versions';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';

/**
 * #3118 item 5: the read behind the flagged-programme hold
 * (`holdFlaggedProgrammeOrder`, conversion-ingest.service.ts). Injected
 * @Optional() so the hand-built ingest specs keep their behaviour. InvolveModule
 * registers it and involve.module.spec asserts that, because an unregistered
 * reader would stop new holds without any boot error. A row already held keeps
 * its hold without it.
 */
@Injectable()
export class FlaggedProgrammeHoldService {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    // #6398 Part 7a: the cap-currency hold reads the programme's catalogue
    // rows through the catalogue port. Required: InvolveModule provides it,
    // and flagged-programme-hold.catalogue-port.di.spec checks the service
    // cannot boot without it.
    private readonly affiliateCatalogue: AffiliateCataloguePort,
    // #5438 slice 2: the brand terms history the purchase-terms stamp reads,
    // so the hold compares a purchase with the cap that will pay it.
    // InvolveModule registers the model; without it the live caps are read.
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly termsVersionModel?: Model<BrandTermsVersion>,
  ) {}

  /** Whether the programme a conversion names is marked No on its network. */
  forbidsCashback(source: OfferSource, offerId: unknown): Promise<boolean> {
    return programmeForbidsCashbackFor(this.offerModel, source, offerId);
  }

  /**
   * #5438 slice 2: the read behind the cap-currency hold
   * (`holdCapCurrencyOrder`): whether a new purchase is in another cap
   * currency from a capped program it joins. Without this reader no new
   * purchase is held; a row already held keeps its hold.
   */
  capCurrencyMismatch(
    source: OfferSource,
    purchase: Record<string, unknown>,
  ): Promise<CapCurrencyMismatch | null> {
    return capCurrencyMismatchFor(
      this.affiliateCatalogue,
      source,
      purchase,
      this.termsVersionModel
        ? {
            reader: this.termsVersionModel as never,
            from: resolveBrandTermsHistoryFrom(),
          }
        : undefined,
    );
  }
}
