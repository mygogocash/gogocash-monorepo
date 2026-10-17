import type { Offer } from "@/types/api";
import {
  applyThirtyPercentFee,
  DEFAULT_PLATFORM_FEE_PERCENT,
  reversePlatformFee,
} from "@/lib/commissionFee";

/**
 * Universal-link host the app claims (`associatedDomains` / `intentFilters`,
 * apps/app/app.config.js). Mirrors `APP_LINK_ORIGIN` in
 * apps/api/src/admin/commission-management/commission-partner.util.ts — the two
 * builders must stay byte-identical (#517/#518).
 */
const APP_LINK_ORIGIN = "https://app.gogocash.co";

function parseCommissionPercentString(s: unknown): number | null {
  if (s == null) return null;
  const str = typeof s === "string" ? s : String(s);
  const m = str.trim().match(/([\d.]+)\s*%/);
  if (!m) return null;
  const parsed = parseFloat(m[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function collectPercentsFromPartnerRates(commissions: unknown[]): number[] {
  const percents: number[] = [];
  for (const row of commissions) {
    if (row != null && typeof row === "object" && !Array.isArray(row)) {
      for (const value of Object.values(row as Record<string, unknown>)) {
        const percent = parseCommissionPercentString(value);
        if (percent != null) percents.push(percent);
      }
    } else {
      const percent = parseCommissionPercentString(row);
      if (percent != null) percents.push(percent);
    }
  }
  return percents;
}

/** Min / max % across partner rate strings or Involve-style commission rows. */
export function formatPartnerRatesMinMax(
  offer: Pick<Offer, "commissions"> | null,
): string {
  const percents = collectPercentsFromPartnerRates(offer?.commissions ?? []);
  if (percents.length === 0) return "—";
  const min = Math.min(...percents);
  const max = Math.max(...percents);
  if (min === max) return `${min}%`;
  return `Min ${min}% · Max ${max}%`;
}

/** Best partner % from commission data. */
export function bestPercentFromPartnerRates(commissions: unknown[]): number {
  let max = 0;
  for (const c of commissions) {
    if (c != null && typeof c === "object") {
      // Involve Asia format: { "Commission": "2.80%", ... }
      for (const val of Object.values(c as Record<string, unknown>)) {
        const p = parseCommissionPercentString(val);
        if (p != null && p > max) max = p;
      }
    } else {
      const p = parseCommissionPercentString(c);
      if (p != null && p > max) max = p;
    }
  }
  return max;
}

/**
 * Raw partner % for `bestRate=`. Prefer operator-set `commission_store`
 * (reversed through the platform fee) over partner-feed `commissions[]`.
 * Fall back to the feed only when no store rate is set.
 */
export function resolveAppDeeplinkBestRatePercent(input: {
  commissions?: unknown[] | null;
  commissionStore?: number | null;
  feePercent?: number;
}): number {
  const store = Number(input.commissionStore);
  if (Number.isFinite(store) && store > 0) {
    return reversePlatformFee(
      store,
      input.feePercent ?? DEFAULT_PLATFORM_FEE_PERCENT,
    );
  }
  const fromPartner = bestPercentFromPartnerRates(input.commissions ?? []);
  return fromPartner > 0 ? Math.round(fromPartner * 100) / 100 : 0;
}

type OfferCashbackFields = Pick<Offer, "commission_store" | "commissions">;

/** Customer-facing cashback label derived from offer commission fields. */
export function formatOfferCashbackLabel(
  offer: OfferCashbackFields | null | undefined,
): string {
  if (!offer) return "";

  const store = offer.commission_store;
  if (typeof store === "number" && Number.isFinite(store) && store > 0) {
    return `${store}%`;
  }
  if (store != null && String(store).trim()) {
    const trimmed = String(store).trim();
    const asNum = Number(trimmed.replace(/%/g, ""));
    if (Number.isFinite(asNum) && asNum <= 0) {
      // Treat zero as unset — fall through to partner rates.
    } else {
      return trimmed.includes("%") ? trimmed : `${trimmed}%`;
    }
  }

  const percents = collectPercentsFromPartnerRates(offer.commissions ?? []);
  if (percents.length === 0) return "";

  const max = Math.max(...percents);
  const min = Math.min(...percents);
  const userFacingMax = applyThirtyPercentFee(max);
  if (min !== max) return `${userFacingMax}%`;
  return `${userFacingMax}%`;
}

/** Strip verbose prefixes from labels shown on compact brand cards. */
export function compactCustomerCashbackLabel(
  label: string | null | undefined,
): string {
  const trimmed = String(label ?? "").trim();
  if (!trimmed) {
    return "";
  }

  return trimmed.replace(/^up to\s+/i, "");
}

/** Saved top-brand cashback, or offer-derived label when saved is blank. */
export function resolveTopBrandCashbackLabel(
  offer: OfferCashbackFields | null | undefined,
  savedCashback?: string | null,
): string {
  const saved = compactCustomerCashbackLabel(savedCashback);
  if (saved) return saved;
  return compactCustomerCashbackLabel(formatOfferCashbackLabel(offer));
}

/**
 * Partner-style suggested app tracking-link URL (aligned with mock `/admin/commission-management/brands` `appDeeplink` fallback).
 * `adminCommissionStore` is the value from the edit form when present so preview updates as admins edit Commission (%).
 * `feePercent` reverses store → raw for `bestRate=` (Fee Structure; 30 fallback).
 */
export function buildSuggestedAppDeeplink(
  offer: Pick<
    Offer,
    "_id" | "lookup_value" | "currency" | "commissions" | "commission_store"
  >,
  affiliateNetworkId: string,
  adminCommissionStore: number | null | undefined,
  /** Advertiser / market (`global` omits `store` query param). */
  storeId: string,
  feePercent: number = DEFAULT_PLATFORM_FEE_PERCENT,
): string {
  const rate = resolveAppDeeplinkBestRatePercent({
    commissions: offer.commissions ?? [],
    commissionStore: adminCommissionStore ?? offer.commission_store,
    feePercent,
  });
  // Kept in lockstep with apps/api/.../commission-partner.util.ts (#517/#518).
  // `app.gogocash.co/shop/:offerId` is the host+route pair the app actually
  // claims and serves; the previous `gogocash.app/open/offer/:lookup` matched
  // neither, so every link this surface generated was dead. Keyed on `_id`
  // because `lookup_value` is operator-supplied and production holds offers
  // carrying the tracking model (`cps`), collapsing every CPS offer onto one URL.
  const safeOfferId = encodeURIComponent(offer._id);
  const net = affiliateNetworkId.trim() || "involve_asia";
  const q = new URLSearchParams();
  q.set("bestRate", String(rate));
  q.set("currency", offer.currency || "THB");
  q.set("affNetwork", net);
  const sid = storeId.trim();
  if (sid && sid !== "global") {
    q.set("store", sid);
  }
  return `${APP_LINK_ORIGIN}/shop/${safeOfferId}?${q.toString()}`;
}
