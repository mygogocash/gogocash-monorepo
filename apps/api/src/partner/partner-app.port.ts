import type { Types } from 'mongoose';

import type { PartnerApp } from './schemas/partner-app.schema';

/**
 * The partner registry's port of the data-access layer (Neon move, S1.5,
 * #6395). `PartnerRegistryService` reads and writes `partner_apps` through
 * it, except for the load, change and save of `update`, which stays on the
 * model (see the note on `PartnerRegistryService.update`).
 * `MongoPartnerAppAdapter` is the MongoDB side, and every adapter runs the
 * shared contract in `partner-app.port.contract.ts`.
 *
 * Rows come back as stored, unchecked: the service re-canonicalizes each one.
 */
export type StoredPartnerApp = PartnerApp & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A whole app to write. The store adds `_id` and the time stamps. */
export type PartnerAppRow = Pick<
  PartnerApp,
  | 'partner_key'
  | 'display_name'
  | 'status'
  | 'identity'
  | 'auth_mode'
  | 'actions'
  | 'chain_config'
  | 'ingest_limits'
  | 'deeplink_key'
  | 'daily_point_cap'
  | 'config_revision'
>;

/** The fields the MiniPay seed owns and overwrites. */
export type PartnerAppSeedFields = Pick<
  PartnerApp,
  'status' | 'identity' | 'auth_mode' | 'actions' | 'deeplink_key'
>;

export abstract class PartnerAppPort {
  /** Every app, sorted by `partner_key` from A to Z. */
  abstract list(): Promise<StoredPartnerApp[]>;

  /** The app with this exact `partner_key`, or null. */
  abstract findByKey(partnerKey: string): Promise<StoredPartnerApp | null>;

  /**
   * Adds one app and returns it as stored, with the schema's defaults. A
   * `partner_key` already stored is a failure (the old code let the store's
   * error escape; the service checks first and throws a conflict).
   */
  abstract insert(row: PartnerAppRow): Promise<StoredPartnerApp>;

  /**
   * Overwrites the seed-owned fields of the app with this exact `partner_key`
   * (and the time stamp) and leaves every other field. Returns the app as
   * stored after the write, or null when there is none.
   */
  abstract overwriteSeedFields(
    partnerKey: string,
    fields: PartnerAppSeedFields,
  ): Promise<StoredPartnerApp | null>;
}
