/**
 * Offer catalogue reads for spend's missed-cashback matcher (#6404 Part 3).
 * `SpendService` scores merchant names against these rows; the Offer model
 * is injected only inside `MongoSpendMissedCashbackOfferAdapter`.
 */
export type SpendMissedCashbackOfferRow = {
  offer_name?: string;
  merchant_id?: unknown;
};

export abstract class SpendMissedCashbackOfferPort {
  /**
   * Live catalogue rows for matching, with the same filter, projection, sort
   * and cap the service used before the move. Throws when the store cannot be
   * read. An absent port at wiring time is still answered as an empty list by
   * the service, not here.
   */
  abstract listActiveOffersForMatch(): Promise<SpendMissedCashbackOfferRow[]>;
}
