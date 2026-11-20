/**
 * UniversalSearchPort: the data-access port of `admin/universal-search`
 * (#6402 Part 8). `UniversalSearchService` reads the store only through it,
 * and through `UserReadPort` for members. `MongoUniversalSearchAdapter` is the
 * MongoDB side, and every adapter runs `universal-search.port.contract.ts`.
 * Nothing here writes.
 *
 * Each method is one read the service sent before the move, call for call.
 * The partner records (conversions) and payouts belong to `withdraw`, the
 * claims to `offer`, the taps to `tracking-tap` and the compensations to
 * `admin/wallets`; the search reads them here as it did before the move
 * (#6402 question 2, option A).
 *
 * Rows are plain: each holds the fields its read asks for, as stored, and a
 * field the stored row lacks is absent. The ids (`_id`, `user_id`, and a
 * partner record's `tap_id`) cross as text: an id stored as an ObjectId as 24
 * lower-case hex characters, any other stored value unchanged (a legacy row
 * whose member id is text keeps that text). A partner-record row has no
 * `_id`: the search never reads it. Member ids from a caller are text too;
 * an id that is not 24 hex characters matches nothing.
 *
 * Markets: a read that takes `countrySet` keeps a row whose `market` is in
 * it. `'all'` keeps every row. A list keeps a row with no market, or a null
 * one, only when it holds the home market (`TH`); an empty list keeps none.
 *
 * Every read answers at most `limit` rows in the order its method states,
 * stops after 3 seconds instead of scanning on, and fails like any other read
 * when it passes that. A store failure rejects: no method answers an empty
 * list for a database that is down. No method throws at once (a read that
 * cannot even be built rejects too), and no method logs.
 */
import type { AdminCountrySet } from '../scope/admin-geo-scope';

/** One stored row as its read asks for it; see the port's comment. */
export type UniversalSearchRow = Record<string, unknown>;

/**
 * What a claim seed read looks for: a claim by its id, by its order number,
 * or both. At least one is given.
 */
export type UniversalSearchClaimMatch =
  | { claimId: string; orderNumber?: string }
  | { claimId?: string; orderNumber: string };

export abstract class UniversalSearchPort {
  /**
   * Partner records whose `conversion_id` is `conversionId`, a text of digits
   * that may be stored as that number or as that text, in the markets of
   * `countrySet`. Newest `datetime_conversion` first.
   */
  abstract findConversionsById(
    conversionId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * Partner records whose `conversion_id` is one of `conversionIds` (whole
   * numbers), in the markets of `countrySet`. Newest `datetime_conversion`
   * first.
   */
  abstract findConversionsByIds(
    conversionIds: readonly number[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * The partner records of the given members, in the markets of
   * `countrySet`. Newest `datetime_conversion` first.
   */
  abstract findConversionsOfMembers(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * Partner records whose stored order-number keys (`order_number_keys`, a
   * list) hold `key` exactly, case included, in the markets of `countrySet`.
   * Newest `datetime_conversion` first. The read goes through the store's
   * order-number key index and fails, never scans, where that index is
   * missing.
   */
  abstract findConversionsByOrderKey(
    key: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * The member's own partner records that may carry `orderNumber`: one of
   * `adv_sub1` to `adv_sub5` holds it as a whole `|`-separated part, case and
   * the spaces around it ignored, every character matching itself. In the
   * markets of `countrySet`. Newest `datetime_conversion` first. A narrowing
   * read only: the caller decides which row is the order.
   */
  abstract findMemberConversionsForOrder(
    userId: string,
    orderNumber: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * Claims (missing-order claims) with the id `match.claimId` (24 hex
   * characters, either case), or whose `order_id` or legacy `orderId` is
   * `match.orderNumber` as a whole, case and the spaces around it ignored,
   * every character matching itself. Newest `createdAt` first.
   */
  abstract findClaims(
    match: UniversalSearchClaimMatch,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /** The claims of the given members. Newest `createdAt` first. */
  abstract findClaimsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /** The tap with the id `tapId` (24 hex characters, either case). */
  abstract findTapById(
    tapId: string,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * The taps of the given members. Newest `occurred_at` first. The read goes
   * through the store's member tap index and fails, never scans, where that
   * index is missing.
   */
  abstract findTapsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * The payout (withdrawal) with the id `payoutId` (24 hex characters, either
   * case), in the markets of `countrySet`.
   */
  abstract findPayoutById(
    payoutId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * The payouts of the given members, in the markets of `countrySet`. Newest
   * `createdAt` first.
   */
  abstract findPayoutsOfMembers(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]>;

  /**
   * The compensations of the given members: wallet adjustments of type
   * `credit` and reward kind `compensation`, never a debit or another kind.
   * Newest `createdAt` first. Each row holds eight fields and the member id;
   * of `compensation_order` only its partner, shop offer id, shop name and
   * order number.
   */
  abstract findCompensationsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]>;
}
