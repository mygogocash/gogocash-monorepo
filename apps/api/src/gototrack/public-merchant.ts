import type { LeanMerchant } from './gototrack.service';

export interface PublicMerchant {
  merchant_id?: string;
  merchant_name?: string;
  brand_id?: string;
  brand_slug?: string;
  android_packages?: string[];
  domains?: string[];
  cashback_rate?: string;
  affiliate_network?: string;
  supported_platforms?: string[];
  enabled?: boolean;
}

/**
 * Client-facing merchant shape.
 *
 * An ALLOWLIST, not a denylist: the client needs the detection signals
 * (packages, domains) and display fields, but `offer_id` /
 * `network_merchant_id` are our affiliate-network identifiers and
 * `confidence_threshold` is our detection tuning — neither has a client use
 * now that the server derives the mint identity itself (see
 * `GototrackService.resolveMintIdentity`). Allowlisting means a field added to
 * the schema later is not silently published.
 */
export function toPublicMerchant(merchant: LeanMerchant): PublicMerchant {
  return {
    merchant_id: merchant.merchant_id,
    merchant_name: merchant.merchant_name,
    brand_id: merchant.brand_id,
    brand_slug: merchant.brand_slug,
    android_packages: merchant.android_packages,
    domains: merchant.domains,
    cashback_rate: merchant.cashback_rate,
    affiliate_network: merchant.affiliate_network,
    supported_platforms: merchant.supported_platforms,
    enabled: merchant.enabled,
  };
}
