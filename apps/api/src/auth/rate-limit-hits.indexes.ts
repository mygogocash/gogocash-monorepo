/**
 * The `rate_limit_hits` collection and its one index (#2068).
 *
 * MongoRateLimitHitStore.ensureIndexes builds the TTL at boot. It lives here,
 * as a constant, so the code-vs-live index diff (#3044) and the D1 schema work
 * read it without executing the store. The index keeps Mongo's default name
 * (`expiresAt_1`). Each document carries its own `expiresAt`, so the TTL
 * expires it at that time (`expireAfterSeconds: 0`).
 */
export const RATE_LIMIT_HITS_COLLECTION = 'rate_limit_hits';

export const RATE_LIMIT_HITS_TTL_INDEX = {
  collection: RATE_LIMIT_HITS_COLLECTION,
  key: { expiresAt: 1 },
  expireAfterSeconds: 0,
} as const;
