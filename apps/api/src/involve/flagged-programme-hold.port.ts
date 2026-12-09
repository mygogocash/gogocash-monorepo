import type { OfferTerms } from 'src/withdraw/brand-terms-versions';

/**
 * Store reads needed by `FlaggedProgrammeHoldService` beyond catalogue and
 * cashback-allowed ports (#6398): loading offer terms replaced after a
 * purchase timestamp when `BRAND_TERMS_HISTORY_FROM` is enabled.
 */
export abstract class FlaggedProgrammeHoldPort {
  /**
   * Returns the `before` offer terms of the first version that took effect
   * after `purchasedAt`, or `null` when no later version exists or history is
   * unavailable.
   */
  abstract loadOfferTermsReplacedAfter(args: {
    purchasedAt: Date;
    offer: { source: string; offerId: number };
  }): Promise<OfferTerms | null>;
}
