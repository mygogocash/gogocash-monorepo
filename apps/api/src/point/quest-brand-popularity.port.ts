import type { BrandPopularityRow } from './quest-brand-popularity';

/**
 * The brand popularity ranking that orders the legacy brand rows of the quest
 * task catalogue (#6403 Part 2a). The catalogue sees plain rows; the MongoDB
 * adapter sends the aggregation it sent before the move, and a Postgres
 * adapter answers the same question with a grouped count.
 */
export abstract class QuestBrandPopularityPort {
  /**
   * The merchants with the most approved conversions, all time, most first:
   * one row per merchant id, `{ _id: <merchant id>, conversions: <count> }`.
   *
   * - Only a conversion whose stored status is exactly `approved` or `paid`
   *   counts. Another status, or another spelling of these two (`Approved`,
   *   ` paid`), does not.
   * - A conversion with no merchant id, or a null one, never counts.
   * - Highest count first; equal counts by merchant id, lowest first.
   * - At most `limit` rows (a whole number, 1 or more), cut after that order,
   *   so of two merchants tied at the cut the lower id keeps the place. A
   *   merchant with no shop still takes a place.
   *
   * A store failure rejects; it never answers an empty list.
   */
  abstract mostConvertingMerchants(
    limit: number,
  ): Promise<BrandPopularityRow[]>;
}
