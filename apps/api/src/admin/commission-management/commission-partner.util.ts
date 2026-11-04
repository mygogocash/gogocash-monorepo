// Relative, not `src/...`: the admin's parity test loads this file at run time
// (apps/admin/src/lib/autoCommissionFromPartner.parity.test.ts), and the
// admin's resolver has no `src/` path.
import { partnerPercent } from '../../offer/member-rate-rule';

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

/**
 * The partner rate Get best rate answers with (`bestRatePercent`): the
 * partner percent the member-rate limit reads (`partnerPercent`,
 * offer/member-rate-rule.ts), exactly as read, never cut and never rounded.
 * 0 when no partner percent is on file (#5125).
 *
 * #5491: the admin's Auto mode takes the Fee Structure fee off this number
 * once, cuts the result to 2 decimals and saves it as the member rate. That
 * is the limit's own formula, partner x (1 - fee), cut (`memberCeiling`), on
 * the limit's own partner percent, so Auto lands on the limit exactly.
 *
 * - One reading. This used to take the largest N% found anywhere in a value,
 *   while the limit reads a value whole: rows [4.2857%, "Up to 12%"] answered
 *   12, and Auto suggested 8.40 against a 2.99 limit at a 30% fee.
 * - One cut. A rounded answer could sit above the limit (4.29 gave 3.00,
 *   #5465), and a cut answer made Auto cut twice, 0.01 under it (1.4286% gave
 *   0.99 against 1.00).
 * - The program's network (`source`). AccessTrade and Impact write a percent
 *   with its sign, so on their rows a value without `%` is no percent.
 *   AccessTrade sends a fixed reward as a plain number (`{ CPC: '100' }`, an
 *   amount per click): rows [5%, CPC 100] answer 5, never 100 (Auto 70 at a
 *   30% fee). Impact rows the bulk import stored before #5176 hold a flat
 *   amount bare (`{ Commission: '5' }`): they answer 0, never 5 (Auto 3.50
 *   on a programme that pays a flat amount).
 *
 * The admin runs its real Auto mode on this function, and its mock answers
 * the same number (apps/admin/src/lib/autoCommissionFromPartner.parity.test.ts).
 */
export function bestRatePercentFromPartnerRates(
  commissions: CommissionRow[],
  source?: unknown,
): number {
  return partnerPercent(commissions, source) ?? 0;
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
