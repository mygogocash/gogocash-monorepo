import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type { BrandRoute } from './schemas/brand-route.schema';

/**
 * The brand route write path's port (Neon move, #6464 Part 8): the admin's
 * route save (`BrandService.upsertRoute`, its legacy and its fenced branch)
 * and the route writes of an integration attach
 * (`writeRoutesInSession`, `upsertRouteInSession`).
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
 * null (the legacy branch). Neither write raises a duplicate of its own:
 * the route write is an upsert on exactly the route's unique key, and the
 * brand's route mode is set by id. A store error is not caught, so the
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
}
