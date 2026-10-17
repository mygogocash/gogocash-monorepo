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
  commissions?: CommissionRow[];
  commissionStore?: number | null;
  affiliateNetworkId: string;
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
  //
  // No `bestRate=` — the customer app never reads it from the URL; cashback
  // display uses `commission_store`. Existing stored links that still carry
  // bestRate are left alone (harmless).
  const safeOfferId = encodeURIComponent(input.offerId);
  const params = new URLSearchParams();
  params.set('currency', input.currency || 'THB');
  params.set('affNetwork', input.affiliateNetworkId.trim() || 'involve_asia');
  const storeId = (input.deeplinkStoreId ?? '').trim();
  if (storeId && storeId !== 'global') {
    params.set('store', storeId);
  }
  return `${APP_LINK_ORIGIN}/shop/${safeOfferId}?${params.toString()}`;
}
