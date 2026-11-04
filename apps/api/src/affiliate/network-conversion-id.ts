import { createHash } from 'node:crypto';

/**
 * #3110: the conversion_id GoGoCash stores for an Optimise or AccessTrade order.
 *
 * Their order ids are strings, so the stored number is derived from them.
 * Before #3110 the mappers used a 31-bit string hash, which could equal an
 * Involve id or another order's hash. `conversion_id_1` is unique in
 * production, so the later order was held as `immutable_attribution_conflict`
 * instead of saved.
 *
 * The id is now 52 bits of SHA-256, placed in [2^52 + 1, 2^53 - 1]. No other
 * writer uses that range: Involve ids, the old 31-bit hashes and the reward
 * ids (`numericRewardConversionId`, at most 2^52) are lower, and the synthetic
 * and admin ids are negative. Every value is a safe JavaScript integer.
 * #3111: Impact ids use the same range; never change this function once an Impact row is stored.
 *
 * Rollback: never revert to the 31-bit mapper, or reset main past #3110, once
 * `db.conversions.countDocuments({ source: { $in: ["optimise", "accesstrade"] },
 * conversion_id: { $gt: 4503599627370496 } })` is greater than 0. Roll forward
 * instead. A revert would have the legacy lifecycle write the 31-bit id onto a
 * stored 52-bit row, which detaches it from its withdrawal, referral and sponsor
 * references, and fails with E11000 when another row holds that 31-bit id.
 */
const NETWORK_ID_FLOOR = 2 ** 52 + 1;
const NETWORK_ID_SPAN = 2 ** 52 - 1;

const LEGACY_PREFIX = { optimise: 'opt', accesstrade: 'act' } as const;

/** Networks whose rows were stored under the 31-bit id before #3110. */
export type LegacyIdNetwork = keyof typeof LEGACY_PREFIX;

/**
 * Networks whose conversion_id is derived from their own order id. #3111:
 * Impact joins with no legacy rows, so it never had a 31-bit id.
 */
export type DerivedIdNetwork = LegacyIdNetwork | 'impact';

export function isDerivedIdNetwork(
  source: unknown,
): source is DerivedIdNetwork {
  return (
    source === 'optimise' || source === 'accesstrade' || source === 'impact'
  );
}

export function isLegacyIdNetwork(source: unknown): source is LegacyIdNetwork {
  return source === 'optimise' || source === 'accesstrade';
}

export function networkConversionId(
  source: DerivedIdNetwork,
  providerConversionId: string,
): number {
  const digest = createHash('sha256')
    .update(JSON.stringify(['v1', source, providerConversionId]), 'utf8')
    .digest('hex');
  return (
    NETWORK_ID_FLOOR +
    (Number.parseInt(digest.slice(0, 13), 16) % NETWORK_ID_SPAN)
  );
}

/**
 * The 31-bit id the mappers stored from 2026-07-25 until #3110. Read only: it
 * finds an order stored under it, so that row keeps its id. Never used for a
 * new row.
 */
export function legacyNetworkConversionId(
  source: LegacyIdNetwork,
  providerConversionId: string,
): number {
  const stringId = `${LEGACY_PREFIX[source]}:${providerConversionId}`;
  let hash = 0;
  for (let i = 0; i < stringId.length; i++) {
    hash = (hash << 5) - hash + stringId.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}
