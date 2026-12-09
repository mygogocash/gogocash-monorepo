import { Injectable, Optional } from '@nestjs/common';

import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import {
  capCurrencyMismatchFor,
  type CapCurrencyMismatch,
} from 'src/affiliate/cap-currency-guard';
import { programmeForbidsCashbackFor } from 'src/offer/cashback-allowed';
import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';
import type { OfferSource } from 'src/offer/schemas/offer.schema';
import { resolveBrandTermsHistoryFrom } from 'src/withdraw/brand-terms-versions';

import { FlaggedProgrammeHoldPort } from './flagged-programme-hold.port';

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
    private readonly offerCashbackAllowed: OfferCashbackAllowedPort,
    // #6398 Part 7a: the cap-currency hold reads the programme's catalogue
    // rows through the catalogue port. Required: InvolveModule provides it,
    // and flagged-programme-hold.catalogue-port.di.spec checks the service
    // cannot boot without it.
    private readonly affiliateCatalogue: AffiliateCataloguePort,
    // #3106 / #5438 slice 2: terms-history read goes through
    // FlaggedProgrammeHoldPort when wired, so a purchase made before an admin
    // edit sees the Max cap that was in force at purchase time.
    @Optional()
    private readonly termsHistory?: FlaggedProgrammeHoldPort,
  ) {}

  /** Whether the programme a conversion names is marked No on its network. */
  forbidsCashback(source: OfferSource, offerId: unknown): Promise<boolean> {
    return programmeForbidsCashbackFor(
      this.offerCashbackAllowed as never,
      source,
      offerId,
    );
  }

  /**
   * #5438 slice 2: whether a partner purchase falls in a different cap
   * currency from the caps that pay it (Live caps, or the Max cap an admin
   * save replaced after purchase time), or null.
   */
  capCurrencyMismatch(
    source: OfferSource,
    purchase: Record<string, unknown>,
  ): Promise<CapCurrencyMismatch | null> {
    const termsHistory = this.termsHistory;
    return capCurrencyMismatchFor(
      this.affiliateCatalogue,
      source,
      purchase,
      termsHistory
        ? {
            loadOfferTermsReplacedAfter: (args) =>
              termsHistory.loadOfferTermsReplacedAfter(args),
            from: resolveBrandTermsHistoryFrom(),
          }
        : undefined,
    );
  }
}
