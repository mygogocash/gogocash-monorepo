import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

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
 * countries, written onto the program).
 * `MongoBrandRoutesAdapter` is the MongoDB side; every adapter runs
 * `brand-routes.port.contract.ts`.
 *
 * `BrandService` keeps every decision: the admin's scope, the trimmed
 * country, the 400 for a blank one, the 404 for an integration of another
 * brand, the legacy-coverage backfill and the offer's country mirror (both
 * still on the models until #6464 Part 9), the activity rows and the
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
 * null (the legacy branch). So does each Part 9 read: in a run it sees the
 * run's own writes, as the model reads did with `.session(session)`. No
 * write raises a duplicate of its own: both route writes are upserts on
 * exactly the route's unique key, and the brand's route mode and the
 * program's countries are set by id. A store error is not caught, so the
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
}
