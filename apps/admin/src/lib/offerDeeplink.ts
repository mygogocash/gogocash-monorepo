import type { Offer } from "@/types/api";
import { memberCashbackRate } from "@/lib/memberCashbackRate";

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

/**
 * The partner's one percent (#5466): the value when every percent in the
 * partner's terms is the same, otherwise null (tiers, a range such as
 * "2% - 8%", or no percent at all). Amounts are not percents and are skipped.
 */
export function singlePartnerPercent(commissions: unknown[]): number | null {
  const values = commissions.flatMap((row) =>
    row != null && typeof row === "object" && !Array.isArray(row)
      ? Object.values(row as Record<string, unknown>)
      : [row],
  );
  const percents: number[] = [];
  for (const value of values) {
    if (value == null) continue;
    const found = String(value).match(/[\d.]+\s*%/g) ?? [];
    // A range names two percents in one value: not the partner's one rate.
    if (found.length > 1) return null;
    const percent = parseCommissionPercentString(found[0]);
    if (percent != null) percents.push(percent);
  }
  const first = percents[0];
  if (first === undefined || !(first > 0)) return null;
  return percents.every((percent) => percent === first) ? first : null;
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

type OfferCashbackFields = Partial<
  Pick<Offer, "commission_store" | "product_type">
>;

/**
 * Customer-facing cashback label for the admin's rail previews: the member
 * rate only, exactly as the API's `resolveOfferCashbackLabel` sends it to the
 * app (#3129, founder decision 2026-10-21). '' when the offer has no member
 * rate, which members see as "Earn cashback". The partner's `commissions` are
 * never read, so the preview is never the partner's rate or 70% of it.
 */
export function formatOfferCashbackLabel(
  offer: OfferCashbackFields | null | undefined,
): string {
  if (!offer) return "";
  return memberCashbackRate(offer) ?? "";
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
 * `adminCommissionStore` is accepted for call-site lockstep with older callers;
 * it is not embedded in the URL — the app reads cashback from `commission_store`.
 */
export function buildSuggestedAppDeeplink(
  offer: Pick<
    Offer,
    "_id" | "lookup_value" | "currency" | "commissions" | "commission_store"
  >,
  affiliateNetworkId: string,
  _adminCommissionStore: number | null | undefined,
  /** Advertiser / market (`global` omits `store` query param). */
  storeId: string,
): string {
  // Kept in lockstep with apps/api/.../commission-partner.util.ts (#517/#518).
  // `app.gogocash.co/shop/:offerId` is the host+route pair the app actually
  // claims and serves; the previous `gogocash.app/open/offer/:lookup` matched
  // neither, so every link this surface generated was dead. Keyed on `_id`
  // because `lookup_value` is operator-supplied and production holds offers
  // carrying the tracking model (`cps`), collapsing every CPS offer onto one URL.
  //
  // No `bestRate=` — unused by the customer app (display uses commission_store).
  const safeOfferId = encodeURIComponent(offer._id);
  const net = affiliateNetworkId.trim() || "involve_asia";
  const q = new URLSearchParams();
  q.set("currency", offer.currency || "THB");
  q.set("affNetwork", net);
  const sid = storeId.trim();
  if (sid && sid !== "global") {
    q.set("store", sid);
  }
  return `${APP_LINK_ORIGIN}/shop/${safeOfferId}?${q.toString()}`;
}
