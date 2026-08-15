import type { OfferSource } from 'src/offer/schemas/offer.schema';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import { countriesToIso2Tokens } from 'src/utils/country';
import { toMarket } from 'src/utils/market';

/**
 * Fallback launch market for a sync credential (M0.4, revised M2): reads the
 * per-network env knob (`INVOLVE_MARKET`, `ACCESSTRADE_MARKET`,
 * `OPTIMISE_MARKET`) and canonicalises through the market allowlist —
 * unknown or absent values land on TH. Only consulted for rows whose feed
 * carries no `countries` of its own (see seedInsertCountries below); the
 * shared Involve credential returns every attached market's rows mixed, so
 * the feed value is the primary signal.
 */
export function resolveConfiguredSyncMarket(
  envValue: string | undefined | null,
): string {
  return toMarket(envValue);
}

/**
 * Fields a partner catalogue sync is allowed to refresh on an existing
 * integration. Everything that describes GoGoCash's presentation, routing,
 * approval, or commerce catalogue is intentionally absent.
 *
 * #1331 — `tracking_link` is deliberately NOT here. The affiliate tracking URL
 * is admin-authored: the Brand admin UI exposes it as the single editable
 * source (`FormOffer` #518), so a resync `$set`-ing the partner's canonical
 * link over an operator's manual value is the "edit reverts to the old link"
 * regression that hit every managed source (Shopee, being `source: 'manual'`,
 * was the only one exempt). The partner feed may still SEED it on first
 * discovery — that seed lives in `$setOnInsert` (buildManagedAffiliateSyncUpdate
 * below), never in the `$set` that touches an already-stored offer.
 */
export const AFFILIATE_COMMERCIAL_SYNC_FIELDS = [
  // #1516 — `preview_url` left this list for the same reason `tracking_link`
  // did under #1331, and it matters more: `reviewedMerchantAuthorities` falls
  // back to it when a row has no `merchant_domains`, and the mint path selects
  // it, so it is a ROUTING AUTHORITY. While it stayed here every resync reverted
  // an admin-authored value to the partner's — the exact revert #1486 was filed
  // for, still live on the one field that decides where a member lands. It is
  // now seeded on insert only; see buildManagedAffiliateSyncUpdate.
  'commissions',
  'special_commissions',
  'currency',
  'commission_tracking',
  'tracking_type',
  'validation_terms',
  'payment_terms',
  'tracking_days',
  'confirm_days',
  'commission_store',
  'max_cap',
] as const;

/**
 * This list doubles as a regression fence in mapper/sync tests. Do not make a
 * partner feed "work" by adding a field here; authored Brand data must be
 * changed through the admin Brand APIs instead.
 */
export const AFFILIATE_SYNC_FORBIDDEN_FIELDS = [
  // Reviewed routing authority. Provider payloads must never manufacture or
  // erase merchant authorization; #1516 backfills it only from reviewed proof.
  'merchant_domains',
  'brand_id',
  'offer_name',
  'offer_name_display',
  'description',
  'categories',
  'countries',
  'default_country',
  'is_global',
  'is_platform',
  'shop_slug',
  'shop_status',
  'shop_visible',
  'fulfillment_owner',
  'extra_store',
  'extra_store_sort',
  'product_type',
  'all_product_types',
  'status',
  'disabled',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'logo_asset',
  'banner',
  'banner_mobile',
  'banner_asset',
] as const;

/**
 * Last-line fence for provider refresh paths that do not use the managed-sync
 * builder (for example, commission "fetch best"). Keeping this adjacent to
 * the allowlist means a new provider field cannot silently rewrite reviewed
 * routing authority or Brand-owned catalogue state.
 */
export function fenceAffiliateSyncPatch(
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const forbidden = new Set<string>(AFFILIATE_SYNC_FORBIDDEN_FIELDS);
  return Object.fromEntries(
    Object.entries(patch).filter(([field]) => !forbidden.has(field)),
  );
}

export type ManagedAffiliateSource = Exclude<OfferSource, 'manual'>;

/**
 * Insert-only country seed for a newly discovered campaign: the row's own
 * feed `countries` wins (shared credentials serve mixed-market catalogs),
 * falling back to the credential's configured market. Empty when neither is
 * known — the row stays invisible to country filters until an admin tags it,
 * never mis-tagged.
 */
function seedInsertCountries(
  feedCountries: unknown,
  market: string | undefined,
): Record<string, unknown> {
  const feed = trimmedString(feedCountries);
  if (feed) {
    const tokens = countriesToIso2Tokens(feed);
    return tokens.length > 0
      ? { countries: feed, countries_iso: tokens }
      : { countries: feed };
  }
  const fallback = trimmedString(market)?.toUpperCase();
  return fallback ? { countries: fallback, countries_iso: [fallback] } : {};
}

export type ManagedAffiliateSyncUpdate = {
  $set: Record<string, unknown>;
  $setOnInsert: Record<string, unknown>;
};

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function trimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/**
 * Shared sanitization for scheduled catalogue syncs and an admin-requested
 * refresh of one already-attached integration. Keep every provider payload
 * behind this list so presentation and curation fields cannot slip in through
 * a newly added refresh path.
 */
function commercialFields(
  mapped: Record<string, unknown>,
): Record<string, unknown> {
  const commercial: Record<string, unknown> = {};
  for (const field of AFFILIATE_COMMERCIAL_SYNC_FIELDS) {
    const value = mapped[field];
    if (value === undefined) continue;
    // #1331 removed tracking_link and #1516 removed preview_url: both are
    // admin-owned and seeded only on insert, so nothing left in this list is a
    // URL and no per-field sanitization is needed here.
    commercial[field] = value;
  }
  return commercial;
}

/**
 * Builds the only update shape provider synchronizers may write. Identity and
 * partner review copy are insert-only; a resync is unable to overwrite a
 * Brand's authored identity or an admin's approval/disable decision.
 *
 * Country seeding (M0.4, revised M2 for the shared-credential reality): one
 * Involve credential serves EVERY market — the account's catalog simply
 * widens as VN/PH advertisers attach — so the credential's configured market
 * cannot tag a mixed feed. Insert-only precedence:
 *
 *  1. the row's own `countries` feed value (the only per-offer market signal
 *     a shared credential has), else
 *  2. `market` — the credential-level fallback for rows without one.
 *
 * Seeding feed data on INSERT does not violate the `countries` fence above:
 * the fence protects ADMIN-AUTHORED values from resync mutation, and a new
 * campaign has none — it is born `pending_review` + `disabled`, so admin
 * review remains the authoring gate before anything is customer-visible.
 * `$set` still never carries `countries`; a resync can never rewrite an
 * admin's later curation.
 */
export function buildManagedAffiliateSyncUpdate(
  source: ManagedAffiliateSource,
  mapped: Record<string, unknown>,
  now = new Date(),
  market?: string,
): ManagedAffiliateSyncUpdate | null {
  const offerId = finiteNumber(mapped.offer_id);
  const merchantId = finiteNumber(mapped.merchant_id) ?? offerId;
  if (
    offerId == null ||
    offerId <= 0 ||
    merchantId == null ||
    merchantId <= 0
  ) {
    return null;
  }

  const commercial = commercialFields(mapped);

  const candidateName = trimmedString(mapped.offer_name);
  const candidateDescription = trimmedString(mapped.description);
  // #1331 — seed the affiliate tracking URL only when this offer is first
  // discovered. On an existing row it is admin-owned (see the field-list note
  // above): a resync must never overwrite an operator's manual value, so it
  // rides in $setOnInsert, not $set.
  const seededTrackingLink = safeTrackingUrlOrNull(mapped.tracking_link);
  // #1516 — preview_url is seeded on the same terms for the same reason. A new
  // campaign still arrives with the partner's value; an existing row keeps
  // whatever the operator authored, so a resync can no longer revert the field
  // the mint routes against.
  const seededPreviewUrl = safeTrackingUrlOrNull(mapped.preview_url);
  return {
    $set: {
      ...commercial,
      // Legacy Involve rows predate the source field; this is a provenance
      // normalization, not a presentation or curation mutation.
      source,
      sync_mode: 'managed',
      partner_availability: 'available',
      partner_last_synced_at: now,
      partner_last_sync_state: 'succeeded',
      partner_last_sync_error: null,
    },
    $setOnInsert: {
      offer_id: offerId,
      merchant_id: merchantId,
      provider_external_id: String(offerId),
      // New partner campaigns are review candidates, never customer cards.
      status: 'pending_review',
      disabled: true,
      ...seedInsertCountries(mapped.countries, market),
      ...(seededTrackingLink ? { tracking_link: seededTrackingLink } : {}),
      ...(seededPreviewUrl ? { preview_url: seededPreviewUrl } : {}),
      ...(candidateName ? { partner_display_name: candidateName } : {}),
      ...(candidateDescription
        ? { partner_description: candidateDescription }
        : {}),
    },
  };
}

/**
 * #1331 — seed-once policy for the admin-authored `tracking_link` on the
 * per-offer refresh paths (`provider.refreshOffer`, persisted directly by
 * commission-management's `mergePartnerFeed` `$set`). The partner's canonical
 * link may fill the field only when the stored offer has none; once an operator
 * has set one it wins, so a commission "fetch best" or an integration resync
 * refreshes rates without reverting the tracking URL. Returns the fragment to
 * merge into a refresh patch — empty when the stored offer already owns a link
 * or the partner value is unsafe.
 */
export function seedOnlyPartnerTrackingLink(
  storedOffer: Record<string, unknown>,
  refreshedTrackingLink: unknown,
): { tracking_link: string } | Record<string, never> {
  const existing =
    typeof storedOffer.tracking_link === 'string'
      ? storedOffer.tracking_link.trim()
      : '';
  if (existing) return {};
  const safe = safeTrackingUrlOrNull(refreshedTrackingLink);
  return safe ? { tracking_link: safe } : {};
}

/**
 * #1516 — the `preview_url` twin of `seedOnlyPartnerTrackingLink`, for the same
 * per-offer refresh paths.
 *
 * Needed because dropping `preview_url` from the commercial field list stops
 * refresh writing it at all, and a row discovered before this change may hold
 * none. Seeding fills that gap without reintroducing the revert: an existing
 * value — partner-seeded or operator-authored, indistinguishable once stored —
 * always wins.
 */
export function seedOnlyPartnerPreviewUrl(
  storedOffer: Record<string, unknown>,
  refreshedPreviewUrl: unknown,
): { preview_url: string } | Record<string, never> {
  const existing =
    typeof storedOffer.preview_url === 'string'
      ? storedOffer.preview_url.trim()
      : '';
  if (existing) return {};
  const safe = safeTrackingUrlOrNull(refreshedPreviewUrl);
  return safe ? { preview_url: safe } : {};
}

/**
 * Builds a commercial-only patch for one existing, verified integration. This
 * intentionally has no identity or $setOnInsert behavior: an admin refresh
 * must never discover, attach, approve, or re-home a campaign.
 */
export function buildManagedAffiliateRefreshPatch(
  mapped: Record<string, unknown>,
  now = new Date(),
): Record<string, unknown> {
  return {
    ...commercialFields(mapped),
    partner_availability: 'available' as const,
    partner_last_synced_at: now,
    partner_last_sync_state: 'succeeded' as const,
    partner_last_sync_error: null,
  };
}

/** Partner availability is the sync-owned replacement for mutating disabled. */
export function unavailableAffiliateSyncPatch(now = new Date()) {
  return {
    partner_availability: 'unavailable' as const,
    partner_last_synced_at: now,
    partner_last_sync_state: 'succeeded' as const,
    partner_last_sync_error: null,
  };
}
