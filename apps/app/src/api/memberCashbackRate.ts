import {
  formatMerchantCashback,
  type ProductTypeCashbackRow,
} from "@mobile/api/offerCashbackFormat";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";

/** The member-rate fields of an offer. The partner's `commissions` are not one. */
export type MemberCashbackFields = {
  readonly commission_store?: unknown;
  readonly product_type?: readonly ProductTypeCashbackRow[] | null;
};

/**
 * #3129 — the one rule for a member rate shown in the app (founder decision,
 * 2026-10-21). The shop page (legacy and v2 bodies, the drawn brand page) and
 * the GoGoLink result read it, so they always agree.
 *
 * - `formatMerchantCashback` picks the headline from the member fields only:
 *   commission_store, then product-type rows (the highest % row, otherwise
 *   the highest THB/USD fixed amount), cut to 2 decimals (#3106).
 * - `resolveListRate` keeps a real rate or nothing: never "0%" or "—".
 *
 * Only the member fields are passed on, whatever the caller holds, so the
 * partner's raw rate is never shown as the member's. Null when the offer has
 * no member rate: the caller shows "Earn cashback" with no figure.
 */
export function memberCashbackRate(offer: MemberCashbackFields): string | null {
  return resolveListRate(
    formatMerchantCashback({
      commission_store: offer.commission_store,
      product_type: offer.product_type,
    }),
  );
}
