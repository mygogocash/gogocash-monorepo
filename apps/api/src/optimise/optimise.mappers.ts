import { networkConversionId } from 'src/affiliate/network-conversion-id';
import { stripCredentialFields } from 'src/common/strip-credential-fields';
import type { OfferStatus } from 'src/offer/schemas/offer.schema';

/**
 * Pure mapping helpers for the Optimise Media provider. Kept dependency-free so
 * the campaign->Offer translation (the part most likely to drift from the live
 * API shape) is unit-tested in isolation from HTTP and Mongo.
 *
 * Field names follow the Optimise "Publisher Campaign" response
 * (docs.optimisemedia.com). The provider reads publisher scope, so the primary
 * casing is `deepLinkEnabled` etc.; helpers stay defensive about the
 * advertiser-scope casing where it differs.
 */

type OptimiseCampaign = Record<string, unknown>;

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Optimise campaign status -> internal Offer curation state. `closed`/`rejected`
 * are dead upstream; everything else — including `live` — waits in the admin
 * Pending tab, per offer.schema.ts ("Optimise sync writes 'pending_review' on
 * newly-seen offers"). Live upstream means the campaign is *available* to us,
 * not that GoGoCash has agreed to surface it to customers; that call is the
 * admin's. Only ever consumed via `$setOnInsert`, so it seeds newly-seen offers
 * and never overwrites a curation decision on re-sync.
 */
export function mapOptimiseCampaignStatus(status: unknown): OfferStatus {
  switch (asString(status)?.toLowerCase()) {
    case 'closed':
    case 'rejected':
      return 'rejected';
    default:
      return 'pending_review';
  }
}

/**
 * Append the GoGoCash `userId` as a `uid` query param so the click reference
 * surfaces in the conversion's `uniqueIds.uid` (the field Optimise attributes
 * publisher sub-ids on). The exact key is `assumed` pending confirmation with
 * Optimise (there is no documented sub-id param on the deeplink endpoint).
 * An empty url is returned unchanged — there is nothing to attribute onto.
 */
export function appendOptimiseUid(url: string, userId: string): string {
  if (!url) return '';
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}uid=${encodeURIComponent(userId)}`;
}

/**
 * Translate an Optimise publisher campaign into the Offer `$set` fields. Only
 * fields actually present are emitted (so a sparse campaign never overwrites a
 * stored offer with blanks); the three required Offer fields always get a value
 * (merchant_id falls back to the campaign/product id when `advertiserId` is not
 * numeric — Optimise has no clean numeric merchant id). Provider media is
 * deliberately excluded: Offer media is owned by GoGoCash.
 */
export function mapOptimiseCampaignToOffer(
  campaign: OptimiseCampaign,
): Record<string, unknown> {
  const productId = asFiniteNumber(campaign.productId) ?? 0;
  const advertiserId = asFiniteNumber(campaign.advertiserId);
  const payout = record(campaign.payout);
  const commission = record(campaign.commission);
  const landingPage = record(campaign.landingPage);

  const offer: Record<string, unknown> = {
    offer_id: productId,
    merchant_id: advertiserId ?? productId,
    offer_name: asString(campaign.name) ?? '',
    status: mapOptimiseCampaignStatus(campaign.status),
  };

  const description = asString(campaign.description);
  if (description) offer.description = description;

  const currency = asString(payout.currency) ?? asString(campaign.currencyCode);
  if (currency) offer.currency = currency;

  const previewUrl = asString(landingPage.websiteUrl);
  if (previewUrl) offer.preview_url = previewUrl;

  const trackingLink = asString(campaign.baseTrackingUrl);
  if (trackingLink) offer.tracking_link = trackingLink;

  const countries = Array.isArray(campaign.markets)
    ? campaign.markets
        .map((m) => asString(record(m).name))
        .filter((n): n is string => Boolean(n))
        .join(', ')
    : asString(campaign.countryName);
  if (countries) offer.countries = countries;

  const commissions: { [key: string]: string }[] = [];
  const payoutType = asString(payout.type);
  if (payoutType) commissions.push({ payout: payoutType });
  const commissionValue = asString(commission.value);
  if (commissionValue) commissions.push({ commission: commissionValue });
  if (commissions.length > 0) offer.commissions = commissions;

  const commissionTracking = asString(commission.type);
  if (commissionTracking) offer.commission_tracking = commissionTracking;

  const trackingDays = asFiniteNumber(campaign.cookieDuration);
  if (trackingDays !== undefined) offer.tracking_days = trackingDays;

  const validationTerms = asFiniteNumber(campaign.validationWindow);
  if (validationTerms !== undefined) offer.validation_terms = validationTerms;

  // #3890: Get Campaign exposes `cashback` (boolean). Pass it through for the
  // Find live lookup (`findOfferByOfferId`). Sync never writes it —
  // `cashback` is not in AFFILIATE_COMMERCIAL_SYNC_FIELDS or $setOnInsert, and
  // `cashback_allowed` stays admin-owned / insert-null.
  if (typeof campaign.cashback === 'boolean') {
    offer.cashback = campaign.cashback;
  }

  return offer;
}

export function normalizeOptimiseStatus(status: unknown): string {
  const s = asString(status)?.toLowerCase() ?? 'pending';
  if (s === 'approved' || s === 'paid' || s === 'validated') return 'approved';
  if (s === 'rejected' || s === 'declined' || s === 'cancelled')
    return 'rejected';
  return 'pending';
}

export function mapOptimiseConversionToConversionPayload(
  raw: Record<string, unknown>,
): Record<string, unknown> | null {
  const providerConversionId =
    asString(raw.conversionId) ??
    asString(raw.conversion_id) ??
    asString(raw.id);
  if (!providerConversionId) return null;

  const productId =
    asFiniteNumber(raw.productId) ??
    asFiniteNumber(raw.campaignId) ??
    asFiniteNumber(raw.offer_id) ??
    0;

  const uniqueIds = record(raw.uniqueIds);
  const rawUid =
    asString(uniqueIds.uid) ??
    asString(raw.uid) ??
    asString(raw.aff_sub1) ??
    asString(raw.subId);

  let affSub1: string | undefined;
  if (rawUid) {
    affSub1 = rawUid.startsWith('user_id:') ? rawUid : `user_id:${rawUid}`;
  }

  const rawDate =
    asString(raw.conversionDate) ??
    asString(raw.created_at) ??
    asString(raw.date);
  const conversionDate = rawDate ? new Date(rawDate) : new Date();

  const conversionStatus = normalizeOptimiseStatus(
    raw.status ?? raw.conversion_status,
  );
  // #3131 S1: Optimise's own reason for a rejected order is its note. It is
  // admin-only while the order is a typed refusal, and the rejection reason
  // rules read it. Any other status sends an empty note, so a later validation
  // clears the note an earlier rejection left on the row.
  const rejectionNote =
    conversionStatus === 'rejected' ? asString(raw.rejectionReason) : undefined;

  return {
    // #3110: a 52-bit id that cannot collide with an Involve id.
    conversion_id: networkConversionId('optimise', providerConversionId),
    provider_conversion_id: providerConversionId,
    source: 'optimise',
    offer_id: productId,
    offer_name:
      asString(raw.campaignName) ??
      asString(raw.name) ??
      `Optimise Offer ${productId}`,
    merchant_id: asFiniteNumber(raw.advertiserId) ?? productId,
    aff_sub1: affSub1,
    conversion_status: conversionStatus,
    affiliate_remarks: rejectionNote ?? '',
    datetime_conversion: Number.isNaN(conversionDate.getTime())
      ? new Date()
      : conversionDate,
    currency: asString(raw.currency) ?? 'THB',
    sale_amount:
      asFiniteNumber(raw.orderValue) ?? asFiniteNumber(raw.sale_amount) ?? 0,
    payout: asFiniteNumber(raw.commission) ?? asFiniteNumber(raw.payout) ?? 0,
    raw: { ...stripCredentialFields(raw), source: 'optimise_pull' },
  };
}
