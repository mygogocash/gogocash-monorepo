import type { Types } from 'mongoose';

import type { InvolveRow } from 'src/admin/brand-grouping/involve-duplicate';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { Offer } from '../offer/schemas/offer.schema';
import type { BrandRoute } from './schemas/brand-route.schema';
import type { Brand } from './schemas/brand.schema';

/**
 * The brand route write path's port (Neon move, #6464 Part 8): the admin's
 * route save (`BrandService.upsertRoute`, its legacy and its fenced branch)
 * and the route writes of an integration attach
 * (`writeRoutesInSession`, `upsertRouteInSession`). #6464 Part 9 adds the
 * route coverage helpers both of them call: the legacy-coverage backfill
 * (`backfillLegacyRouteCoverageInSession`: the brand's route mode, its live
 * programs' countries and a route for each that has none) and the offer's
 * country mirror (`syncIntegrationRouteCountries`: the enabled routes'
 * countries, written onto the program). #6464 Part 10 adds the attach's own
 * reads and writes (`attachIntegrationInSession`): the live brand, the
 * manual program it creates, the managed candidate, the claim of that
 * candidate for the brand, the put-back after a split Involve campaign, and
 * the Involve duplicate read and hold (#5549), which the helpers of
 * `admin/brand-grouping/involve-duplicate.ts` sent with the service's offer
 * model before.
 * `MongoBrandRoutesAdapter` is the MongoDB side; every adapter runs
 * `brand-routes.port.contract.ts`.
 *
 * `BrandService` keeps every decision: the admin's scope, the trimmed
 * country, the 400 for a blank one, the 404 for an integration of another
 * brand, which countries the legacy-coverage backfill covers and how the
 * offer's country mirror is joined, the attach's checks (the candidate's
 * brand, mode, availability, provider identity and links, the go-live
 * answers), what the attach and its put-back write, the Involve duplicate
 * filter and decision (`involve-duplicate.ts`), the activity rows and the
 * answers. The port only reads and writes rows.
 *
 * Rows are plain objects (no document methods), each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. A store failure throws: nothing answers false or null for a
 * database that is down. Nothing here logs.
 *
 * A write takes `tx: TransactionToken | null`: in the run when a token is
 * given (the integrity mutation's transaction, through
 * `CategoryIntegrityService.withIntegrityMutation`), outside any run when
 * null (the legacy branch). So does each Part 9 and Part 10 read: in a run
 * it sees the run's own writes, as the model reads did with
 * `.session(session)`. No write raises a duplicate of its own: both route
 * writes are upserts on exactly the route's unique key, the brand's route
 * mode, the program's countries, the claim, the put-back and the hold are
 * set by id, and the attach's manual program has a new id and an
 * `offer_id` made from it. A store error is not caught, so the
 * session-form caller hands on the store's own error, as before the move.
 */

/** A route's unique key: its brand, its integration (offer) and its country. */
export type BrandRouteKey = {
  brandId: Types.ObjectId;
  programId: Types.ObjectId;
  /** The country as the service trimmed it; matched exactly. */
  country: string;
};

/** What a route save sets on the route. */
export type BrandRouteSettings = { priority: number; enabled: boolean };

/** A brand route as stored: plain, every stored field, each value as stored. */
export type StoredBrandRouteRow = BrandRoute & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** A brand's route mode as stored: its id, and `route_mode` when it has one. */
export type BrandRouteModeRow = {
  _id: Types.ObjectId;
  route_mode?: Brand['route_mode'];
};

/** A live program's id and its legacy comma-separated countries, as stored. */
export type LiveProgramCountriesRow = {
  _id: Types.ObjectId;
  countries?: string;
};

/** An enabled route's id and its country, as stored. */
export type EnabledRouteCountryRow = { _id: Types.ObjectId; country?: string };

/** What the offer's country mirror writes on the program. */
export type ProgramCountriesMirror = {
  /** The countries joined with ", " (empty when no route is enabled). */
  countries: string;
  /** Their ISO-2 tokens, as `countriesToIso2Tokens` gives them. */
  countries_iso: string[];
};

/** A live brand as stored (Part 10): plain, every stored field, each value as stored. */
export type LiveBrandRow = Brand & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** A program (offer) as stored: plain, every stored field, each value as stored. */
export type StoredProgramRow = Offer & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** A manual program as the attach builds it, with the id it chose. */
export type NewProgramRow = Offer & { _id: Types.ObjectId };

/** Which candidate an attach claims for which brand (#6464 Part 10). */
export type ProgramClaim = {
  programId: Types.ObjectId;
  /** The provider the admin picked; the candidate must have it. */
  source: Offer['source'];
  brandId: Types.ObjectId;
  /**
   * True when the attach saves a "Partner allows cashback" answer: then only
   * a candidate with no stored answer (null or none) is claimed (#3112).
   */
  onlyWithoutCashbackAnswer: boolean;
};

/** What a put-back writes: the fields as the attach read them, and those it read as absent. */
export type ProgramRestore = {
  set: Record<string, unknown>;
  unset: readonly string[];
};

export abstract class BrandRoutesPort {
  /**
   * Whether a program (offer) with this id belongs to this brand, read
   * outside any run. False for a program of another brand and for an id no
   * program has.
   */
  abstract isProgramOfBrand(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
  ): Promise<boolean>;

  /**
   * Sets `settings` on the route with this key and answers the route as
   * stored after the write (with its new `updatedAt`). When no route has the
   * key, stores one with the key and the settings, stamped with the write
   * time. Other routes are not touched, including one that shares two of
   * the key's three fields. Concurrent saves of one new key store one route.
   * In the run when a token is given; outside any run when null.
   */
  abstract upsertRoute(
    key: BrandRouteKey,
    settings: BrandRouteSettings,
    tx: TransactionToken | null,
  ): Promise<StoredBrandRouteRow | null>;

  /**
   * Puts the brand with this id in route-priority mode (`route_mode`
   * `route-priority`, with its new `updatedAt`), so its routes decide which
   * integration a country opens. Nothing is written, and nothing is stored,
   * when no brand has the id. In the run when a token is given; outside any
   * run when null.
   */
  abstract setRoutePriorityMode(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * The brand with this id, with its route mode only (`_id` and
   * `route_mode`; no other field). Null when no brand has the id. In the
   * run when a token is given (it sees a mode the run wrote); outside any
   * run when null.
   */
  abstract findRouteModeOfBrand(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<BrandRouteModeRow | null>;

  /**
   * The brand's live programs, each with `_id` and `countries` only, in no
   * promised order. Live: `disabled` stored as false, a `status` that is
   * neither `pending_review` nor `rejected` (or none), and a
   * `partner_availability` other than `unavailable` (or none). Programs of
   * other brands are never listed. In the run when a token is given;
   * outside any run when null.
   */
  abstract listLiveProgramCountries(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<LiveProgramCountriesRow[]>;

  /**
   * Stores a route with this key and these settings, stamped with the write
   * time, when no route has the key. A route that has the key keeps its
   * settings and its other fields; only its `updatedAt` becomes the write
   * time. Other routes are not touched. Concurrent calls for one new key
   * store one route. In the run when a token is given; outside any run when
   * null.
   */
  abstract addRouteIfMissing(
    key: BrandRouteKey,
    settings: BrandRouteSettings,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * The enabled routes of this brand and program (any country), each with
   * `_id` and `country` only, in no promised order. A disabled route, and a
   * route of another brand or program, is never listed. In the run when a
   * token is given (it sees routes the run wrote); outside any run when
   * null.
   */
  abstract listEnabledRouteCountries(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<EnabledRouteCountryRow[]>;

  /**
   * Sets `countries` and `countries_iso` (and a new `updatedAt`) on the
   * program with this id when it belongs to this brand; its other fields
   * are kept. Nothing is written, and nothing is stored, for a program of
   * another brand or an id no program has. In the run when a token is
   * given; outside any run when null.
   */
  abstract mirrorProgramCountries(
    brandId: Types.ObjectId,
    programId: Types.ObjectId,
    mirror: ProgramCountriesMirror,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * #6464 Part 10: the brand with this id while it is not disabled
   * (`disabled` stored as false), every stored field. Null for a disabled
   * brand, a brand with no stored `disabled`, and an id no brand has. In the
   * run when a token is given (it sees a brand the run wrote); outside any
   * run when null.
   */
  abstract findLiveBrand(
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<LiveBrandRow | null>;

  /**
   * #6464 Part 10: stores `program` as a new program (offer) with its own
   * id, cast and validated as the offer schema does, stamped with the write
   * time and `__v` 0, and answers it as stored. A program the schema refuses
   * (a missing required field) rejects and stores nothing. In the run when a
   * token is given; outside any run when null.
   */
  abstract createProgram(
    program: NewProgramRow,
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow>;

  /**
   * #6464 Part 10: the program with this id when its `source` is `source`,
   * every stored field. Null for a program of another source and an id no
   * program has. In the run when a token is given; outside any run when
   * null.
   */
  abstract findProgramOfSource(
    programId: Types.ObjectId,
    source: Offer['source'],
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow | null>;

  /**
   * #6464 Part 10: sets `set` (cast and validated as the offer schema does,
   * with a new `updatedAt`) on the program the claim names, only while it
   * is claimable: its source is the claim's, it is not a manual program
   * (`sync_mode` other than `manual`, or none), not `unavailable` (or no
   * availability stored), it is in no brand (`brand_id` null or none) or in
   * the claim's brand, and, when `onlyWithoutCashbackAnswer`, it has no
   * stored "Partner allows cashback" answer (null or none). Answers the
   * program as stored after the write; null, writing nothing, when it is
   * not claimable or no program has the id. In the run when a token is
   * given; outside any run when null.
   */
  abstract claimProgram(
    claim: ProgramClaim,
    set: Record<string, unknown>,
    tx: TransactionToken | null,
  ): Promise<StoredProgramRow | null>;

  /**
   * #6464 Part 10: puts back the program an attach without a run claimed
   * (#5549 review), only while it is exactly as that attach left it: in
   * `brandId`, `approved`, not disabled, with the `updatedAt` the claim
   * answered. Sets `restore.set`, removes `restore.unset`, and stamps a new
   * `updatedAt`. True when it matched that program; false, writing nothing,
   * when another writer changed it meanwhile. Always outside any run: only
   * the attach without one puts back.
   */
  abstract restoreClaimedProgram(
    programId: Types.ObjectId,
    brandId: Types.ObjectId,
    claimedUpdatedAt: unknown,
    restore: ProgramRestore,
  ): Promise<boolean>;

  /**
   * #6464 Part 10 (#5549): the ids of those `rows` whose Involve duplicate
   * row (another row of the same campaign: the synced `involve` row and a
   * legacy row with no source) is in a brand other than `brandId`. Read only,
   * outside any run. Empty when none is, and when no row is an Involve row.
   */
  abstract programsSplitFromInvolveDuplicate(
    rows: readonly InvolveRow[],
    brandId: Types.ObjectId,
  ): Promise<Set<string>>;

  /**
   * #6464 Part 10 (#5549): holds the Involve duplicate rows of `rows` for
   * `brandId`: a write on each duplicate that matches only while it is in no
   * brand (null or none) or in `brandId`, and changes only its `updatedAt`.
   * True when every duplicate was held (and when there is none); false at
   * the first duplicate in another brand, which is not written. In the run
   * when a token is given; outside any run when null.
   */
  abstract holdInvolveDuplicates(
    rows: readonly InvolveRow[],
    brandId: Types.ObjectId,
    tx: TransactionToken | null,
  ): Promise<boolean>;
}
