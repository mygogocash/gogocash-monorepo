/**
 * AffiliateCatalogPort: the data-access port of `admin/affiliate-catalog`
 * (#6402 Part 41). `AffiliateCatalogAdminService` reads the store only
 * through it, and `MongoAffiliateCatalogAdapter` is the MongoDB side. Every
 * adapter runs `affiliate-catalog.port.contract.ts`. Nothing here writes: the
 * catalogue's "sync now" writes through the partner providers, which belong
 * to the partner modules.
 *
 * The one method is the coverage read the service sent before the move,
 * call for call. The programmes belong to `offer`; the admin module reads
 * them here as it did before the move (#6402 question 2, option A).
 *
 * A store failure rejects: the method never answers an empty list for a
 * database that is down. It does not throw at once (a read that cannot even
 * be built rejects too), and it does not log.
 */

/**
 * The programmes of one source. `source` is the stored `source` as the
 * programmes are grouped by it (an ObjectId as its hex text): `involve` for
 * a row whose `source` is `involve`, null or empty text, and null for the
 * group of the rows that have no `source` at all (#6844: that group is
 * apart from `involve`).
 */
export type CatalogueCoverageRow = {
  source: unknown;
  /** Every programme of the source. */
  total: number;
  /** The ones whose `status` is neither `pending_review` nor `rejected`. */
  approved: number;
  pending_review: number;
  rejected: number;
  /** The latest `partner_last_synced_at` of the source, as stored; null when none has one. */
  last_synced_at?: Date | string | null;
};

export abstract class AffiliateCatalogPort {
  /** One row per source group, in no promised order. */
  abstract coverageBySource(): Promise<CatalogueCoverageRow[]>;
}
