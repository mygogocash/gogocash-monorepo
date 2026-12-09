import type { AdminRegionRecord } from './admin-geo-scope';

/**
 * AdminScopePort: the admin regions (`admin_regions`) and the stored scope of
 * the admin a request names (`useradmins`), behind the data-access layer
 * (#6402 Part 18b). `AdminScopeService` reads and writes them only through
 * it. `MongoAdminScopeAdapter` is the MongoDB side, and every adapter runs
 * `admin-scope.port.contract.ts`.
 *
 * Each method is one call the service sent before the move, call for call.
 * Who sees which markets (the region fallback, the head-office answer for a
 * request with no admin, the scope rules) is decided by the service and is
 * not changed here.
 *
 * Rows are plain objects (no document methods), as stored: no schema default
 * is filled in and no value is cast, an id stays the store's id (an ObjectId
 * on MongoDB) and a date a date.
 *
 * Every call reads the store: nothing is kept between calls.
 *
 * Failures: a store failure rejects with the store's own error. No read
 * answers null or an empty list for a store that is down, and no method logs.
 */

/** A region row as stored, with the fields the service reads. */
export type AdminRegionRow = Readonly<{
  _id?: unknown;
  slug: string;
  label: string;
  countryCodes: string[];
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
}>;

/**
 * An admin account as stored, without its password hash: every other stored
 * field, a field the row lacks left absent. The service reads `scope`.
 */
export type AdminScopeAccountRow = Readonly<
  Record<string, unknown> & { _id: unknown; scope?: unknown }
>;

export abstract class AdminScopePort {
  /**
   * The boot seed: adds `region` under its slug when no stored row holds that
   * slug. A stored row of that slug keeps its label and country list; no
   * other row changes.
   */
  abstract seedRegion(region: AdminRegionRecord): Promise<void>;

  /** Every region row, as stored, by slug ascending; empty for no rows. */
  abstract listRegions(): Promise<AdminRegionRow[]>;

  /**
   * The admin account of `id` (the text a token carried), as stored and
   * without its password hash, or null when no account has that id. A value
   * that is not an id's text rejects with the store's cast error.
   */
  abstract findStoredAdmin(id: string): Promise<AdminScopeAccountRow | null>;
}
