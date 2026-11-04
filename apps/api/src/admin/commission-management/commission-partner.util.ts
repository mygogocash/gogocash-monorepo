import { cutMoney2 } from '@gogocash/contracts';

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

/**
 * The partner rate Get best rate answers with (`bestRatePercent`): the best
 * partner percent cut to 2 decimals with the shared money rule, never rounded
 * (#3106, #5465). 0 when no partner percent is on file (#5125).
 *
 * The admin's Auto mode takes the Fee Structure fee off this number and saves
 * the result as the member rate, and the member-rate limit is partner x
 * (1 - fee), cut to 2 decimals (`memberCeiling`, offer/member-rate-rule.ts).
 * A rounded answer could sit above the partner's own rate: 4.2857% went out
 * as 4.29, and Auto saved 3.00 against a 2.99 limit at a 30% fee. A cut
 * answer is never above it, so Auto never lands above the limit. The admin
 * runs its real Auto mode on this function
 * (apps/admin/src/lib/autoCommissionFromPartner.parity.test.ts).
 */
export function bestRatePercentFromPartnerRates(
  commissions: CommissionRow[],
): number {
  const best = bestPercentFromPartnerRates(commissions);
  return best > 0 ? cutMoney2(best) : 0;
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
