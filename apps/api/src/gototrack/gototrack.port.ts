import type { Types } from 'mongoose';

import type { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';

import type { LiveCatalogOffer } from './public-merchant';

/**
 * GoGoTrack's port of the data-access layer (#6398 Part 6). Merchant
 * catalogue rows, detection and activation events, screenshot jobs, member
 * settings and live-offer reads for the customer catalogue go through it.
 * `MongoGototrackAdapter` is the MongoDB side; every adapter runs the shared
 * contract in `gototrack.port.contract.ts`.
 *
 * Involve minting and analytics stay in `GototrackService`. A store read or
 * write that fails throws; the service decides what that means to its caller.
 */

export type LeanMerchant = {
  merchant_id: string;
  brand_id?: string;
  brand_slug: string;
  merchant_name: string;
  android_packages?: string[];
  domains?: string[];
  offer_id: number;
  network_merchant_id: number;
  cashback_rate?: string;
  affiliate_network?: string;
  supported_platforms?: string[];
  enabled?: boolean;
  confidence_threshold?: number;
};

export abstract class GototrackPort {
  /**
   * Every enabled merchant row, lean, in store order. Throws when the store
   * cannot be read.
   */
  abstract listEnabledMerchants(): Promise<LeanMerchant[]>;

  /**
   * Live catalogue offers for one customer market filter. The filter is
   * exactly `customerLiveOfferFilter` built by the service. Throws when the
   * store cannot be read.
   */
  abstract readLiveCatalogOffers(
    liveFilter: Record<string, unknown>,
  ): Promise<LiveCatalogOffer[]>;

  /**
   * The member's settings row, lean, or null when they have none. Throws when
   * the store cannot be read.
   */
  abstract readUserSettings(
    userId: string,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Appends one detection event exactly as given. Returns the stored row as
   * the driver returned it from `create`. A duplicate `_id` raises the
   * server's duplicate-key error.
   */
  abstract insertDetectionEvent(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;

  /**
   * One activation row for this member and detection event id, lean, or null.
   * Throws when the store cannot be read.
   */
  abstract findActivationByUserAndDetection(
    userId: string,
    detectionEventIdHex: string,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Appends one activation row exactly as given. Returns the stored row as the
   * driver returned it from `create`. A duplicate on the unique
   * (user, detection_event) index raises the server's duplicate-key error.
   */
  abstract insertActivationEvent(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;

  /**
   * Patches the deeplink on one activation after a reservation mint. Answers
   * the row after the update, or null when no row matched. Throws when the
   * write fails.
   */
  abstract patchActivationDeeplink(
    activationId: Types.ObjectId,
    deeplink: string,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Deletes one activation row by id. Throws when the write fails.
   */
  abstract deleteActivationById(id: Types.ObjectId): Promise<void>;

  /**
   * One enabled merchant for mint identity, lean, or null. Throws when the
   * store cannot be read.
   */
  abstract findEnabledMerchant(
    merchantId: string,
  ): Promise<LeanMerchant | null>;

  /**
   * One matched detection row for activation evidence, lean, or null. The
   * filter is built by the service. Throws when the store cannot be read.
   */
  abstract findMatchedDetection(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Up to fifty detection rows for one member, newest `observed_at` first,
   * lean. Empty when they have none. Throws when the store cannot be read.
   */
  abstract listMemberDetections(
    userId: string,
  ): Promise<Record<string, unknown>[]>;

  /**
   * Up to fifty activation rows for one member, newest `createdAt` first,
   * lean. Empty when they have none. Throws when the store cannot be read.
   */
  abstract listMemberActivations(
    userId: string,
  ): Promise<Record<string, unknown>[]>;

  /**
   * Appends one screenshot job exactly as given. Returns the stored row as the
   * driver returned it from `create`.
   */
  abstract insertScreenshotJob(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;

  /**
   * One screenshot job that is still valid for this member and id, lean, or
   * null. Throws when the store cannot be read.
   */
  abstract findActiveScreenshotJob(
    jobId: Types.ObjectId,
    userId: string,
    now: Date,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Upserts this member's settings with the boolean patch the service built.
   * Returns the row after the write, lean. Throws when the write fails.
   */
  abstract upsertUserSettings(
    userId: string,
    update: Record<string, boolean>,
  ): Promise<Record<string, unknown>>;

  /**
   * The offer-module reader the shared Involve cashback guard uses - same
   * three reads as `OfferCashbackAllowedPort` defines them. Building it reads
   * nothing.
   */
  abstract offerCashbackAllowedReads(): OfferCashbackAllowedPort;
}
