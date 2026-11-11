import mongoose from 'mongoose';
import { Logger } from '@nestjs/common';

import type { OfferSource } from 'src/offer/schemas/offer.schema';
import { isProgramManualFeeEnabled } from 'src/offer/program-fee-mode';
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
 * #4969 (BE-26 fee, founder decision A, 1 Nov 2026): a partner resync never
 * overwrites a Manual member rate. With PROGRAM_MANUAL_FEE_ENABLED=1 the
 * member rate (`commission_store`) leaves every partner sync write: the
 * allowlist above (`commercialFields`) and the refresh fence
 * (`fenceAffiliateSyncPatch`). No partner feed sends GoGoCash's
 * member rate today, so an Auto program sees no change either. Dropping it
 * from the write itself, rather than reading the program's mode first, means
 * an admin who saves Manual while a sync runs cannot lose the typed rate. Off,
 * the allowlist is as before.
 */
const MEMBER_RATE_FIELD = 'commission_store';

/**
 * This list doubles as a regression fence in mapper/sync tests. Do not make a
 * partner feed "work" by adding a field here; authored Brand data must be
 * changed through the admin Brand APIs instead.
 */
export const AFFILIATE_SYNC_FORBIDDEN_FIELDS = [
  // Reviewed routing authority. Provider payloads must never manufacture or
  // erase merchant authorization; #1516 backfills it only from reviewed proof.
  'merchant_domains',
  // #3054: admin-reviewed Shop now page, the same class as merchant_domains.
  'shop_now_url',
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
  'tracking_hop_class',
  'tracking_hop_probed_at',
  'tracking_hop_status',
  'tracking_hop_host',
  'tracking_hop_error',
  'tracking_hop_remap_previous_offer_id',
  'tracking_hop_remap_next_offer_id',
  'tracking_relinked_at',
  'tracking_relink_from_offer_id',
  'tracking_relink_to_offer_id',
  'tracking_liveness_applied_by_type',
  'tracking_liveness_applied_by_id',
  'tracking_liveness_applied_by_label',
  'tracking_liveness_applied_at',
  'tracking_liveness_unhide_override_reason',
  'tracking_liveness_skip_auto_hide',
  // #3112: "Partner allows cashback" is the admin's answer. A new row is born
  // unanswered (null, in $setOnInsert below); no feed ever writes it on a
  // stored row. #3884: with PROGRAMME_INTAKE_RULES_ENABLED=1 the Involve sync
  // seeds a NEW row with the answer its own terms give
  // (programme-intake-rules.ts), on insert only.
  'cashback_allowed',
  // #3112 S1: why a programme is hidden is written by the hide itself.
  'partner_hidden_reason',
  'partner_hidden_at',
  'partner_hidden_by_type',
  'partner_hidden_by_id',
  'partner_hidden_by_label',
  // #4108 N1: whether the row was live before its hide, written by the hide too.
  'partner_hidden_was_live',
  // #4969: the GoGoCash fee mode is the admin's choice, saved with the
  // Cashback save. No partner feed or refresh (Get best rate included, #5465)
  // ever writes it.
  'fee_mode',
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
  // #4969: with the Manual fee on, no refresh writes the member rate.
  if (isProgramManualFeeEnabled()) forbidden.add(MEMBER_RATE_FIELD);
  return Object.fromEntries(
    Object.entries(patch).filter(([field]) => !forbidden.has(field)),
  );
}

/**
 * Country seeding is insert-only, so a row born without `countries_iso` stays
 * that way until an admin edits it. That makes an unrecognised label a durable
 * gap, not a transient one — worth a log line rather than silence.
 */
const countrySeedLogger = new Logger('AffiliateCountrySeed');

export type ManagedAffiliateSource = Exclude<OfferSource, 'manual'>;

/**
 * Insert-only country seed for a newly discovered campaign: the row's own
 * feed `countries` wins (shared credentials serve mixed-market catalogs),
 * falling back to the credential's configured market. Empty when neither is
 * known — the row stays invisible to country filters until an admin tags it,
 * never mis-tagged.
 *
 * Both paths canonicalise through `countriesToIso2Tokens`, so `countries` and
 * `countries_iso` cannot disagree about the same row — the credential-market
 * path previously uppercased without canonicalising, which tagged a
 * spelled-out market as `['THAILAND']`, a token no reader queries for.
 *
 * INVARIANT (relied on by the #1891 contract phase, which deletes the legacy
 * `countries` regex read): a seeded row carries BOTH `countries` and a
 * non-empty `countries_iso`, or NEITHER. A value that yields no tokens seeds
 * nothing at all rather than a `countries` string the indexed read can never
 * match — tagged-but-invisible is worse than honestly untagged, because only
 * the latter is detectable. Such a value is logged, since insert-only seeding
 * makes the gap durable until an admin edits the row.
 */
function seedInsertCountries(
  feedCountries: unknown,
  market: string | undefined,
): Record<string, unknown> {
  const feed = trimmedString(feedCountries);
  if (feed) {
    const tokens = countriesToIso2Tokens(feed);
    if (tokens.length > 0) {
      return { countries: feed, countries_iso: tokens };
    }
    /*
     * No tokens at all. NOT the unknown-country case: `toIso2Server` falls
     * through to `trimmed.toUpperCase()`, so an unrecognised label still
     * yields a token, and the read side canonicalises identically — a row
     * tagged `WAKANDA` is found by querying Wakanda. That is by design.
     *
     * This branch is the degenerate one: a feed value that is non-empty but
     * splits to nothing (`',,,'`, `', ,'`).
     *
     * Seed NEITHER field. Writing `countries` without `countries_iso` would
     * break the invariant the #1891 contract phase depends on — every row
     * carrying `countries` carries usable tokens — and such a row is
     * unreachable by the indexed read anyway once the legacy regex arm is
     * gone. A separator-only string carries no market information to preserve,
     * so nothing is lost by omitting it, and the row stays honestly untagged
     * rather than tagged-but-invisible.
     *
     * Logged because seeding is insert-only: the row stays untagged until an
     * admin edits it. A country label from a provider feed is catalogue
     * metadata, not member data, so naming it identifies the feed sending
     * malformed values.
     */
    countrySeedLogger.warn({
      count: 1,
      countries: feed,
      event: 'affiliate_sync_country_label_unrecognised',
    });
    return {};
  }
  // Credential-market fallback, canonicalised through the SAME normaliser as
  // the feed path. Uppercasing alone produced `countries_iso: ['THAILAND']`
  // for a spelled-out market — a token no reader ever queries for, so the row
  // was effectively untagged while looking tagged.
  const fallback = trimmedString(market);
  if (!fallback) {
    return {};
  }
  const fallbackTokens = countriesToIso2Tokens(fallback);
  if (fallbackTokens.length === 0) {
    // Same invariant as the feed path: never `countries` without tokens.
    countrySeedLogger.warn({
      count: 1,
      countries: fallback,
      event: 'affiliate_sync_market_label_unrecognised',
    });
    return {};
  }
  return { countries: fallback.toUpperCase(), countries_iso: fallbackTokens };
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
  const keepMemberRate = isProgramManualFeeEnabled();
  for (const field of AFFILIATE_COMMERCIAL_SYNC_FIELDS) {
    if (keepMemberRate && field === MEMBER_RATE_FIELD) continue;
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
  return mongoose.trusted({
    $set: {
      ...commercial,
      // Legacy Involve rows predate the source field; this is a provenance
      // normalization, not a presentation or curation mutation.
      source,
      sync_mode: 'managed',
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
      // Seeded on insert only. A resync never changes availability, so a hidden
      // programme stays hidden; a new one is born available but is not
      // customer-live, because it is also pending_review and disabled.
      partner_availability: 'available',
      // #3112: no default. Null = nobody has answered "Partner allows
      // cashback"; the admin API refuses to approve or switch the row on
      // until it is answered (see offer/cashback-allowed.ts).
      // #3884: the Involve sync may seed the partner's own answer on insert
      // (programme-intake-rules.ts).
      cashback_allowed: null,
      ...seedInsertCountries(mapped.countries, market),
      ...(seededTrackingLink ? { tracking_link: seededTrackingLink } : {}),
      ...(seededPreviewUrl ? { preview_url: seededPreviewUrl } : {}),
      ...(candidateName ? { partner_display_name: candidateName } : {}),
      ...(candidateDescription
        ? { partner_description: candidateDescription }
        : {}),
    },
  });
}

/**
 * #3112 S3: the daily catalogue run's form of a sync update. `max_cap` moves
 * from `$set` to `$setOnInsert`, so a stored programme keeps its cap and a new
 * one is still born with the partner's. See `CatalogueSyncOptions`.
 */
export function keepStoredPayoutCap(
  update: ManagedAffiliateSyncUpdate,
): ManagedAffiliateSyncUpdate {
  if (!Object.prototype.hasOwnProperty.call(update.$set, 'max_cap')) {
    return update;
  }
  const { max_cap: maxCap, ...$set } = update.$set;
  return mongoose.trusted({
    $set,
    $setOnInsert: { ...update.$setOnInsert, max_cap: maxCap },
  });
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
 * must never discover, attach, approve, or re-home a campaign. It carries no
 * availability either, so a refresh cannot revive a hidden programme.
 */
export function buildManagedAffiliateRefreshPatch(
  mapped: Record<string, unknown>,
  now = new Date(),
): Record<string, unknown> {
  return {
    ...commercialFields(mapped),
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

export function missingFromFeedUnavailableFilter(
  feedOfferIds: readonly number[],
) {
  return {
    source: mongoose.trusted({ $in: ['involve', null] }),
    offer_id: mongoose.trusted({ $nin: feedOfferIds }),
    $nor: [{ provider_offer_id: mongoose.trusted({ $in: feedOfferIds }) }],
    tracking_liveness_skip_auto_hide: mongoose.trusted({ $ne: true }),
  };
}
