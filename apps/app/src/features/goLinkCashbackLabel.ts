import { memberCashbackRate } from "@mobile/api/memberCashbackRate";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";

/**
 * #3129 — the rate the GoGoLink result shows for a matched offer: the member
 * rate the shop page shows for the same offer, through the same shared rule
 * (`memberCashbackRate`) rather than a rule of its own.
 *
 * Only the member fields are read (commission_store, then product-type rows,
 * the highest % row, otherwise the highest THB/USD fixed amount, cut to 2
 * decimals), so a partner's raw rate is never shown as the member's. Null when
 * the offer has no member rate: the result then says "Earn cashback" with no
 * figure, as the shop page does.
 */
export function goLinkCashbackLabel(offer: GoLinkOfferLike): string | null {
  return memberCashbackRate(offer);
}
