type CommissionRow = Record<string, unknown> | string | number | null;

/**
 * The universal-link host the app actually claims (`associatedDomains` and
 * `intentFilters`, apps/app/app.config.js). Staging is `app-staging.gogocash.co`;
 * this surface emits the production origin because the value is persisted onto
 * `Offer.app_deeplink` and shared with partners.
 */
// Not exported: the admin twin (apps/admin/src/lib/offerDeeplink.ts) keeps its
// own copy because the two apps do not share a module boundary, and knip fails
// the build on an export nothing imports.
const APP_LINK_ORIGIN = 'https://app.gogocash.co';

/** Same 30% fallback as admin `DEFAULT_PLATFORM_FEE_PERCENT` / bulk attach. */
export const DEFAULT_APP_DEEPLINK_FEE_PERCENT = 30;

const round2 = (n: number): number => Math.round(n * 100) / 100;

function netFactorForFee(feePercent: number): number {
  const fee =
    Number.isFinite(feePercent) && feePercent >= 0 && feePercent < 100
      ? feePercent
      : DEFAULT_APP_DEEPLINK_FEE_PERCENT;
  return 1 - fee / 100;
}

/** net commission_store → raw partner % for `bestRate=` (mirrors admin reversePlatformFee). */
export function reversePlatformFeeForDeeplink(
  net: number,
  feePercent: number = DEFAULT_APP_DEEPLINK_FEE_PERCENT,
): number {
  return round2(net / netFactorForFee(feePercent));
}

function parseCommissionPercentString(value: unknown): number | null {
  if (value == null) return null;
  const str = typeof value === 'string' ? value : String(value);
  let best: number | null = null;
  for (const match of str.trim().matchAll(/([\d.]+)\s*%/g)) {
    const parsed = parseFloat(match[1]);
    if (Number.isFinite(parsed)) {
      best = best == null ? parsed : Math.max(best, parsed);
    }
  }
  return best;
}

/** Best partner % from Involve-style commission rows or string arrays. */
export function bestPercentFromPartnerRates(
  commissions: CommissionRow[],
): number {
  let max = 0;
  for (const row of commissions) {
    if (row != null && typeof row === 'object' && !Array.isArray(row)) {
      for (const value of Object.values(row as Record<string, unknown>)) {
        const percent = parseCommissionPercentString(value);
        if (percent != null && percent > max) max = percent;
      }
    } else {
      const percent = parseCommissionPercentString(row);
      if (percent != null && percent > max) max = percent;
    }
  }
  return max;
}

/**
 * Raw partner % for `app_deeplink` `bestRate=`.
 *
 * Prefer the operator-set `commission_store` (reversed through the platform fee)
 * over persisted partner-feed `commissions[]`. A cashback form edit must not be
 * shadowed by a stale Min/Max feed row (Airalo: store 21% → raw 30%, feed Max 14%).
 * Fall back to `commissions[]` only when no store rate is set.
 */
export function resolveAppDeeplinkBestRatePercent(input: {
  commissions?: CommissionRow[] | null;
  commissionStore?: number | null;
  feePercent?: number;
}): number {
  const store = Number(input.commissionStore);
  if (Number.isFinite(store) && store > 0) {
    return reversePlatformFeeForDeeplink(
      store,
      input.feePercent ?? DEFAULT_APP_DEEPLINK_FEE_PERCENT,
    );
  }
  const fromPartner = bestPercentFromPartnerRates(input.commissions ?? []);
  return fromPartner > 0 ? round2(fromPartner) : 0;
}

export function formatPartnerRateLabels(
  commissions: CommissionRow[],
): string[] {
  const labels: string[] = [];
  for (const row of commissions) {
    if (row != null && typeof row === 'object' && !Array.isArray(row)) {
      for (const value of Object.values(row as Record<string, unknown>)) {
        const text = String(value ?? '').trim();
        if (text) labels.push(text);
      }
    } else {
      const text = String(row ?? '').trim();
      if (text) labels.push(text);
    }
  }
  return labels;
}

export function buildSuggestedAppDeeplink(input: {
  offerId: string;
  lookupValue: string;
  currency: string;
  commissions: CommissionRow[];
  commissionStore?: number | null;
  affiliateNetworkId: string;
  bestRatePercent: number;
  /**
   * Selected advertiser line (e.g. `shopee_cps_new`), emitted as `store=`.
   * `global` is the sentinel for "no specific line" and is omitted, matching
   * `apps/admin/src/lib/offerDeeplink.ts`. Kept in lockstep with the admin
   * builder — the two previously diverged on exactly this parameter (#517/#518),
   * so a link generated admin-side and one generated API-side disagreed.
   */
  deeplinkStoreId?: string | null;
}): string {
  // `app.gogocash.co` is the only host the app claims (`associatedDomains` /
  // `intentFilters`, apps/app/app.config.js), and `/shop/:offerId` is the route
  // it serves. The previous `gogocash.app/open/offer/:lookup` pair matched
  // neither: the OS never handed the link to the app, and a browser hit
  // not-found. Every link this surface has generated so far is dead.
  //
  // Keyed on `_id`, not `lookup_value`: the latter is operator-supplied and
  // production holds offers whose value is the tracking model (`cps`), which
  // collapsed every CPS offer onto one URL.
  const safeOfferId = encodeURIComponent(input.offerId);
  const params = new URLSearchParams();
  params.set('bestRate', String(input.bestRatePercent));
  params.set('currency', input.currency || 'THB');
  params.set('affNetwork', input.affiliateNetworkId.trim() || 'involve_asia');
  const storeId = (input.deeplinkStoreId ?? '').trim();
  if (storeId && storeId !== 'global') {
    params.set('store', storeId);
  }
  return `${APP_LINK_ORIGIN}/shop/${safeOfferId}?${params.toString()}`;
}
