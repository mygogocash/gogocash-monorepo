import type { OfferSource } from './schemas/offer.schema';

/**
 * The offer reads that decide whether a programme may pay cashback
 * (#6463 Part 5). `MongoOfferCashbackAllowedAdapter` is the MongoDB side.
 * Every adapter runs `offer-cashback-allowed.port.contract.ts`.
 *
 * Each method is one read the helper sent before the move: `exists` for a
 * flagged row, or `distinct` of `provider_offer_id`. A store failure throws.
 * Nothing here answers `false` or `[]` for a failure.
 */
export abstract class OfferCashbackAllowedPort {
  /**
   * Whether an Involve row, or a legacy row with no source, for this offer
   * id says cashback is not allowed.
   */
  abstract existsFlaggedInvolveProgramme(offerId: number): Promise<boolean>;

  /**
   * Every `provider_offer_id` stored on an Involve or legacy row for this
   * offer id. The helper still drops the card's own id and non-programme
   * values. A store failure throws.
   */
  abstract distinctInvolveProviderOfferIds(
    offerId: number,
  ): Promise<readonly unknown[]>;

  /**
   * Whether an Involve or legacy row says cashback is not allowed for this
   * programme, under `offer_id` or as the programme a relinked row wraps.
   */
  abstract existsInvolveProgrammeForbidden(
    programmeId: number,
  ): Promise<boolean>;

  /**
   * Whether this network's own row for the offer id says cashback is not
   * allowed. Involve includes a legacy row with no source. Another network
   * counts only its own source. A No stored only on `provider_offer_id`
   * does not count.
   */
  abstract existsProgrammeForbiddenForSource(
    source: OfferSource,
    offerId: number,
  ): Promise<boolean>;
}
