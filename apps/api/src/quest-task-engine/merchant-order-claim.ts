import { createHash } from 'node:crypto';

import {
  canonicalConversionAddress,
  type CanonicalConversionAddress,
  canonicalConversionIdentity,
} from './conversion-provider-identity';

export const MERCHANT_ORDER_CLAIMS_COLLECTION =
  'conversion_merchant_order_claims';
export const CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG =
  'CONVERSION_MERCHANT_ORDER_CLAIMS_READY';

export type MerchantOrderClaim = {
  claimId: string;
  canonicalIdentity: string;
  merchantId: number;
  normalizedOrderId: string;
};

export function isConversionMerchantOrderClaimsReady(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] === 'true';
}

/**
 * Derive a provider-independent merchant-order fence.
 *
 * `adv_sub2` is the advertiser order id on ordinary affiliate conversions.
 * Synthetic rewards reuse that field for a human label, so they must never
 * enter this namespace. The raw order is already stored on the conversion;
 * hashing keeps it out of duplicate-key diagnostics and collection indexes.
 */
export function merchantOrderClaim(
  conversion: Record<string, unknown>,
  address: CanonicalConversionAddress = canonicalConversionAddress(conversion),
): MerchantOrderClaim | null {
  if (
    conversion.quest_synthetic_reward === true ||
    (typeof conversion.reward_idempotency_key === 'string' &&
      conversion.reward_idempotency_key.trim()) ||
    (typeof conversion.quest_payout_key === 'string' &&
      conversion.quest_payout_key.trim()) ||
    conversion.offer_name === 'reward_conversion_quest'
  ) {
    return null;
  }

  const merchantId = Number(conversion.merchant_id);
  const normalizedOrderId =
    typeof conversion.adv_sub2 === 'string'
      ? conversion.adv_sub2.normalize('NFKC').trim()
      : '';
  if (
    !Number.isSafeInteger(merchantId) ||
    merchantId <= 0 ||
    !normalizedOrderId
  ) {
    return null;
  }

  const digest = createHash('sha256')
    .update(`v1\0${merchantId}\0${normalizedOrderId}`)
    .digest('hex');
  return {
    claimId: `merchant-order:v1:${digest}`,
    canonicalIdentity: canonicalConversionIdentity(address),
    merchantId,
    normalizedOrderId,
  };
}
