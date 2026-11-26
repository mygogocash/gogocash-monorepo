import type { Types } from 'mongoose';

import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';

/** Rows that spend Involve mint quota. Xtra clicks are not mints. */
export const INVOLVE_MINT_QUOTA_MATCH = {
  source: { $ne: XTRA_CLICK_SOURCE },
} as const;

/**
 * The Involve mint quota reads (#2258), as a port of the data-access layer
 * (#6398 Part 3). `InvolveMintQuotaService` classifies usage through it; the
 * `Deeplink` collection belongs to the Involve module and is injected only
 * here. `MongoInvolveMintQuotaAdapter` is the MongoDB side. Every adapter runs
 * `involve-mint-quota.port.contract.ts`.
 */

/** One mint in the rolling window: the member who spent quota. */
export type InvolveMintQuotaWindowRow = {
  user_id: unknown;
};

/** One member's distinct brand count, as the tier classifier reads it. */
export type InvolveMintQuotaBrandCountRow = {
  _id: Types.ObjectId;
  n: number;
};

export abstract class InvolveMintQuotaPort {
  /** Mints since `since` that count toward quota (not Xtra clicks). */
  abstract listWindowMints(since: Date): Promise<InvolveMintQuotaWindowRow[]>;

  /** Every member's distinct `merchant_id` count under `INVOLVE_MINT_QUOTA_MATCH`. */
  abstract aggregateBrandCountsPerMember(): Promise<
    InvolveMintQuotaBrandCountRow[]
  >;

  /** Distinct `merchant_id` values for one member's quota-counted mints. */
  abstract distinctMerchantsForMember(userId: string): Promise<unknown[]>;
}
