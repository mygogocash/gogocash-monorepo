/**
 * AdminLookupPort: the data-access port of `admin/lookup` (#6402 Part 6).
 * `AdminLookupService` reads the store only through it, and through
 * `UserReadPort` for members. `MongoAdminLookupAdapter` is the MongoDB side,
 * and every adapter runs `admin-lookup.port.contract.ts`. Nothing here
 * writes.
 *
 * Each method is one read the service sent before the move, call for call:
 * partner records by their record id and by an order number, and a payout
 * and a claim by their id. The partner records (conversions) and payouts
 * belong to `withdraw` and the claims to `offer`; the command palette reads
 * them here as it did before the move (#6402 question 2, option A).
 *
 * Rows are plain: each holds the fields its read asks for, as stored, and a
 * field the stored row lacks is absent. The ids (`_id`, `user_id`) cross as
 * text: an id stored as an ObjectId as its 24 lower-case hex characters, any
 * other stored value unchanged (a legacy row whose member id is text keeps
 * that text). A partner-record row has no `_id`: the lookup never reads it.
 * Ids from a caller are text too: 24 hex characters, in either case.
 *
 * Markets: a read that takes `countrySet` keeps a row whose `market` is in
 * it. `'all'` keeps every row. A list keeps a row with no market, or a null
 * one, only when it holds the home market (`TH`); an empty list keeps none.
 *
 * Every read stops after 3 seconds instead of scanning on, and fails like any
 * other read when it passes that. A store failure rejects: no method answers
 * an empty list for a database that is down, and no method logs. The two
 * partner-record reads never throw at once (a read that cannot even be built
 * rejects too). The payout and claim reads throw at once when they cannot
 * even be built, as the service's `Promise.all` array threw before the move,
 * so the other one is never started.
 */
import type { AdminCountrySet } from '../scope/admin-geo-scope';

/** One stored row as its read asks for it; see the port's comment. */
export type AdminLookupRow = Record<string, unknown>;

export abstract class AdminLookupPort {
  /**
   * Partner records whose `conversion_id` is the number `conversionId` names
   * (a text of digits), in the markets of `countrySet`. A record whose
   * `conversion_id` is stored as text is not found, as the schema casts both
   * forms the service asks for to that number. Newest `datetime_conversion`
   * first, at most `limit`.
   */
  abstract findConversionsById(
    conversionId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<AdminLookupRow[]>;

  /**
   * Partner records whose stored order-number keys (`order_number_keys`, a
   * list) hold `key` exactly, case included, in the markets of `countrySet`.
   * Newest `datetime_conversion` first, at most `limit`. The read goes
   * through the store's order-number key index and fails, never scans, where
   * that index is missing.
   */
  abstract findConversionsByOrderKey(
    key: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<AdminLookupRow[]>;

  /**
   * The payout (withdrawal) with the id `payoutId`, in the markets of
   * `countrySet` (the market stored on the withdrawal): at most one row.
   */
  abstract findPayoutById(
    payoutId: string,
    countrySet: AdminCountrySet,
  ): Promise<AdminLookupRow[]>;

  /**
   * The claim (missing-order claim) with the id `claimId`, in any market (a
   * claim has none): at most one row.
   */
  abstract findClaimById(claimId: string): Promise<AdminLookupRow[]>;
}
