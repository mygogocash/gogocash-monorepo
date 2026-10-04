/**
 * The two indexes MongoPayoutShadowHistogramStore.ensureIndexes builds on the
 * payout shadow histogram (#2065), as constants, so the code-vs-live index
 * diff (#3044) and the D1 schema work read them without executing the store.
 * Both keep Mongo's default names (`expiresAt_1`, `day_1_field_1_reason_1`).
 */
import { PAYOUT_SHADOW_COLLECTION } from './payout-shadow-histogram.store';

/** Each document carries its own `expiresAt`, so it expires at that time. */
export const PAYOUT_SHADOW_TTL_INDEX = {
  collection: PAYOUT_SHADOW_COLLECTION,
  key: { expiresAt: 1 },
  expireAfterSeconds: 0,
} as const;

/** Serves the `day` range match of scripts/audit-payout-validation-shadow.ts. */
export const PAYOUT_SHADOW_DAY_FIELD_REASON_INDEX = {
  collection: PAYOUT_SHADOW_COLLECTION,
  key: { day: 1, field: 1, reason: 1 },
} as const;
