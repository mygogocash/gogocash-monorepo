import { cutMoney2 } from "@gogocash/contracts";
import {
  applyPlatformFee,
  DEFAULT_PLATFORM_FEE_PERCENT,
} from "@/lib/commissionFee";
import { bestPercentFromPartnerRates } from "@/lib/offerDeeplink";

/** Raw partner % → form fields for the auto "apply platform fee" mode. */
export function commissionFieldsFromPartnerRaw(
  rawPercent: number,
  feePercent: number = DEFAULT_PLATFORM_FEE_PERCENT,
): {
  commissionRaw: string;
  commission_store: number;
} | null {
  if (!Number.isFinite(rawPercent) || rawPercent <= 0) return null;
  // #3106: a shown rate is cut to 2 decimals, never rounded.
  const raw = cutMoney2(rawPercent);
  return {
    commissionRaw: String(raw),
    commission_store: applyPlatformFee(raw, feePercent),
  };
}

/** Best raw partner % from stored commission rows (no live API). */
export function bestPartnerRawFromCommissions(commissions: unknown[]): number {
  return bestPercentFromPartnerRates(commissions);
}
