import { formatMerchantCashback } from "@mobile/api/offerCashbackFormat";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";

/**
 * #3129 — the rate the GoGoLink result shows for a matched offer: the member
 * rate the shop page shows for the same offer, through the shop page's own
 * helpers rather than a rule of its own.
 *
 * - `formatMerchantCashback` is the shop page's headline rule
 *   (`mapMerchantOfferToShopDetail`): commission_store, then product-type
 *   rows (the highest % row, otherwise the highest THB/USD fixed amount),
 *   cut to 2 decimals (#3106).
 * - `resolveListRate` is the v2 shop page's and shop list's "a real rate, or
 *   nothing" (`resolveShopV2HeadlineRate`): never "0%" or "—".
 *
 * Only the member fields are passed. The shop page falls back to the
 * partner's `commissions` text when an offer has no member rate; the result
 * never does, so a partner's raw rate is never shown as the member's.
 * Null when the offer has no member rate: the result then shows no figure.
 */
export function goLinkCashbackLabel(offer: GoLinkOfferLike): string | null {
  return resolveListRate(
    formatMerchantCashback({
      commission_store: offer.commission_store,
      product_type: offer.product_type,
    }),
  );
}
