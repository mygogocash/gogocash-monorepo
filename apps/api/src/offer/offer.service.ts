import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  InternalServerErrorException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { capCurrencyGuardMode } from 'src/affiliate/cap-currency-guard';
import { withHeldPartnerCurrencyShown } from 'src/admin/offer-partner-currency-accept';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { InjectModel } from '@nestjs/mongoose';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import mongoose, {
  type ClientSession,
  Model,
  type QueryFilter,
  Types,
} from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  diffActivityFields,
  summarizeActivityChanges,
} from 'src/admin/activity/admin-activity-changes';
import {
  Deeplink,
  XTRA_CLICK_SOURCE,
} from 'src/involve/schemas/deeplink.schema';
import { isShopeeThLinkRow } from 'src/involve/involve-shopee-shop';
import { publicCompetitorRateLabels } from 'src/offer/competitor-rates';
import { Offer, OfferDocument } from 'src/offer/schemas/offer.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { projectIntegrationWithBrandPresentation } from 'src/brand/brand-presentation';
import { toPublicMediaAsset } from 'src/media/public-media-asset';
import { type PublicCategory, toPublicCategory } from './public-category';
import { assertMaxCapNotNegative } from './negative-max-cap';
import { User } from 'src/user/schemas/user.schema';
import {
  hasMergePointer,
  mergedAccountRefusal,
} from 'src/user/merged-account-lock';
import { GetMyOfferDto, SaveMissingOrderDto } from './dto/create-offer.dto';
import { Category } from './schemas/category.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import {
  PolicyMediaWriteService,
  policyMediaWritePayloadHash,
  type PolicyMediaWriteAssets,
} from 'src/policy/policy-media-write.service';
import { FavoriteOffer } from './schemas/favorite-offer.schema';
import { ALL_BRAND_BANNER_MODEL, Banner } from './schemas/banner.schema';
import { parsePublicCountryQuery } from 'src/utils/strict-cms-market';
import { CountriesService } from 'src/countries/countries.service';
import {
  MISSING_ORDER_ALREADY_CLAIMED_CODE,
  MISSING_ORDER_ALREADY_TRACKED_CODE,
  SEEDED_COUNTRY_CODES,
  shouldAppendPublicCmsCountryQuery,
} from '@gogocash/contracts';
import type {
  AdminV2CategoriesSummary,
  AdminV2SummaryResponse,
  MissingOrderBrandOption,
  MissingOrderTrackedStatus,
} from '@gogocash/contracts';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { requireSpecificPageBannerTarget } from './specific-page-banner.contract';
import {
  assertSafeTrackingLink,
  safeTrackingUrlOrNull,
} from './safe-tracking-link';
import { TopBrandConfig } from './schemas/top-brand-config.schema';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import { Coupon } from './schemas/coupon.schema';
import { UpdateCouponDto } from './dto/update-offer.dto';
import {
  MISSION_ORDER_STATUSES,
  MissionOrder,
  type MissionOrderStatus,
} from './schemas/missing-order.schema';

/**
 * Customer-facing filters on the claim list (founder call 2026-08-14). Every field is
 * optional and caller-supplied, so each is validated in `getMissingOrder` before it can
 * reach the query.
 */
export type MissingOrderListFilters = {
  status?: string;
  dateFrom?: string;
  dateTo?: string;
};
import {
  type CommandOwnedStoredMediaAsset,
  StoredMediaService,
} from 'src/media/stored-media.service';
import { MEDIA_FOLDER, type MediaFolder } from 'src/media/media-folders.config';
import {
  applyAutoBrandCardTags,
  autoExtraCashbackTag,
  autoGrabCouponTag,
} from './auto-brand-card-tags';
import { isAutoBrandCardTagsEnabled } from './auto-brand-card-tags.enabled';
import { parseOfferDisplayTagsField } from './offer-display-tags.util';
import { parseProductTypeRowsField } from './product-type.util';
import { resolvePublicOfferLogo } from './offer-logo.util';
import { Quest, QuestTask } from 'src/point/schemas/quest.schema';
import { effectiveQuestRewardModel } from 'src/point/quest-task.contract';
import { activeQuestFilter } from 'src/point/quest-active-filter';
import { FeaturedSearchTerm } from 'src/admin/search/schemas/featured-term.schema';
import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { SearchBlacklist } from 'src/admin/search/schemas/blacklist.schema';
import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { customerLiveOfferClauses } from './customer-live-offer-filter';
import {
  liveBrandsInCategoryFilter,
  offerCategoryClause,
  termsBrandsOfCategoryFilter,
} from './offer-category-filters';
import { compareCategoriesByDisplayOrder } from './category-display-order';
import {
  ownTermsCategoryName,
  pickedTermsCategoryId,
  sameCategoryNameFilter,
} from './category-terms';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  noSummaryPart,
} from 'src/admin/summary/admin-v2-summary';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  countriesToIso2Tokens,
  countryEligibilityClause,
} from 'src/utils/country';
import { parseMarketListFilter, toMarket } from 'src/utils/market';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  activityGeoMetadata,
  assertCanMutateGlobal,
  assertOfferReadable,
  assertOfferWritable,
  clampRequestedCountry,
  clampRequestedMarket,
  countrySetInClause,
  defaultCountryLabelForAccess,
  isHqCountrySet,
  tokensFromOffer,
  type AdminCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { requireObjectId, mongoSetUpdate } from 'src/common/mongo-query';
import {
  coerceOptionalDayCount,
  resolveTrackingPeriod,
} from './tracking-period.util';
import {
  MAX_CUSTOM_TERMS_LENGTH,
  MAX_NOTE_TO_USER_LENGTH,
  MAX_TRACKING_SUBTITLE_LENGTH,
} from './offer-text-limits';
import { rankOffersWithSearchRules } from './search-ranking';
import { normalizeSearchRuleKeywords } from 'src/admin/search/search-rule.contract';
import {
  resolveDeviceBrandEntries,
  resolveOfferCashbackLabel,
} from './top-brand.contract';
import {
  DEFAULT_LANDING_RAIL_CARD_VARIANT,
  normalizeLandingRailMeta,
  sortLandingRails,
} from './landing-rail.contract';
import { MISSION_ORDER_SCHEMA_VERSION } from './schemas/missing-order.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { readClaimTapSnapshot } from 'src/tracking-tap/tap-snapshot';
import {
  offerDeleteBlockedBody,
  offerHistoryFilters,
} from './offer-delete-guard';
import {
  buildMissionOrderCustomerSnapshot,
  buildMissionOrderDedupeKey,
  MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE,
  toCustomerMissionOrderClaim,
} from './mission-order.contract';
import {
  TRACKED_ORDER_PROJECTION,
  claimedOrderFilter,
  combinedTrackedOrderStatus,
  normalizeClaimOrderNumber,
  trackedOrderFilter,
  trackedOrderIdentity,
} from './missing-order-tracked-order';
import { MISSING_ORDER_CLAIM_MAX_AGE_DAYS } from './missing-order-claim-window';
import { readMissingOrderClaimFields } from './missing-order-claim-fields';
import {
  assertMissingOrderEvidenceAcceptable,
  buildMissingOrderEvidenceRejection,
  isMissingOrderEvidenceEnabled,
} from './missing-order-evidence.constraints';
import {
  EvidenceImageRejectionError,
  neutralizeEvidenceImage,
} from 'src/media/image-optimizer.service';
import { AffiliateProviderRegistry } from '../affiliate/affiliate-provider.registry';
import {
  accesstradeLinkRefused,
  isUntaggedAccesstradeRow,
} from '../affiliate/member-tag';
import { isAccesstradeTrackingLink } from '../affiliate/tracking-link-authority';
import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import {
  parsePartnerProgrammeName,
  resolveCustomerOfferName,
} from './offer-display-name';
import {
  customerOfferName,
  loadLinkedBrandNames,
  withCustomerOfferName,
} from './customer-offer-names';
import {
  MARKET_DEDUPE_BRAND_SELECT,
  MARKET_DEDUPE_SELECT,
  type MarketDedupeBrand,
  type MarketDedupeCandidate,
  selectMarketDuplicateLosers,
} from './offer-market-dedupe';
import {
  type Mintability,
  type MintabilityInput,
  productAuthorityFor,
  reasonFor,
} from './mintability';
import {
  PUBLIC_OFFER_DETAIL_FIELDS,
  PUBLIC_OFFER_EXTRA_POINT_SELECT,
  PUBLIC_OFFER_LIST_SELECT,
  pickPublicOfferDetail,
  pickPublicOfferListItem,
  toPublicProductTypeRows,
} from './public-offer-fields';

const EMPTY_BRAND_PRESENTATION = {} as Brand;
/** #2839 — customer reads show the customer-facing shop name. */
const CUSTOMER_NAME = { customerName: true } as const;

/**
 * #1433 — how far back a missing-order claim may reach, in days. #3115 sets
 * it five days inside the partner's own limit; see missing-order-claim-window.
 */
export { MISSING_ORDER_CLAIM_MAX_AGE_DAYS };

/**
 * #3094 — readable 409 text for a repeat claim. Installed app builds that
 * predate the coded copy show this message as is, so it must read well alone.
 */
const MISSING_ORDER_ALREADY_TRACKED_MESSAGES: Record<
  MissingOrderTrackedStatus,
  string
> = {
  approved:
    'We already tracked this order and its cashback is approved. You do not need to file a claim.',
  pending:
    "We already tracked this order. It is waiting for the shop's confirmation, so you do not need to file a claim.",
  rejected:
    'We already tracked this order, but the shop did not approve it. A claim cannot change that.',
};
const MISSING_ORDER_ALREADY_CLAIMED_MESSAGE =
  'You already filed a claim for this order.';
/**
 * Rows the narrowing read may return. One order is a handful of order lines;
 * the identity then keeps only the rows that really are this order.
 */
const MISSING_ORDER_TRACKED_LOOKUP_LIMIT = 20;

// #498 — Top Brands rail always shows at least this many; short admin curation
// is auto-filled with the highest-conversion brands.
const MIN_TOP_BRANDS = 10;
// #3129: the card's rate reads the member-rate fields (`commission_store`,
// `product_type`) only; the partner's `commissions` are not selected.
const TOP_BRAND_CARD_FIELDS =
  'brand_id offer_id offer_name offer_name_display logo logo_desktop logo_mobile logo_circle banner banner_mobile commission_store product_type';
// Conversion-ranking window + cache for the fill (aggregation runs at most once
// per TTL, not per homepage request).
const TOP_BRAND_FILL_WINDOW_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const TOP_BRAND_FILL_CANDIDATES = 50;
const TOP_BRAND_FILL_CACHE_KEY = 'top_brand_conversion_fill_v1';
const TOP_BRAND_FILL_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

type TopBrandCard = {
  _id: string;
  offer_id: number;
  brand: string;
  logo: string;
  cashback: string;
};

/**
 * Public-card projection spreads selected fields. Convert a Mongoose document
 * first so its accessor-backed fields survive that projection.
 */
function toPlainTopBrandOffer(offer: unknown): unknown {
  if (
    offer !== null &&
    typeof offer === 'object' &&
    'toObject' in offer &&
    typeof (offer as { toObject?: unknown }).toObject === 'function'
  ) {
    return (offer as { toObject: () => unknown }).toObject();
  }
  return offer;
}

/** Map a selected/ranked offer document to a public Top Brands card. */
function toTopBrandCard(offer: unknown, canonicalBrand?: Brand): TopBrandCard {
  const row = toPlainTopBrandOffer(offer) as {
    _id: unknown;
    offer_id: number;
    offer_name: string;
    offer_name_display?: string;
    logo?: string;
    logo_desktop?: string;
    logo_mobile?: string;
    logo_circle?: string;
    banner?: string;
    banner_mobile?: string;
    commission_store?: unknown;
    product_type?: unknown;
  };
  const projected = projectIntegrationWithBrandPresentation(
    canonicalBrand ?? EMPTY_BRAND_PRESENTATION,
    row as unknown as Offer,
  ) as unknown as typeof row;
  return {
    _id: String(row._id),
    offer_id: row.offer_id,
    // #2839 — Brand name, else the display/partner name minus programme text.
    brand: resolveCustomerOfferName({
      brandName: canonicalBrand?.brand_name,
      offer_name_display: projected.offer_name_display,
      offer_name: projected.offer_name,
    }),
    logo: resolvePublicOfferLogo(projected),
    cashback: resolveOfferCashbackLabel(projected),
  };
}

/** Append fill cards (already ranked) to a curated list, up to `min`, de-duped by _id. */
function appendTopBrandFill(
  curated: TopBrandCard[],
  fill: TopBrandCard[],
  min: number,
): TopBrandCard[] {
  if (curated.length >= min) return curated;
  const seen = new Set(curated.map((card) => card._id));
  const out = [...curated];
  for (const card of fill) {
    if (out.length >= min) break;
    if (seen.has(card._id)) continue;
    seen.add(card._id);
    out.push(card);
  }
  return out;
}

function commandOwnedOfferAssets(
  offer: Record<string, unknown>,
): CommandOwnedStoredMediaAsset[] {
  const assets = new Map<string, CommandOwnedStoredMediaAsset>();
  for (const field of ['logo_asset', 'banner_asset'] as const) {
    const value = offer[field];
    if (value == null) continue;
    if (
      typeof value !== 'object' ||
      (value as { provider?: unknown }).provider !== 'r2' ||
      (value as { ownership?: unknown }).ownership !== 'command-owned' ||
      typeof (value as { owner_key?: unknown }).owner_key !== 'string' ||
      typeof (value as { owner_attempt_token?: unknown })
        .owner_attempt_token !== 'string' ||
      typeof (value as { url?: unknown }).url !== 'string' ||
      typeof (value as { bucket?: unknown }).bucket !== 'string' ||
      typeof (value as { object_key?: unknown }).object_key !== 'string' ||
      typeof (value as { sha256?: unknown }).sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test((value as { sha256: string }).sha256) ||
      typeof (value as { original_name?: unknown }).original_name !== 'string'
    ) {
      throw new ConflictException(
        'Offer contains invalid tracked media proof; deletion was refused',
      );
    }
    const asset = value as CommandOwnedStoredMediaAsset;
    assets.set(asset.object_key, asset);
  }
  return [...assets.values()];
}

// Selected for the tracking_period derivation only — never whitelisted into
// the response (pickPublicOfferDetail filters them back out).
const OFFER_DETAIL_DERIVATION_FIELDS = [
  'validation_terms',
  // Drives the confirm window in auto mode. Omitting it silently resolved
  // confirm_days to the 30-day default here while the admin preview showed the
  // partner value — the customer and the operator would read different promises.
  'payment_terms',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_days',
  'confirm_days',
  'flow_type',
  'tracking_subtitle',
  'confirm_subtitle',
  // Fetched only to project competitor_rate_labels on detail. pickPublicOfferDetail
  // still strips the raw array.
  'competitor_rates',
] as const;
const PUBLIC_OFFER_DETAIL_SELECT = [
  ...PUBLIC_OFFER_DETAIL_FIELDS,
  ...OFFER_DETAIL_DERIVATION_FIELDS,
].join(' ');

const PUBLIC_COUPON_FIELDS = [
  '_id',
  'name',
  'description',
  'code',
  'code_enabled',
  'offer_id',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'eligibility',
  'min_spend',
  'min_spend_currency',
  'max_cap',
  'max_cap_enabled',
  'max_cap_currency',
  'discount',
  'discount_type',
  'discount_currency',
  'quantity',
  'unlimited_amount_enabled',
  'one_time_use_enabled',
  'usage_per_user',
  'terms_and_conditions',
] as const;
const PUBLIC_COUPON_SELECT = [
  ...PUBLIC_COUPON_FIELDS,
  'disabled',
  'quantity_used',
].join(' ');

/**
 * Row cap for the unauthenticated cross-brand coupon browse (#2611).
 *
 * The live catalogue is well under fifty, so this never bites today. It exists
 * because an uncapped public list endpoint is what bites later, with no
 * operator between the catalogue and the response.
 *
 * Note the cap bounds the QUERY, and eligibility is applied afterwards in
 * memory, so the returned count can be lower than this. If the catalogue ever
 * approaches this number, that is the signal to add real pagination rather
 * than to raise the cap — past a few hundred an unfiltered list stops being
 * browsable anyway, and a coupon taxonomy becomes the better answer.
 */
const PUBLIC_COUPON_BROWSE_LIMIT = 200;

/** The app requests favorites 100 at a time (`favoriteResource.ts`). */
const FAVORITES_MAX_PAGE_SIZE = 100;

function parseBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return fallback;
}

function parseOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** A KOL, Bonus or Non-deeplinkable sub-programme of a shop (offer-market-dedupe rule 5). */
function isNarrowerProgramme(offer: {
  offer_name?: unknown;
  offer_name_display?: unknown;
}): boolean {
  const name = (value: unknown) => (typeof value === 'string' ? value : '');
  return (
    parsePartnerProgrammeName(name(offer.offer_name)).limitedProgramme ||
    parsePartnerProgrammeName(name(offer.offer_name_display)).limitedProgramme
  );
}

/**
 * Optional cashback-tracking-period fields on Create Brand. Absent keys are
 * omitted so schema defaults apply; present valid values are persisted.
 */
function parseTrackingPeriodCreateFields(
  body: Record<string, any>,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  const mode = body.tracking_period_mode;
  if (mode === 'auto' || mode === 'manual') {
    fields.tracking_period_mode = mode;
  }
  if (mode === 'manual') {
    // Same validator the admin update path uses: absent means "use the default",
    // but a supplied-yet-invalid value is a 400 rather than a silent fallback.
    const trackingDays = coerceOptionalDayCount(
      body.tracking_days,
      'tracking_days',
    );
    const confirmDays = coerceOptionalDayCount(
      body.confirm_days,
      'confirm_days',
    );
    if (trackingDays !== undefined) fields.tracking_days = trackingDays;
    if (confirmDays !== undefined) fields.confirm_days = confirmDays;
  }
  if (body.flow_type === 'two_step' || body.flow_type === 'three_step') {
    fields.flow_type = body.flow_type;
  }
  if (typeof body.tracking_subtitle === 'string') {
    fields.tracking_subtitle = parseBoundedOptionalText(
      body.tracking_subtitle,
      'tracking_subtitle',
      MAX_TRACKING_SUBTITLE_LENGTH,
    );
  }
  if (typeof body.confirm_subtitle === 'string') {
    fields.confirm_subtitle = parseBoundedOptionalText(
      body.confirm_subtitle,
      'confirm_subtitle',
      MAX_TRACKING_SUBTITLE_LENGTH,
    );
  }
  return fields;
}

const COUPON_OPTIONAL_STRING_FIELDS = [
  'description',
  'code',
  'start_time',
  'end_time',
  'eligibility',
  'min_spend',
  'min_spend_currency',
  'max_cap_currency',
  'discount_currency',
  'id',
  'link',
  'terms_and_conditions',
] as const;

const COUPON_OPTIONAL_BOOLEAN_FIELDS = [
  'code_enabled',
  'max_cap_enabled',
  'unlimited_amount_enabled',
  'one_time_use_enabled',
] as const;

const COUPON_OPTIONAL_NUMBER_FIELDS = [
  'max_cap',
  'discount',
  'quantity',
  'usage_per_user',
] as const;

function invalidCouponField(field: string): never {
  throw new BadRequestException(`Invalid coupon field: ${field}`);
}

/**
 * #3960: a coupon save records who saved it, so a call with no admin identity
 * is refused before anything is read or written. apps/api compiles with
 * strictNullChecks off, so a required `actor` does not stop an explicit
 * `undefined`.
 */
function assertCouponActorId(actorId: string | undefined): void {
  if (typeof actorId !== 'string' || !actorId.trim()) {
    throw new UnauthorizedException(
      'Your admin session is missing an identity. Please sign in again.',
    );
  }
}

function assertCouponUpdateRuntimeShape(body: UpdateCouponDto): void {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Invalid coupon payload');
  }
  for (const field of COUPON_OPTIONAL_STRING_FIELDS) {
    const value = body[field];
    if (value !== undefined && typeof value !== 'string') {
      invalidCouponField(field);
    }
  }
  for (const field of COUPON_OPTIONAL_BOOLEAN_FIELDS) {
    const value = body[field];
    if (value !== undefined && typeof value !== 'boolean') {
      invalidCouponField(field);
    }
  }
  for (const field of COUPON_OPTIONAL_NUMBER_FIELDS) {
    const value = body[field];
    if (value === undefined) continue;
    if (parseOptionalNumber(value) === null) invalidCouponField(field);
  }
  if (
    body.disabled !== undefined &&
    typeof body.disabled !== 'boolean' &&
    body.disabled !== ('true' as never) &&
    body.disabled !== ('false' as never)
  ) {
    invalidCouponField('disabled');
  }
  if (
    body.discount_type !== undefined &&
    body.discount_type !== 'percent' &&
    body.discount_type !== 'cash'
  ) {
    invalidCouponField('discount_type');
  }
}

function couponCalendarDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value.trim().match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
}

const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

function couponBangkokBoundary(
  dateValue: unknown,
  timeValue: unknown,
  endOfDay: boolean,
): number | null {
  const date = couponCalendarDate(dateValue);
  const dateMatch = date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) return null;

  const time = typeof timeValue === 'string' ? timeValue.trim() : '';
  const timeMatch = time.match(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
  if (time && !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = timeMatch ? Number(timeMatch[1]) : endOfDay ? 23 : 0;
  const minute = timeMatch ? Number(timeMatch[2]) : endOfDay ? 59 : 0;
  const second = timeMatch?.[3]
    ? Number(timeMatch[3])
    : !timeMatch && endOfDay
      ? 59
      : 0;
  const millisecond = !timeMatch && endOfDay ? 999 : 0;
  const timestamp =
    Date.UTC(year, month - 1, day, hour, minute, second, millisecond) -
    BANGKOK_UTC_OFFSET_MS;

  // Date.UTC normalizes impossible dates (for example 31 February). Reject
  // those rather than silently shifting a coupon's availability window.
  const bangkokLocal = new Date(timestamp + BANGKOK_UTC_OFFSET_MS);
  if (
    bangkokLocal.getUTCFullYear() !== year ||
    bangkokLocal.getUTCMonth() !== month - 1 ||
    bangkokLocal.getUTCDate() !== day
  ) {
    return null;
  }
  return timestamp;
}

function isPublicCouponEligible(
  coupon: Record<string, any>,
  now: Date,
): boolean {
  const start = couponBangkokBoundary(
    coupon.start_date,
    coupon.start_time,
    false,
  );
  const end = couponBangkokBoundary(coupon.end_date, coupon.end_time, true);
  const nowTime = now.getTime();
  if (
    parseBoolean(coupon.disabled) ||
    start === null ||
    end === null ||
    !Number.isFinite(nowTime) ||
    start > nowTime ||
    end < nowTime
  ) {
    return false;
  }

  const quantity = parseOptionalNumber(coupon.quantity) ?? 0;
  const quantityUsed = parseOptionalNumber(coupon.quantity_used) ?? 0;
  const unlimitedAmountEnabled =
    coupon.unlimited_amount_enabled === undefined
      ? quantity <= 0
      : parseBoolean(coupon.unlimited_amount_enabled);
  return unlimitedAmountEnabled || (quantity > 0 && quantityUsed < quantity);
}

function pickPublicCoupon(coupon: Record<string, any>) {
  const result = PUBLIC_COUPON_FIELDS.reduce<Record<string, any>>(
    (acc, field) => {
      if (coupon[field] !== undefined) acc[field] = coupon[field];
      return acc;
    },
    {},
  );
  const code = typeof coupon.code === 'string' ? coupon.code.trim() : '';
  const quantity = parseOptionalNumber(coupon.quantity) ?? 0;
  const quantityUsed = parseOptionalNumber(coupon.quantity_used) ?? 0;
  const codeEnabled =
    coupon.code_enabled === undefined
      ? Boolean(code)
      : parseBoolean(coupon.code_enabled);
  result.code_enabled = codeEnabled;
  result.code = codeEnabled ? code : '';
  if (coupon.one_time_use_enabled !== undefined) {
    result.one_time_use_enabled = parseBoolean(coupon.one_time_use_enabled);
  }
  result.unlimited_amount_enabled =
    coupon.unlimited_amount_enabled === undefined
      ? quantity <= 0
      : parseBoolean(coupon.unlimited_amount_enabled);
  if (coupon.max_cap_enabled !== undefined) {
    result.max_cap_enabled = parseBoolean(coupon.max_cap_enabled);
  }
  const populatedOffer =
    coupon.offer_id && typeof coupon.offer_id === 'object'
      ? coupon.offer_id
      : null;
  // #3130 — whether a code-less coupon can be used, never the URL itself. The
  // offer's `tracking_link` carries no member tag: the coupon's Use button asks
  // the signed-in mint for a member-tagged link, so the populated link is read
  // here and never leaves.
  result.link_available = false;
  if (populatedOffer) {
    // `logo_circle` is only populated by the cross-brand browse (#2611), where
    // the list has to say whose coupon each row is. Absent fields are skipped
    // below, so the single-brand read's payload is unchanged.
    result.offer_id = [
      '_id',
      'offer_name',
      'offer_name_display',
      'logo_circle',
    ].reduce<Record<string, unknown>>((offer, field) => {
      if (populatedOffer[field] !== undefined) {
        offer[field] = populatedOffer[field];
      }
      return offer;
    }, {});
    result.link_available = Boolean(
      safeCouponDestination(populatedOffer.tracking_link),
    );
  }
  result.remaining_quantity = result.unlimited_amount_enabled
    ? null
    : Math.max(0, quantity - quantityUsed);
  return result;
}

function safeCouponDestination(value: unknown): string | null {
  return safeTrackingUrlOrNull(value);
}

function parseBoundedOptionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | undefined {
  const text = String(value ?? '').trim();
  if (text.length > maxLength) {
    throw new BadRequestException(
      `${field} must be ${maxLength} characters or fewer`,
    );
  }
  return text || undefined;
}

function slugifyOfferLookup(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

function offerOwnerIdForRequestKey(requestKey: string): Types.ObjectId {
  return new Types.ObjectId(
    createHash('sha256')
      .update(`gogocash:offer-create-owner:v1:${requestKey}`)
      .digest('hex')
      .slice(0, 24),
  );
}

function stableOfferNumericId(ownerId: Types.ObjectId): number {
  return Number.parseInt(ownerId.toHexString().slice(0, 12), 16);
}

function offerUploadIdentity(file: Express.Multer.File | undefined) {
  if (!file) return null;
  const buffer = Buffer.isBuffer(file.buffer) ? file.buffer : undefined;
  return {
    original_name: String(file.originalname ?? ''),
    content_type: String(file.mimetype ?? ''),
    size: Number.isSafeInteger(file.size) && file.size >= 0 ? file.size : null,
    ...(buffer
      ? { sha256: createHash('sha256').update(buffer).digest('hex') }
      : {}),
  };
}

function parseProductTypeRows(value: unknown): any[] {
  return parseProductTypeRowsField(value) ?? [];
}

/** POST /offer/my-offers page size: the app asks for 10. */
const MY_OFFERS_DEFAULT_LIMIT = 10;
const MY_OFFERS_MAX_LIMIT = 50;

/** #4968: the shop detail's terms category read; a slow read names none. */
const TERMS_CATEGORY_READ_MAX_TIME_MS = 2_000;

/**
 * #3130 — `POST /offer/my-offers` lists the member's own links, and the
 * profile's My offers screen lets them copy one. A minted row's `deeplink` is
 * the provider's member-tagged link. An Xtra click row (`XTRA_CLICK_SOURCE`)
 * stores the shop's shared pre-minted link without the member tag
 * (`registerXtraClick` adds it only to its own response), so the row gets the
 * same `aff_sub` here. A stored link that is not a safe http(s) URL is left
 * out rather than served. #3111: so is an AccessTrade quicklink row's link,
 * which carries no member tag and has no slot this code could add one to.
 */
function withMemberTaggedXtraClickLink<
  T extends { source?: string; deeplink?: string; destination_url?: string },
>(row: T, userId: Types.ObjectId): T {
  if (isUntaggedAccesstradeRow(row)) {
    // #3111 — an AccessTrade quicklink row: its link carries no member tag
    // and cannot be tagged here, so it is left out rather than served.
    const { deeplink: _untagged, ...rest } = row;
    return rest as T;
  }
  if (row.source !== XTRA_CLICK_SOURCE) return row;
  const { deeplink, ...rest } = row;
  const safe = safeTrackingUrlOrNull(deeplink);
  if (!safe) return rest as T;
  const tagged = new URL(safe);
  tagged.searchParams.set('aff_sub', `user_id:${userId.toHexString()}`);
  return { ...rest, deeplink: tagged.toString() } as T;
}
@Injectable()
export class OfferService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OfferService.name);

  constructor(
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Category.name) private categoryModel: Model<Category>,
    @InjectModel(Coupon.name) private couponModel: Model<Coupon>,
    @InjectModel(FavoriteOffer.name)
    private favoriteOfferModel: Model<FavoriteOffer>,
    @InjectModel(Banner.name)
    private bannerModel: Model<Banner>,
    @InjectModel(ALL_BRAND_BANNER_MODEL)
    private allBrandBannerModel: Model<Banner>,
    @InjectModel(TopBrandConfig.name)
    private topBrandConfigModel: Model<TopBrandConfig>,
    @InjectModel(LandingRailConfig.name)
    private landingRailConfigModel: Model<LandingRailConfig>,
    @InjectModel(MissionOrder.name)
    private missionOrderModel: Model<MissionOrder>,
    @InjectModel(Quest.name) private questModel: Model<Quest>,
    @InjectModel(FeaturedSearchTerm.name)
    private featuredSearchModel: Model<FeaturedSearchTerm>,
    @InjectModel(SearchBoostRule.name)
    private searchBoostModel: Model<SearchBoostRule>,
    @InjectModel(SearchBlacklist.name)
    private searchBlacklistModel: Model<SearchBlacklist>,
    private readonly storedMediaService: StoredMediaService,
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly policyMediaWrite: PolicyMediaWriteService,
    private readonly policyMediaRegistry: PolicyMediaAssetRegistryService,
    private readonly policyMediaCleanup: PolicyMediaCleanupService,
    // #498 — conversion counts drive the Top Brands min-10 auto-fill ranking.
    // Placed at the end of the required params so positional test construction
    // stays aligned.
    @InjectModel(Conversion.name)
    private conversionModel: Model<Conversion>,
    @Inject(CACHE_MANAGER) private cacheManager: Cache,
    @Optional()
    @InjectModel(SPECIFIC_PAGE_BANNER_MODEL)
    private specificPageBannerModel?: Model<Banner>,
    @Optional() private readonly analytics?: AnalyticsService,
  ) {}

  /**
   * Resolves whether an offer's `source` has a registered affiliate provider —
   * the half of mintability no Mongo filter can express.
   *
   * Property-injected rather than added to the constructor because this
   * constructor's arity is load-bearing: `policy-category-integrity.e2e-spec.ts`
   * builds the service positionally, and appending a parameter would have to sit
   * after two @Optional() ones, where TypeScript forbids a required parameter.
   *
   * Not @Optional(): OfferModule imports AffiliateModule, which exports this, so
   * a resolution failure is a wiring bug that should fail boot loudly rather than
   * leave a feature silently doing nothing. Positional test construction leaves
   * it undefined, which `attachMintability` treats as "skip the field".
   */
  @Inject(AffiliateProviderRegistry)
  private readonly affiliateProviders!: AffiliateProviderRegistry;

  @Optional()
  @Inject(AdminActivityService)
  private readonly adminActivity?: AdminActivityService;

  /**
   * #3112 — tap history for the programme delete guard. Property-injected for
   * the constructor-arity reason given on `affiliateProviders`. Not
   * @Optional(): OfferModule registers the model, and a guard that silently
   * skipped taps would let a programme with history be deleted.
   */
  @InjectModel(TrackingTap.name)
  private readonly trackingTapModel!: Model<TrackingTap>;

  /**
   * Live country registry for public CMS `?country=` accept. Optional so
   * positional unit construction keeps working; missing → seed fallback.
   */
  @Optional()
  @Inject(CountriesService)
  private readonly countries?: CountriesService;

  private async registeredCmsCodes(): Promise<readonly string[]> {
    if (!this.countries) {
      return SEEDED_COUNTRY_CODES;
    }
    try {
      return await this.countries.listIso2Codes();
    } catch {
      return SEEDED_COUNTRY_CODES;
    }
  }

  /**
   * Resolves `can_mint` by asking Mongo which of these ids satisfy the shared
   * liveness rule, then ANDing that with a registered provider for the row's
   * source. The boolean is therefore produced by the same query engine
   * evaluating the same constant the mint's own `findOne` uses — not equivalent
   * by test, not equivalent by construction, the same evaluation.
   *
   * `reason` is advisory by contrast: a wrong reason mislabels a badge that is
   * still correctly shown, whereas a wrong boolean would hide it.
   *
   * One primary-key `$in` lookup per admin page. If it throws, or the registry
   * is absent because the service was constructed positionally in a test, the
   * offers are returned untouched — a missing badge is recoverable, an unusable
   * Brands screen is not.
   */
  private async attachMintability<T extends { _id: unknown }>(
    offers: T[],
  ): Promise<(T & { mintability?: Mintability })[]> {
    if (!offers.length || !this.affiliateProviders) return offers;
    let liveIds: Set<string>;
    try {
      const live = await this.offerModel
        .find({
          _id: mongoose.trusted({ $in: offers.map((offer) => offer._id) }),
          ...ACTIVE_OFFER_FILTER,
        })
        .select('_id')
        .lean();
      liveIds = new Set(live.map((row) => String(row._id)));
    } catch {
      return offers;
    }
    return offers.map((offer) => {
      const source = String((offer as { source?: unknown }).source ?? '');
      const hasProvider = this.affiliateProviders.providerFor(source) != null;
      return {
        ...offer,
        mintability: {
          can_mint: liveIds.has(String(offer._id)) && hasProvider,
          reason: reasonFor(offer as MintabilityInput, hasProvider),
          // Reported alongside `can_mint`, not folded into it: an offer with no
          // reviewed domains still mints whenever the member's URL shares a host
          // with `preview_url` (#1835). It is a warning about WHICH urls will be
          // accepted, which no existing field expressed.
          product_authority: productAuthorityFor(
            offer as Parameters<typeof productAuthorityFor>[0],
          ),
        },
      };
    });
  }

  /**
   * One-shot index migration: the former `{ offer_id: 1 }` unique index becomes
   * a compound `{ source, offer_id }` after the Optimise integration. Drop the
   * legacy index on startup if it still exists so Mongoose can create the new
   * compound index cleanly. Idempotent — a no-op once the migration has run.
   *
   * Deferred so Cloud Run can bind PORT before the first Mongo round-trip.
   */
  onApplicationBootstrap(): void {
    void this.migrateLegacyOfferIndex();
  }

  private async migrateLegacyOfferIndex(): Promise<void> {
    try {
      const indexes = await this.offerModel.collection.indexes();
      const legacy = indexes.find((idx) => idx.name === 'offer_id_1');
      if (legacy) {
        await this.offerModel.collection.dropIndex('offer_id_1');
        this.logger.log(
          'Dropped legacy `offer_id_1` unique index; compound `source_1_offer_id_1` will be created by Mongoose.',
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Offer index migration check skipped: ${msg}`);
    }
  }
  async findAll(
    page: number,
    limit: number,
    search: string,
    categories: string,
    country?: string,
    admin = false,
    /** Admin-only curation filters. Ignored on public (`admin=false`) calls. */
    adminFilters: {
      status?: string;
      source?: string;
      market?: string;
      countrySet?: AdminCountrySet;
    } = {},
  ) {
    const filter: any = {};
    let listCountry = country;
    if (
      admin &&
      adminFilters.countrySet &&
      !isHqCountrySet(adminFilters.countrySet)
    ) {
      const countryClamp = clampRequestedCountry(
        country,
        adminFilters.countrySet,
      );
      const marketClamp = clampRequestedMarket(
        adminFilters.market,
        adminFilters.countrySet,
      );
      if (
        countryClamp.kind === 'empty' ||
        marketClamp.kind === 'empty' ||
        adminFilters.countrySet.length === 0
      ) {
        return { page, limit, total: 0, totalPages: 0, data: [] };
      }
      if (countryClamp.kind === 'value') listCountry = countryClamp.value;
    }
    if (search) {
      const safeSearch = escapeRegexLiteral(search);
      const trimmedSearch = search.trim();
      const orConditions: Record<string, unknown>[] = [
        { offer_name: mongoose.trusted({ $regex: safeSearch, $options: 'i' }) },
        {
          offer_name_display: mongoose.trusted({
            $regex: safeSearch,
            $options: 'i',
          }),
        },
        ...(admin
          ? [
              {
                partner_display_name: mongoose.trusted({
                  $regex: safeSearch,
                  $options: 'i',
                }),
              },
            ]
          : []),
        { categories: mongoose.trusted({ $regex: safeSearch, $options: 'i' }) },
        {
          lookup_value: mongoose.trusted({ $regex: safeSearch, $options: 'i' }),
        },
        { countries: mongoose.trusted({ $regex: safeSearch, $options: 'i' }) },
      ];
      const numericOfferId = Number.parseInt(trimmedSearch, 10);
      if (
        trimmedSearch.length > 0 &&
        String(numericOfferId) === trimmedSearch
      ) {
        orConditions.push({ offer_id: numericOfferId });
      }
      if (
        Types.ObjectId.isValid(trimmedSearch) &&
        trimmedSearch.length === 24
      ) {
        orConditions.push({ _id: new Types.ObjectId(trimmedSearch) });
      }
      filter.$or = orConditions;
    }
    if (categories) {
      // #438 — match partner feed `categories` OR an enabled admin brand-category
      // display override. Admin-assigned Electronics brands were invisible in
      // customer category browse when only the display tag was set.
      const categoryClause = offerCategoryClause(categories);
      if (!Array.isArray(filter.$and)) {
        filter.$and = [];
      }
      filter.$and.push(categoryClause);
    }
    // #1891 — the country filter matches the dual-written `countries_iso`
    // tokens OR the legacy `countries` list. Both arms, never the indexed one
    // alone: reading the derived field by itself before the backfill lands
    // empties the catalogue rather than slowing it down. The app sends ISO-2
    // while Involve offers store full names, and both spellings canonicalise
    // through `toIso2Server`, folding in the International/Global markers so
    // those offers still match every market (#728). See
    // `countryEligibilityClause`.
    const countryClause = countryEligibilityClause(listCountry);
    if (countryClause) {
      if (!Array.isArray(filter.$and)) {
        filter.$and = [];
      }
      filter.$and.push(countryClause);
    }
    if (!admin) {
      Object.assign(filter, customerLiveOfferClauses());
    } else {
      if (adminFilters.status) {
        filter.status = adminFilters.status;
      }
      if (adminFilters.source) {
        filter.source = adminFilters.source;
      }
      // #1890 — the shared admin market scope. An offer has no `market` of its
      // own; it belongs to a market by the countries it lists, so this reads the
      // indexed `countries_iso` multikey. The legacy `countries` regex OR arm is
      // gone as of the #1891 contract phase: the backfill reached 262/262 rows,
      // both shapes returned identical result sets on live data, and the arm was
      // what kept the query off the index entirely (`keysExamined: 0`).
      const scopeClause = countrySetInClause(adminFilters.countrySet ?? 'all');
      if (scopeClause) {
        if (!Array.isArray(filter.$and)) {
          filter.$and = [];
        }
        filter.$and.push(scopeClause);
      }
      const marketFilter = parseMarketListFilter(adminFilters.market);
      if (marketFilter) {
        if (!Array.isArray(filter.$and)) {
          filter.$and = [];
        }
        filter.$and.push({
          // `International`/`Global` offers are sold in every market and must
          // not vanish when one is selected (#728).
          countries_iso: mongoose.trusted({
            $in: [marketFilter, 'INTERNATIONAL', 'GLOBAL'],
          }),
        });
      }
    }
    // #2839 — one card per shop in a market. Excluded in the query, not the
    // page, so pagination and `total` agree. Rules: offer-market-dedupe.ts.
    let listFilter = filter;
    if (!admin && listCountry) {
      const losers = await this.findMarketDuplicateLosers(filter, listCountry);
      if (losers.length)
        listFilter = { ...filter, _id: mongoose.trusted({ $nin: losers }) };
    }
    let listQuery = this.offerModel.find(listFilter);
    if (!admin) {
      // Follow-up to #2842 — named fields only (`PUBLIC_OFFER_LIST_FIELDS`),
      // so a field added to the Offer schema later stays private by default.
      listQuery = listQuery.select(PUBLIC_OFFER_LIST_SELECT);
    }
    if (admin) {
      listQuery = listQuery.sort({
        datetime_created: -1,
        offer_name_display: 1,
        offer_name: 1,
      });
    } else {
      // #2841 — unique key, so pages are stable; keeps the "All" insertion order (#437).
      listQuery = listQuery.sort({ _id: 1 });
    }
    const data = await listQuery
      .skip((page - 1) * limit)
      .limit(limit)
      .exec();
    const rankedData =
      !admin && search
        ? await this.rankPublicSearchResults(search, data)
        : data;
    const presented = await this.projectLinkedBrandPresentation(rankedData, {
      preserveAdminPartnerFallback: admin,
      customerName: !admin,
    });
    const tagged = admin
      ? presented
      : await this.withAutoBrandCardTags(presented);
    // Admin only. `mintability` must never appear on a customer response.
    const presentedData = admin
      ? await this.attachMintability(tagged)
      : tagged.map((offer) =>
          pickPublicOfferListItem(offer as unknown as Record<string, any>),
        );
    const total = await this.offerModel.countDocuments(listFilter);
    const totalPages = Math.ceil(total / limit);
    return { page, limit, total, totalPages, data: presentedData };
  }

  /**
   * #2839 — the `_id`s of same-shop duplicates in one market's public list.
   * Reads a narrow projection of every row the list filter matches (the live
   * catalogue is a few hundred rows) plus their enabled Brands' names and
   * main-link picks, so a Brand's main link for the market is never hidden.
   */
  private async findMarketDuplicateLosers(
    filter: Record<string, unknown>,
    country: string,
  ): Promise<string[]> {
    const rows = (await this.offerModel
      .find(filter)
      .select(MARKET_DEDUPE_SELECT)
      .lean()) as unknown as MarketDedupeCandidate[];
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const brandIds = [
      ...new Set(
        rows
          .map((row) => row.brand_id)
          .filter((id) => Boolean(id))
          .map((id) => String(id)),
      ),
    ];
    const brands = brandIds.length
      ? ((await this.brandModel
          .find({
            _id: mongoose.trusted({ $in: brandIds }),
            disabled: mongoose.trusted({ $ne: true }),
          } as any)
          .select(MARKET_DEDUPE_BRAND_SELECT)
          .lean()) as unknown as Array<MarketDedupeBrand & { _id: unknown }>)
      : [];
    const brandById = new Map<string, MarketDedupeBrand>(
      (brands ?? []).map((brand) => [String(brand._id), brand]),
    );
    return selectMarketDuplicateLosers(rows, country, brandById);
  }

  private async rankPublicSearchResults(
    search: string,
    offers: OfferDocument[],
  ) {
    const normalizedQuery = search.trim().toLowerCase();
    if (!normalizedQuery) {
      return offers;
    }

    const [blacklist, boosts, featured] = await Promise.all([
      this.searchBlacklistModel.find().lean(),
      this.searchBoostModel
        .find({ is_active: mongoose.trusted({ $ne: false }) })
        .lean(),
      this.featuredSearchModel
        .find({ is_active: mongoose.trusted({ $ne: false }) })
        .sort({ sort_order: 1 })
        .lean(),
    ]);

    if (
      blacklist.some((entry) =>
        normalizedQuery.includes(String(entry.term).toLowerCase()),
      )
    ) {
      return [];
    }

    const filtered = offers.filter((offer) => {
      const haystack =
        `${offer.offer_name_display ?? ''} ${offer.offer_name ?? ''} ${offer.categories ?? ''}`.toLowerCase();
      return !blacklist.some((entry) =>
        haystack.includes(String(entry.term).toLowerCase()),
      );
    });
    const featuredTerms = featured.map((entry) =>
      String(entry.term).toLowerCase(),
    );

    return rankOffersWithSearchRules(
      normalizedQuery,
      filtered,
      boosts.map((rule) => ({
        offerId: String(rule.offer_id),
        treatment:
          rule.treatment === 'pinned' || rule.treatment === 'blocked'
            ? rule.treatment
            : 'boost',
        keywords: normalizeSearchRuleKeywords(rule.keywords),
        weight: Number(rule.weight ?? rule.boost_weight ?? 1),
        active: rule.is_active !== false,
      })),
      featuredTerms,
    );
  }

  /**
   * #1093: every brand a customer may file a Missing Conversions claim against.
   *
   * Two things separate this from public browse (`findAll`):
   *
   * 1. **Non-live brands are included.** A claim is filed against a past
   *    purchase; the brand may have been disabled since. Browse must keep hiding
   *    them, so this cannot be a flag on `findAll`.
   * 2. **No pagination, deterministic order.** Browse has no sort on the public
   *    branch, so its `limit=80` page-1 was an arbitrary slice of natural order,
   *    which is why Shopee and Lazada were missing from the dropdown. Sorted by
   *    the name the member sees, the whole list ships so the client can
   *    type-to-filter without a round trip per keystroke.
   *
   * The name is the one the member saw in the app (#2839, #2872): the linked,
   * enabled Brand's name, else the display or partner name without programme
   * text. Rows that share that name collapse to one. A live variant beats a
   * retired one. Between equally live variants the main programme beats a
   * narrower KOL, Bonus or Non-deeplinkable one, so a claim with no tap names
   * the main shop.
   *
   * Projection is name-only: no tracking links, no commission, nothing that
   * would let this route stand in for a browse card.
   *
   * Region-filtered exactly like browse: the reachable set is what the customer
   * could have shopped in-app, and it collapses per-country brand variants that
   * would otherwise render as duplicate labels.
   */
  async listClaimBrandOptions(country?: string) {
    const filter: Record<string, unknown> = {};
    // Same country clause as browse (#1891) — the claim dropdown is the
    // reachable set, so the two paths cannot drift apart. That includes the
    // legacy regex arm: on an un-backfilled catalogue this dropdown would
    // otherwise be empty, and a member with a real missing order would have
    // nothing to select.
    const countryClause = countryEligibilityClause(country);
    if (countryClause) {
      filter.$and = [countryClause];
    }

    const rows = await this.offerModel
      .find(filter)
      .select('offer_name_display offer_name disabled status brand_id')
      .sort({ offer_name_display: 1, offer_name: 1 })
      .lean();
    // #2839: the shop name the member sees. Two rows that show the same name
    // ("Adidas" and "Adidas MY - CPS") collapse to one option below.
    const brandNames = await loadLinkedBrandNames(this.brandModel, rows);

    const byBrand = new Map<
      string,
      { option: MissingOrderBrandOption; narrower: boolean }
    >();
    for (const row of rows) {
      const offer = row as unknown as {
        _id: unknown;
        disabled?: boolean;
        status?: string;
      };
      const brand = customerOfferName(row, brandNames);
      if (!brand) {
        continue;
      }
      const live =
        offer.disabled !== true &&
        offer.status !== 'pending_review' &&
        offer.status !== 'rejected';
      const narrower = isNarrowerProgramme(row);
      const key = brand.toLowerCase();
      const existing = byBrand.get(key);
      if (existing) {
        // A live variant is the better claim target when a brand has several.
        // Between equally live variants, the main programme beats a narrower
        // one: "(" sorts before "-", so a live KOL row would otherwise win.
        const better =
          (live && !existing.option.live) ||
          (live === existing.option.live && existing.narrower && !narrower);
        if (!better) {
          continue;
        }
      }
      byBrand.set(key, {
        option: { id: String(offer._id), brand, live },
        narrower,
      });
    }

    // The shown name can sort differently from the stored one, so order by what
    // the member reads. Stable: equal names keep the query's order.
    const data = [...byBrand.values()]
      .map((entry) => entry.option)
      .sort((left, right) =>
        left.brand.localeCompare(right.brand, 'en', { sensitivity: 'base' }),
      );
    return { data };
  }

  async getFeaturedSearchTerms() {
    const data = await this.featuredSearchModel
      .find({ is_active: mongoose.trusted({ $ne: false }) })
      .sort({ sort_order: 1 })
      .lean();
    return { data };
  }

  async findAllExtra() {
    // The customer catalogue rule, the same one `findAll` applies, so the
    // cashback guard (#2874) cannot be missed here.
    const filter: any = customerLiveOfferClauses();
    filter.extra_store = true;

    const dataExtra = await this.offerModel
      .find(filter)
      .select(PUBLIC_OFFER_LIST_SELECT)
      .sort({ extra_store_sort: 1 })
      .lean();

    const presented = await this.projectLinkedBrandPresentation(
      dataExtra,
      CUSTOMER_NAME,
    );
    const tagged = await this.withAutoBrandCardTags(presented);
    return tagged.map((offer) =>
      pickPublicOfferListItem(offer as unknown as Record<string, any>),
    );
  }

  async findOne(id: string) {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const offer = await this.offerModel
      .findOne({
        _id: id,
        ...ACTIVE_OFFER_FILTER,
        // #2156 — paste-URL / `source: 'manual'` rows cannot mint. Shop
        // detail must 404 them the same way the list already omits dead
        // Involve inventory, or a cached/deeplinked id keeps sending
        // members into a 100% failing activate.
        source: mongoose.trusted({ $ne: 'manual' }),
        // Wave A — refuse cards whose mint triple cannot resolve. A row can
        // pass every other gate and still burn /deeplink/generate when
        // offer_id / merchant_id are missing or non-positive.
        offer_id: mongoose.trusted({ $type: 'number', $gt: 0 }),
        merchant_id: mongoose.trusted({ $type: 'number', $gt: 0 }),
      } as any)
      .select(PUBLIC_OFFER_DETAIL_SELECT)
      .lean();
    const [presentedOffer] = await this.withAutoBrandCardTags(
      await this.projectLinkedBrandPresentation([offer], CUSTOMER_NAME),
    );
    const picked = pickPublicOfferDetail(
      presentedOffer as Record<string, any> | null,
    );
    if (!picked) {
      return null;
    }
    // Derived tracking windows are the only tracking-period data customers
    // see; the raw mode/day/validation fields stay admin-only.
    // competitor_rate_labels is a detail-only projection; list GET /offer
    // still omits competitor_rates entirely.
    const termsCategoryId = await this.followedTermsCategoryId(
      offer as Record<string, any>,
    );
    return {
      ...picked,
      ...(termsCategoryId ? { policy_category_id: termsCategoryId } : {}),
      tracking_period: resolveTrackingPeriod(offer as Record<string, any>),
      competitor_rate_labels: publicCompetitorRateLabels(
        (offer as Record<string, any> | null)?.competitor_rates,
      ),
    };
  }

  /**
   * #4968 (founder decision, 1 Nov 2026): a brand with no terms pick follows
   * its own category. The app reads a category's terms only when
   * `policy_category_id` is set, so for such a brand the shop detail names
   * the active category of its own name (`ownTermsCategoryName`), first in
   * display order, and the app then reads that category's current terms. A
   * picked category or custom terms is returned as stored; nothing is
   * written. A failed or slow category read leaves the shop page as it was
   * before.
   */
  private async followedTermsCategoryId(
    offer: Record<string, any>,
  ): Promise<string | null> {
    if (pickedTermsCategoryId(offer)) return null;
    // The app shows a brand's own text before any category terms, so a brand
    // with text names no category: no read here, and no extra call from the
    // app to the rate-limited GET /policy/category/:id (#4968 F8).
    if (
      typeof offer.custom_terms === 'string' &&
      offer.custom_terms.trim() !== ''
    ) {
      return null;
    }
    const name = ownTermsCategoryName(offer);
    if (!name) return null;
    try {
      const matches: Array<{
        _id: unknown;
        sort_order?: number | null;
        createdAt?: Date;
      }> = await this.categoryModel
        .find({
          ...this.activeCategoryFilter(''),
          name: sameCategoryNameFilter(name),
        })
        .select('_id name sort_order createdAt')
        .maxTimeMS(TERMS_CATEGORY_READ_MAX_TIME_MS)
        .lean();
      const [first] = [...matches].sort(compareCategoriesByDisplayOrder);
      return first ? String(first._id) : null;
    } catch (error) {
      this.logger.warn(
        `terms_category_not_resolved offer=${String(offer._id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
      return null;
    }
  }

  /** Full offer detail for authenticated admin editors only. */
  async findOneAdmin(id: string, access: AdminGeoAccess = HQ_ACCESS) {
    if (!Types.ObjectId.isValid(id)) {
      return null;
    }
    const offer = await this.offerModel.findById(id).lean();
    if (!offer) {
      return offer;
    }
    assertOfferReadable(tokensFromOffer(offer), access.countrySet);
    // The brand edit screen fetches this route, not the list, so the badge there
    // depends on this call site carrying the field.
    const [withMintability] = await this.attachMintability([offer]);
    // #5438 slice 3: a held partner currency only while the guard keeps one.
    return withHeldPartnerCurrencyShown(
      withMintability,
      capCurrencyGuardMode(),
    );
  }

  /** Permanent delete with a durable, globally fenced media cleanup replay. */
  async removeOffer(
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
    actor?: { id: string; label: string },
  ): Promise<{
    message: string;
    media_cleanup_pending?: boolean;
    media_cleanup_request_key?: string;
  }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException('Offer not found');
    }
    // HQ tests and the missing-offer replay path must not consume an extra
    // findById. Load only when a country/region write needs a geo assert, or
    // when an actor is present so we can append activity after the delete.
    let existing: {
      countries_iso?: readonly string[] | null;
      countries?: string | null;
    } | null = null;
    if (!isHqCountrySet(access.countrySet) || actor?.id) {
      existing = await this.offerModel.findById(id).lean();
      if (!isHqCountrySet(access.countrySet)) {
        if (!existing) {
          throw new NotFoundException('Offer not found');
        }
        assertOfferWritable(tokensFromOffer(existing), access);
      }
    }
    const result = await this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        const offerObjectId = new Types.ObjectId(id);
        const target = await this.offerModel.findById(id).lean();
        if (target) {
          await this.assertOfferMayBeDeleted(
            offerObjectId,
            target as unknown as Record<string, unknown>,
          );
        }
        const deletedOffer = await this.offerModel.findOneAndDelete({
          _id: offerObjectId,
          $nor: [
            {
              source: 'manual',
              provider_offer_id: mongoose.trusted({ $type: 'number' }),
              provider_merchant_id: mongoose.trusted({ $type: 'number' }),
            },
          ],
        } as unknown as QueryFilter<Offer>);
        if (!deletedOffer) {
          const survivingOffer = await this.offerModel.findById(id);
          if (!survivingOffer) {
            throw new NotFoundException('Offer not found');
          }
          throw new ConflictException(
            'Provider-bound manual offers must be disabled, not deleted',
          );
        }
        await Promise.all([
          this.favoriteOfferModel.deleteMany({ offer_id: offerObjectId }),
          this.topBrandConfigModel.updateOne(
            {},
            {
              $pull: {
                brands: { offerId: id },
                brandsDesktop: { offerId: id },
                brandsMobile: { offerId: id },
              },
            },
          ),
          this.searchBoostModel.deleteMany({ offer_id: id }),
        ]);
        return { message: 'Offer deleted successfully' };
      },
      enforced: () => this.removeOfferWithIntegrity(id),
    });
    if (existing && this.adminActivity && actor?.id) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'offer.deleted',
        entity_type: 'offer',
        entity_id: id,
        summary: 'Deleted offer',
        metadata: activityGeoMetadata(tokensFromOffer(existing), access),
      });
    }
    return result;
  }

  private async removeOfferWithIntegrity(id: string): Promise<{
    message: string;
    media_cleanup_pending?: boolean;
    media_cleanup_request_key?: string;
  }> {
    const offerObjectId = new Types.ObjectId(id);
    const cleanupRequestKey = `offer-delete:${id}:v1`;
    try {
      await this.categoryIntegrity.withIntegrityMutation(async (session) => {
        const offer = await this.offerModel
          .findById(id)
          .session(session)
          .lean();
        if (!offer) return;
        await this.assertOfferMayBeDeleted(
          offerObjectId,
          offer as unknown as Record<string, unknown>,
          session,
        );
        const assets = commandOwnedOfferAssets(
          offer as unknown as Record<string, unknown>,
        );
        if (assets.length > 0) {
          await this.policyMediaCleanup.journalCommandOwnedAssets(
            {
              owner_type: 'offer',
              owner_id: offerObjectId,
              request_key: cleanupRequestKey,
              payload_hash: policyMediaWritePayloadHash({
                operation: 'offer-delete',
                owner_id: id,
                assets: assets.map((asset) => ({
                  owner_key: asset.owner_key,
                  owner_attempt_token: asset.owner_attempt_token,
                  object_key: asset.object_key,
                  url: asset.url,
                  sha256: asset.sha256,
                })),
              }),
              attempt_token: cleanupRequestKey,
              reason: 'content-delete',
              assets,
            },
            session,
          );
        }
        // MongoDB forbids parallel operations on one transaction session.
        await this.favoriteOfferModel.deleteMany(
          { offer_id: offerObjectId },
          { session },
        );
        await this.topBrandConfigModel.updateOne(
          {},
          {
            $pull: {
              brands: { offerId: id },
              brandsDesktop: { offerId: id },
              brandsMobile: { offerId: id },
            },
          },
          { session },
        );
        await this.searchBoostModel.deleteMany({ offer_id: id }, { session });
        const deleted = await this.offerModel.deleteOne(
          {
            _id: offerObjectId,
            $nor: [
              {
                source: 'manual',
                provider_offer_id: mongoose.trusted({ $type: 'number' }),
                provider_merchant_id: mongoose.trusted({ $type: 'number' }),
              },
            ],
          } as unknown as QueryFilter<Offer>,
          { session },
        );
        if (deleted.deletedCount !== 1) {
          throw new ConflictException('Offer changed; refresh and retry');
        }
      });
    } catch (error) {
      let authoritativeOwner: unknown;
      try {
        authoritativeOwner = await this.offerModel
          .findById(id)
          .read('primary')
          .lean();
      } catch {
        throw new ServiceUnavailableException({
          statusCode: 503,
          code: 'OFFER_DELETE_OUTCOME_UNCERTAIN',
          message:
            'Offer deletion outcome is uncertain; media cleanup was refused.',
          request_key: cleanupRequestKey,
        });
      }
      if (authoritativeOwner) throw error;
    }

    let cleanup: { deleted: number; pending: number };
    try {
      cleanup = await this.policyMediaCleanup.processRequest(cleanupRequestKey);
    } catch {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'OFFER_MEDIA_CLEANUP_PENDING',
        message: `Offer deleted, but media cleanup is pending. Retry with key ${cleanupRequestKey}.`,
        request_key: cleanupRequestKey,
      });
    }
    return {
      message: 'Offer deleted successfully',
      ...(cleanup.pending > 0
        ? {
            media_cleanup_pending: true,
            media_cleanup_request_key: cleanupRequestKey,
          }
        : {}),
    };
  }

  /**
   * Refuses a hard delete the catalogue cannot absorb: a provider-bound manual
   * offer, or (#3112) a programme with orders, Shop now taps or missing-order
   * claims. Those are switched Off instead, so old orders keep their
   * programme, claims stay fileable and a partner sync does not re-add it.
   *
   * Reads run one after another: MongoDB forbids parallel operations on one
   * transaction session. Each is a `limit 1` existence read.
   */
  private async assertOfferMayBeDeleted(
    offerObjectId: Types.ObjectId,
    offer: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<void> {
    if (
      offer.source === 'manual' &&
      typeof offer.provider_offer_id === 'number' &&
      typeof offer.provider_merchant_id === 'number'
    ) {
      throw new ConflictException(
        'Provider-bound manual offers must be disabled, not deleted',
      );
    }
    const filters = offerHistoryFilters(offerObjectId, offer);
    const found = async (
      query: {
        session(value: ClientSession | null): { exec(): Promise<unknown> };
      } | null,
    ): Promise<boolean> =>
      query !== null && (await query.session(session ?? null).exec()) !== null;
    const orders = await found(
      filters.orders &&
        this.conversionModel.exists(filters.orders as QueryFilter<Conversion>),
    );
    const taps =
      (await found(
        filters.trackingTaps &&
          this.trackingTapModel.exists(
            filters.trackingTaps as QueryFilter<TrackingTap>,
          ),
      )) ||
      (await found(
        filters.savedLinks &&
          this.deeplinkModel.exists(
            filters.savedLinks as QueryFilter<Deeplink>,
          ),
      ));
    const claims = await found(
      this.missionOrderModel.exists(
        filters.claims as QueryFilter<MissionOrder>,
      ),
    );
    if (orders || taps || claims) {
      throw new ConflictException(
        offerDeleteBlockedBody({ orders, taps, claims }),
      );
    }
  }

  async createAdminOffer(
    body: Record<string, any>, // CreateAdminOfferDto at the HTTP boundary; parsers still accept stringly multipart.
    files: {
      banner_mobile?: Express.Multer.File[];
      logo_desktop?: Express.Multer.File[];
      logo_mobile?: Express.Multer.File[];
      banner?: Express.Multer.File[];
      logo_circle?: Express.Multer.File[];
    } = {},
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const brandName = String(
      body.brand_name ?? body.offer_name_display ?? '',
    ).trim();
    if (!brandName) {
      throw new BadRequestException('brand_name is required');
    }
    if (
      body.provider_offer_id !== undefined ||
      body.provider_merchant_id !== undefined
    ) {
      throw new BadRequestException(
        'Provider identity must be configured through the reviewed manual-offer binding command',
      );
    }
    // #2837: a negative Max cap is refused before any read, upload or write.
    assertMaxCapNotNegative(body.max_cap, 'Max cap');
    const rawTrackingLink = String(
      body.affiliate_tracking_link ?? body.tracking_link ?? '',
    ).trim();
    if (!rawTrackingLink) {
      throw new BadRequestException('affiliate_tracking_link is required');
    }
    const trackingLink = assertSafeTrackingLink(
      rawTrackingLink,
      'affiliate_tracking_link',
    );
    // #3808: an AccessTrade link cannot carry the member tag, so refuse it.
    if (isAccesstradeTrackingLink(trackingLink)) {
      throw accesstradeLinkRefused();
    }
    const policyCategoryId = String(body.policy_category_id ?? '').trim();
    const customTerms = parseBoundedOptionalText(
      body.custom_terms,
      'custom_terms',
      MAX_CUSTOM_TERMS_LENGTH,
    );
    const noteToUser = parseBoundedOptionalText(
      body.note_to_user,
      'note_to_user',
      MAX_NOTE_TO_USER_LENGTH,
    );
    const trackingPeriodFields = parseTrackingPeriodCreateFields(body);
    const fallbackCountry = defaultCountryLabelForAccess(access);
    const countries =
      String(body.countries ?? fallbackCountry).trim() || fallbackCountry;
    const countriesIso = countriesToIso2Tokens(countries);
    if (parseBoolean(body.is_global, false)) {
      assertCanMutateGlobal(access);
    }
    assertOfferWritable(countriesIso, access);

    const created = await this.categoryIntegrity.withNormalWrite({
      legacy: async () => {
        const upload = async (
          label: string,
          file: Express.Multer.File | undefined,
          folder: MediaFolder,
        ): Promise<string> => {
          if (!file) return '';
          try {
            return await this.storedMediaService.upload(file, folder);
          } catch (error) {
            const reason =
              error instanceof Error ? error.message : String(error);
            throw new InternalServerErrorException(
              `Failed to upload ${label}: ${reason}`,
            );
          }
        };
        const logoFile = files.logo_desktop?.[0] ?? files.logo_mobile?.[0];
        const bannerFile =
          files.banner?.[0] ??
          files.banner_mobile?.[0] ??
          files.logo_circle?.[0];
        const [logoAsset, bannerAsset] = await Promise.all([
          // #493 — banners are wide hero art and must not take the logo width cap.
          upload('logo (desktop)', logoFile, MEDIA_FOLDER.BRANDS),
          upload('banner', bannerFile, MEDIA_FOLDER.BRAND_BANNERS),
        ]);
        const now = new Date();
        const manualId = Date.now();
        const commissionStore = parseOptionalNumber(body.commission_store);
        const maxCap = parseOptionalNumber(body.max_cap);
        return this.offerModel.create({
          offer_id: manualId,
          merchant_id: manualId,
          offer_name: `${brandName} - CPS`,
          offer_name_display: brandName,
          description: String(body.description ?? '').trim(),
          preview_url: trackingLink,
          currency: String(body.currency ?? 'THB').trim() || 'THB',
          logo: logoAsset || String(body.logo ?? ''),
          lookup_value:
            String(body.lookup_value ?? '').trim() ||
            slugifyOfferLookup(brandName) ||
            `brand_${manualId}`,
          validation_terms: 30,
          payment_terms: 60,
          datetime_updated: now,
          datetime_created: now,
          marketplace_store_offer: true,
          categories:
            String(body.categories ?? 'Shopping').trim() || 'Shopping',
          countries,
          countries_iso: countriesIso,
          // #5125: no partner rate is known at create (see the enforced path).
          commissions: [],
          special_commissions: [],
          tracking_link: trackingLink,
          commission_tracking: 'CPS',
          tracking_type: 'link',
          directory_page: trackingLink,
          logo_desktop: logoAsset,
          logo_mobile: logoAsset,
          banner: bannerAsset,
          banner_mobile: bannerAsset,
          logo_circle: logoAsset,
          // #3830: no programme-rules record yet, so it is created off; the editor switches it on.
          disabled: true,
          commission_store: commissionStore,
          max_cap: maxCap,
          // #3830: not on Top Brands at create; the Brand Info toggle adds it later.
          extra_store: false,
          extra_point: parseOptionalNumber(body.extra_point) ?? 1,
          product_type: parseProductTypeRows(
            body.product_types ?? body.product_type,
          ),
          source: 'manual',
          status: 'approved',
          is_global: parseBoolean(body.is_global, false),
          is_platform: parseBoolean(body.is_platform, false),
          default_country:
            String(body.default_country ?? '').trim() || undefined,
          app_deeplink: String(body.app_deeplink ?? '').trim() || undefined,
          offer_display_tags: parseOfferDisplayTagsField(
            body.offer_display_tags,
          ),
          policy_category_id:
            policyCategoryId === 'custom' ||
            Types.ObjectId.isValid(policyCategoryId)
              ? policyCategoryId
              : undefined,
          custom_terms: customTerms,
          note_to_user: noteToUser,
          ...trackingPeriodFields,
        });
      },
      enforced: async () => {
        await this.categoryIntegrity.assertPolicyCategoryAssignmentReady(
          policyCategoryId,
        );

        // The admin exposes two physical assets. Older clients may still send a
        // legacy field, so accept it as a fallback but upload each chosen file once.
        const logoFile = files.logo_desktop?.[0] ?? files.logo_mobile?.[0];
        const bannerFile =
          files.banner?.[0] ??
          files.banner_mobile?.[0] ??
          files.logo_circle?.[0];

        const explicitRequestKey =
          typeof body.request_key === 'string' && body.request_key.trim()
            ? body.request_key.trim()
            : undefined;
        const offerOwnerId = explicitRequestKey
          ? offerOwnerIdForRequestKey(explicitRequestKey)
          : new Types.ObjectId();
        const requestKey =
          explicitRequestKey ??
          `offer-create:${offerOwnerId.toHexString()}:${randomUUID()}`;
        const now = new Date();
        const manualId = stableOfferNumericId(offerOwnerId);
        const commissionStore = parseOptionalNumber(body.commission_store);
        const maxCap = parseOptionalNumber(body.max_cap);

        const categories =
          String(body.categories ?? 'Shopping').trim() || 'Shopping';
        const document = {
          _id: offerOwnerId,
          offer_id: manualId,
          merchant_id: manualId,
          offer_name: `${brandName} - CPS`,
          offer_name_display: brandName,
          description: String(body.description ?? '').trim(),
          preview_url: trackingLink,
          currency: String(body.currency ?? 'THB').trim() || 'THB',
          logo: String(body.logo ?? '').trim(),
          lookup_value:
            String(body.lookup_value ?? '').trim() ||
            slugifyOfferLookup(brandName) ||
            `brand_${manualId}`,
          validation_terms: 30,
          payment_terms: 60,
          datetime_updated: now,
          datetime_created: now,
          marketplace_store_offer: true,
          categories,
          countries,
          countries_iso: countriesIso,
          // #5125: `commissions` is the partner rate; the member-rate rule
          // reads it as the ceiling. Create Brand asks only for the member
          // rate (`commission_store`), so it stores no partner rate, as the
          // paste attaches do (`brand.service.ts`). Copying the member rate
          // here made every new brand look above its own limit.
          commissions: [],
          special_commissions: [],
          tracking_link: trackingLink,
          commission_tracking: 'CPS',
          tracking_type: 'link',
          directory_page: trackingLink,
          logo_desktop: String(body.logo_desktop ?? body.logo ?? '').trim(),
          logo_mobile: String(body.logo_mobile ?? body.logo ?? '').trim(),
          banner: String(body.banner ?? '').trim(),
          banner_mobile: String(body.banner_mobile ?? body.banner ?? '').trim(),
          logo_circle: String(body.logo_circle ?? body.logo ?? '').trim(),
          // #3830: no programme-rules record yet, so it is created off; the editor switches it on.
          disabled: true,
          commission_store: commissionStore,
          max_cap: maxCap,
          // #3830: not on Top Brands at create; the Brand Info toggle adds it later.
          extra_store: false,
          extra_point: parseOptionalNumber(body.extra_point) ?? 1,
          product_type: parseProductTypeRows(
            body.product_types ?? body.product_type,
          ),
          source: 'manual' as const,
          status: 'approved' as const,
          is_global: parseBoolean(body.is_global, false),
          is_platform: parseBoolean(body.is_platform, false),
          default_country:
            String(body.default_country ?? '').trim() || undefined,
          app_deeplink: String(body.app_deeplink ?? '').trim() || undefined,
          offer_display_tags: parseOfferDisplayTagsField(
            body.offer_display_tags,
          ),
          custom_terms: customTerms,
          note_to_user: noteToUser,
          ...trackingPeriodFields,
        };
        const persist = async (
          assets: PolicyMediaWriteAssets,
          session: import('mongoose').ClientSession,
        ) => {
          const assignment =
            await this.categoryIntegrity.policyCategoryAssignmentInSession(
              policyCategoryId,
              categories,
              session,
            );
          const uploadedLogo = assets.logo;
          const uploadedBanner = assets.banner;
          const payload = {
            ...document,
            ...assignment,
            ...(uploadedLogo
              ? {
                  logo: uploadedLogo.url,
                  logo_desktop: uploadedLogo.url,
                  logo_mobile: uploadedLogo.url,
                  logo_circle: uploadedLogo.url,
                  logo_asset: uploadedLogo,
                }
              : {}),
            ...(uploadedBanner
              ? {
                  banner: uploadedBanner.url,
                  banner_mobile: uploadedBanner.url,
                  banner_asset: uploadedBanner,
                }
              : {}),
          };
          for (const url of new Set(
            [
              payload.logo,
              payload.logo_desktop,
              payload.logo_mobile,
              payload.banner,
              payload.banner_mobile,
              payload.logo_circle,
            ].filter((value): value is string => Boolean(value)),
          )) {
            await this.policyMediaRegistry.touchAttachInSession(url, session);
          }
          const created = await this.offerModel.create(
            [payload as unknown as Offer],
            { session },
          );
          return created[0]!;
        };

        const uploads = [
          ...(logoFile
            ? [
                {
                  role: 'logo',
                  file: logoFile,
                  folder: MEDIA_FOLDER.BRANDS,
                },
              ]
            : []),
          ...(bannerFile
            ? [
                {
                  role: 'banner',
                  file: bannerFile,
                  folder: MEDIA_FOLDER.BRAND_BANNERS,
                },
              ]
            : []),
        ];
        if (uploads.length === 0 && !explicitRequestKey) {
          return this.categoryIntegrity.withIntegrityMutation((session) =>
            persist({}, session),
          );
        }
        return this.policyMediaWrite.execute({
          requestKey,
          payloadHash: policyMediaWritePayloadHash({
            request_key: requestKey,
            owner_id: String(offerOwnerId),
            brand_name: brandName,
            tracking_link: trackingLink,
            policy_category_id: policyCategoryId || null,
            categories,
            description: document.description,
            currency: document.currency,
            countries: document.countries,
            // Dual-write, same as the other two payload branches in this method
            // (#1891). This branch copied `countries` from the source document
            // and left `countries_iso` absent, so every offer it created was
            // invisible to the indexed country filter and reachable only through
            // the legacy regex fallback — which the contract phase deletes.
            countries_iso: countriesToIso2Tokens(document.countries),
            lookup_value: String(body.lookup_value ?? '').trim() || null,
            logo: document.logo,
            logo_desktop: document.logo_desktop,
            logo_mobile: document.logo_mobile,
            banner: document.banner,
            banner_mobile: document.banner_mobile,
            logo_circle: document.logo_circle,
            disabled: document.disabled,
            commission_store: document.commission_store,
            max_cap: document.max_cap,
            extra_store: document.extra_store,
            extra_point: document.extra_point,
            product_type: document.product_type,
            is_global: document.is_global,
            is_platform: document.is_platform,
            default_country: document.default_country ?? null,
            app_deeplink: document.app_deeplink ?? null,
            offer_display_tags: document.offer_display_tags ?? null,
            custom_terms: document.custom_terms ?? null,
            note_to_user: document.note_to_user ?? null,
            uploads: {
              logo: offerUploadIdentity(logoFile),
              banner: offerUploadIdentity(bannerFile),
            },
          }),
          ownerType: 'offer',
          ownerId: offerOwnerId,
          operation: 'offer-create',
          uploads,
          commit: persist,
          readCommittedOwner: () =>
            this.offerModel.findById(offerOwnerId).read('primary').exec(),
        });
      },
    });

    return created;
  }

  /**
   * Public, no-login category list (#2842): the allowlisted `PublicCategory`
   * DTO only. Admin screens read `getAdminCategoryList` instead.
   */
  async getCategoryList(search: string): Promise<PublicCategory[]> {
    const categories = await this.findActiveCategories(search);
    return categories
      .map((category) =>
        toPublicCategory(category as unknown as Record<string, unknown>),
      )
      .filter((category): category is PublicCategory => Boolean(category));
  }

  /**
   * Admin category list: the stored record (revision, lifecycle, banner,
   * timestamps) that the Categories and Policy screens edit against, with
   * media assets reduced to their public fields.
   */
  async getAdminCategoryList(search: string) {
    const categories = await this.findActiveCategories(search);
    return categories.map((category) => ({
      ...category,
      image_asset: toPublicMediaAsset(category.image_asset),
      banner_asset: toPublicMediaAsset(category.banner_asset),
    }));
  }

  /**
   * #4361 (BE-02, pages 33 and 38): `GET /offer/admin/category/list/summary`.
   * One item per category the admin list shows for the same search, keyed by
   * category id; a category with no brands is listed with zeros.
   * - `brands` (page 33): the live brands the customer browse lists for the
   *   category with no country, through the browse's own category rule.
   * - `terms_brands` (page 38): the live brands whose terms are the
   *   category's terms, picked as "Category template" or by their own
   *   category, as the admin's Terms editor resolves them.
   * Categories are global, like the list, so no country scope applies. Every
   * read is bounded, and a read that times out fails the request.
   */
  async getAdminCategoryListSummary(
    search: string,
    now: Date = new Date(),
  ): Promise<AdminV2SummaryResponse<AdminV2CategoriesSummary>> {
    const categories: Array<{
      _id: unknown;
      name?: unknown;
      sort_order?: number | null;
      createdAt?: Date;
    }> = await this.categoryModel
      .find(this.activeCategoryFilter(search))
      .select('_id name sort_order createdAt')
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .lean()
      .exec();
    categories.sort(compareCategoriesByDisplayOrder);
    const count = (filter: Record<string, unknown>) =>
      this.offerModel
        .countDocuments(filter as never)
        .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
        .exec();
    const items = await Promise.all(
      categories.map(async (category) => {
        const id = String(category._id);
        const name = String(category.name ?? '');
        const [brands, termsBrands] = await Promise.all([
          count(liveBrandsInCategoryFilter(name)),
          count(termsBrandsOfCategoryFilter({ id, name })),
        ]);
        return [id, { counts: { brands, terms_brands: termsBrands } }] as const;
      }),
    );
    return adminV2SummaryBlock(
      {
        counts: noSummaryPart(),
        totals: noSummaryPart(),
        items: Object.fromEntries(items),
      },
      now,
    );
  }

  private async findActiveCategories(search: string) {
    const categories = await this.categoryModel
      .find(this.activeCategoryFilter(search))
      .lean();
    return [...categories].sort(compareCategoriesByDisplayOrder);
  }

  /**
   * The category lists' one filter (#2842), shared with the summary (#4361)
   * so its items are the list's rows: active or legacy categories, and a
   * search as an escaped, case-insensitive part of the name, never trimmed.
   */
  private activeCategoryFilter(search: string): Record<string, unknown> {
    const filter: Record<string, unknown> = {
      $or: [
        { lifecycle_status: 'active' },
        { lifecycle_status: mongoose.trusted({ $exists: false }) },
      ],
    };
    if (search) {
      filter['name'] = mongoose.trusted({
        $regex: escapeRegexLiteral(search),
        $options: 'i',
      });
    }
    return filter;
  }

  async findMyOffer(user_id: string, payload: GetMyOfferDto) {
    const user = await this.userModel.findOne({
      _id: new Types.ObjectId(user_id),
    });
    if (!user) {
      throw new Error('User not found');
    }
    // Clamped here as well as in GetMyOfferDto: `.limit(0)` means "no limit"
    // to MongoDB, which loaded every link the member ever minted.
    const page = Math.max(1, Math.trunc(Number(payload.page)) || 1);
    const limit = Math.min(
      MY_OFFERS_MAX_LIMIT,
      Math.max(1, Math.trunc(Number(payload.limit)) || MY_OFFERS_DEFAULT_LIMIT),
    );
    // `_id` desc gives newest-first paging a stable order; without a sort,
    // skip/limit pages over natural order and can repeat or drop rows.
    const list = await this.deeplinkModel
      .find({ user_id: user._id })
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();
    if (list.length === 0) return [];

    // One query for the whole page instead of a full offer load per link.
    // offer_id is only unique within a network (OfferSchema's
    // { source, offer_id } index), so names are matched on both.
    const offerIds = [...new Set(list.map((item) => item.offer_id))];
    const offers = await this.offerModel
      .find({ offer_id: mongoose.trusted({ $in: offerIds }) })
      .select('offer_id offer_name source')
      .lean();
    const offerKey = (source: string | undefined, offerId: unknown) =>
      `${source ?? 'involve'}:${String(offerId)}`;
    const offerNames = new Map(
      offers.map((offer) => [
        offerKey(offer.source, offer.offer_id),
        offer.offer_name,
      ]),
    );
    return list.map((item) => {
      const row = withMemberTaggedXtraClickLink(item, user._id);
      // #4938 (founder decision D12): Shopee TH's terms forbid sharing its
      // links in chat apps. A Shopee TH row is marked so the app hides Copy,
      // and its link is left out so no app version, old or new, can copy it.
      const shareRestricted = isShopeeThLinkRow(item);
      const { deeplink: _restricted, ...withoutLink } = row;
      return {
        ...(shareRestricted ? (withoutLink as typeof row) : row),
        offer_name: offerNames.get(offerKey(item.source, item.offer_id)),
        share_restricted: shareRestricted,
      };
    });
  }

  async favoriteOfferByUser(
    idUser: string,
    idOffer: string,
  ): Promise<FavoriteOffer | null> {
    const existing = await this.favoriteOfferModel.findOne({
      user_id: new Types.ObjectId(idUser),
      offer_id: new Types.ObjectId(idOffer),
    });
    if (existing) {
      await this.favoriteOfferModel.deleteOne({
        user_id: new Types.ObjectId(idUser),
        offer_id: new Types.ObjectId(idOffer),
      });
      return null;
    }
    const favoriteOffer = new this.favoriteOfferModel({
      user_id: new Types.ObjectId(idUser),
      offer_id: new Types.ObjectId(idOffer),
    });
    const data = await favoriteOffer.save();
    return data;
  }

  async getFavoriteOfferByUser(
    idUser: string,
    page: number,
    limit: number,
  ): Promise<{
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    data: FavoriteOffer[];
  }> {
    // Route params arrive as strings; an unparsed or huge limit either NaNs
    // the query or pulls a member's entire favorites list in one call.
    page = Math.max(1, Math.trunc(Number(page)) || 1);
    limit = Math.min(
      FAVORITES_MAX_PAGE_SIZE,
      Math.max(1, Math.trunc(Number(limit)) || FAVORITES_MAX_PAGE_SIZE),
    );
    const filter = { user_id: new Types.ObjectId(idUser) };

    const data = await this.favoriteOfferModel
      .find(filter)
      /*
       * #1414 follow-up — this projection is a contract with the client's shared
       * brand card, not a private optimisation.
       *
       * Since #1447 the app renders favorites through `mapOffersToCatalogBrands`,
       * the same mapper the catalog uses. That mapper gates on
       * `isCustomerVisibleOffer({ disabled, status })` — and with neither field
       * selected the gate cannot fail, so a brand that has since been disabled or
       * rejected still renders as a live card on the one screen a member curated
       * by hand. `categories` and `offer_display_tags` are the same story in a
       * quieter key: without them every favorite reads "Others" and never shows
       * the Grab Coupon pill, so the same brand looks different here than
       * anywhere else in the app.
       *
       * Keep this list aligned with what CatalogBrand reads.
       *
       * #3129: the card's rate is the member rate (`commission_store`,
       * `product_type`), as on every other shop card. The partner's
       * `commissions` used to be the only rate field here, so a favorite showed
       * the partner's raw rate; they are not a member rate and are not sent.
       */
      .populate('offer_id', [
        'offer_name',
        'offer_id',
        'logo_desktop',
        'logo',
        'logo_mobile',
        'commission_store',
        'product_type',
        'offer_name_display',
        'offer_display_tags',
        'categories',
        'countries',
        'is_global',
        'status',
        'disabled',
      ])
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    const total = await this.favoriteOfferModel.countDocuments(filter);
    const totalPages = Math.ceil(total / limit);

    const populatedOffers = data
      .map(
        (favorite) => (favorite as unknown as { offer_id?: unknown }).offer_id,
      )
      .filter(
        (offer): offer is Record<string, unknown> =>
          typeof offer === 'object' && offer !== null && '_id' in offer,
      );
    const presentedOffers = await this.withAutoBrandCardTags(
      await this.projectLinkedBrandPresentation(populatedOffers, CUSTOMER_NAME),
    );
    // #3130: favorites are member-visible, so their product-type rows get the same public projection as the anonymous offer routes.
    const publicOffers = presentedOffers.map((offer) =>
      'product_type' in offer
        ? {
            ...offer,
            product_type: toPublicProductTypeRows(
              (offer as Record<string, unknown>).product_type,
            ),
          }
        : offer,
    );
    const presentedById = new Map(
      publicOffers.map((offer) => [String(offer._id), offer]),
    );
    const presentedData = data.map((favorite) => {
      const favoriteRow = favorite as unknown as Record<string, unknown>;
      const offer = favoriteRow.offer_id;
      const offerId =
        typeof offer === 'object' && offer !== null && '_id' in offer
          ? (offer as { _id: unknown })._id
          : undefined;
      const presented =
        offerId === undefined ? undefined : presentedById.get(String(offerId));
      return presented
        ? ({ ...favoriteRow, offer_id: presented } as unknown as FavoriteOffer)
        : (favorite as unknown as FavoriteOffer);
    });

    return { page, limit, total, totalPages, data: presentedData };
  }

  async getBannerHome(country?: string) {
    return this.readPublicCmsSingleton(country, (filter) =>
      this.bannerModel.findOne(filter).exec(),
    );
  }

  async getAllBrandBanner() {
    return this.getSpecificPageBanner('all-brands');
  }

  async getSpecificPageBanner(targetValue: string, country?: string) {
    const target = requireSpecificPageBannerTarget(targetValue);
    const found = await this.readPublicCmsSingleton(country, async (filter) => {
      return (
        (await this.specificPageBannerModel
          ?.findOne({ target, ...filter })
          .exec()) ?? null
      );
    });
    if (found || target !== 'all-brands') {
      return found;
    }
    return this.allBrandBannerModel.findOne().exec();
  }

  /**
   * Public CMS singleton (home / specific-page banners). Distinct from
   * `findMarketContentDocument`, which always ladders VN → TH for catalog
   * rails. Campaign art must not leak into a CMS tenant; ISO-seed picker
   * chrome (US/FR/SG) keeps the Thai public read so a detected OS region
   * cannot blank the home hero.
   */
  private async readPublicCmsSingleton<T>(
    country: string | undefined,
    find: (
      filter: { market: string } | { market: { $exists: false } },
    ) => Promise<T | null>,
  ): Promise<T | null> {
    const registered = await this.registeredCmsCodes();
    const parsed = parsePublicCountryQuery(country, registered);
    if (parsed.kind === 'empty') {
      return null;
    }
    if (parsed.kind === 'market') {
      const named = await find({ market: parsed.code });
      if (named) {
        return named;
      }
      if (shouldAppendPublicCmsCountryQuery(parsed.code)) {
        return null;
      }
    }
    const namedTh = await find({ market: 'TH' });
    if (namedTh) {
      return namedTh;
    }
    return find({ market: mongoose.trusted({ $exists: false }) });
  }

  /**
   * Market ladder for singleton content documents (M0.5 / Wave B):
   * exact market → legacy pre-market document (no market field).
   * Non-TH markets no longer inherit Thailand curation — an empty home beats
   * serving shops that cannot pay cashback in that market (#2193 / PostHog inbox).
   */
  private async findMarketContentDocument<T>(
    model: Model<T>,
    market: string,
  ): Promise<T | null> {
    const ladder: Record<string, unknown>[] =
      market === 'TH'
        ? [{ market: 'TH' }, { market: mongoose.trusted({ $exists: false }) }]
        : [{ market }, { market: mongoose.trusted({ $exists: false }) }];
    for (const filter of ladder) {
      const document = await model.findOne(filter as any).exec();
      if (document) return document;
    }
    return null;
  }

  /**
   * Public home "top brands": the admin-curated, ordered list (saveTopBrands).
   * Resolves each saved offerId to live brand name + logo, pairs it with the
   * admin-set cashback label, and preserves the saved order. Unknown offer ids
   * are dropped; no config → empty list (the client falls back to fixtures).
   */
  async getDisplayTopBrands(country?: string) {
    const market = toMarket(country);
    const config = await this.findMarketContentDocument(
      this.topBrandConfigModel,
      market,
    );
    const desktopEntries = resolveDeviceBrandEntries(config, 'desktop');
    const mobileEntries = resolveDeviceBrandEntries(config, 'mobile');
    const unionIds = [
      ...new Set([
        ...desktopEntries.map((entry) => entry.offerId),
        ...mobileEntries.map((entry) => entry.offerId),
      ]),
    ];

    const offers = unionIds.length
      ? await this.offerModel
          .find({
            _id: mongoose.trusted({ $in: unionIds }),
            ...ACTIVE_OFFER_FILTER,
          } as any)
          .select(TOP_BRAND_CARD_FIELDS)
          .exec()
      : [];
    const cardsByOfferId = await this.resolveTopBrandCards(offers);

    const toDisplay = (entries: { offerId: string; cashback: string }[]) =>
      entries
        .map((entry) => cardsByOfferId.get(entry.offerId) ?? null)
        .filter((brand): brand is TopBrandCard => brand !== null);

    let dataDesktop = toDisplay(desktopEntries);
    let dataMobile = toDisplay(mobileEntries);

    // #498 — Top Brands always display at least MIN_TOP_BRANDS. When admin
    // curation is short, fill the remaining slots with the highest-conversion
    // brands not already shown, preserving admin order. Only aggregate when a
    // fill is actually needed (skips the query on a fully-curated rail).
    // Wave B — skip conversion fill for uncured non-TH markets so global/TH
    // ranking cannot reintroduce Thai shops after the ladder stop.
    const allowConversionFill = config != null || market === 'TH';
    if (
      allowConversionFill &&
      (dataDesktop.length < MIN_TOP_BRANDS ||
        dataMobile.length < MIN_TOP_BRANDS)
    ) {
      const excluded = new Set(unionIds.map((id) => String(id)));
      const fillCards = await this.resolveTopBrandConversionFill(excluded);
      dataDesktop = appendTopBrandFill(dataDesktop, fillCards, MIN_TOP_BRANDS);
      dataMobile = appendTopBrandFill(dataMobile, fillCards, MIN_TOP_BRANDS);
    }

    // `data` stays desktop-shaped for legacy clients / E2E pollers.
    return { data: dataDesktop, dataDesktop, dataMobile };
  }

  /**
   * Keep existing Offer ordering and tracking identity while projecting a
   * linked Brand's canonical R2 media and authored name into public cards.
   */
  private async resolveTopBrandCards(
    offers: readonly unknown[],
  ): Promise<Map<string, TopBrandCard>> {
    const brandIds = [
      ...new Set(
        offers
          .map((offer) => (offer as { brand_id?: unknown }).brand_id)
          .filter((id): id is NonNullable<typeof id> => Boolean(id))
          .map((id) => String(id)),
      ),
    ];
    const brands = brandIds.length
      ? await this.brandModel
          .find({
            _id: mongoose.trusted({ $in: brandIds }),
            disabled: mongoose.trusted({ $ne: true }),
          } as any)
          .select(
            'brand_name logo logo_asset logo_circle logo_circle_asset banner banner_asset',
          )
          .lean()
      : [];
    const brandById = new Map(
      brands.map((brand) => [String((brand as { _id: unknown })._id), brand]),
    );
    return new Map(
      offers.map((offer) => {
        const row = offer as { _id: unknown; brand_id?: unknown };
        const brand = row.brand_id
          ? (brandById.get(String(row.brand_id)) as Brand | undefined)
          : undefined;
        return [String(row._id), toTopBrandCard(offer, brand)];
      }),
    );
  }

  /**
   * #3984 — when `AUTO_BRAND_CARD_TAGS_ENABLED=1`, replace the two app tags
   * on customer offer payloads with live Upsize / Grab Coupon answers. Off
   * means the stored hand-set switches are unchanged. Brand info rollups are
   * computed separately on the brand page and are not gated by this switch.
   */
  private async withAutoBrandCardTags<T>(offers: readonly T[]): Promise<T[]> {
    if (!isAutoBrandCardTagsEnabled() || offers.length === 0) {
      return [...offers];
    }
    const now = new Date();
    const nowMs = now.getTime();
    const rows = offers as unknown as Array<Record<string, unknown>>;
    const offerIds = rows
      .map((row) => row._id)
      .filter(
        (id): id is Types.ObjectId | string =>
          Boolean(id) && Types.ObjectId.isValid(String(id)),
      )
      .map((id) =>
        id instanceof Types.ObjectId ? id : new Types.ObjectId(String(id)),
      );
    const coupons =
      offerIds.length === 0
        ? []
        : ((await this.couponModel
            .find({
              archived_at: mongoose.trusted({ $exists: false }),
              offer_id: mongoose.trusted({ $in: offerIds }),
            })
            .lean()) as unknown as Record<string, unknown>[]);
    const couponsByOffer = new Map<string, Record<string, unknown>[]>();
    for (const coupon of coupons) {
      const offerId =
        coupon.offer_id &&
        typeof coupon.offer_id === 'object' &&
        coupon.offer_id !== null &&
        '_id' in (coupon.offer_id as object)
          ? String((coupon.offer_id as { _id: unknown })._id)
          : String(coupon.offer_id ?? '');
      if (!offerId || offerId === 'undefined') continue;
      const list = couponsByOffer.get(offerId) ?? [];
      list.push(coupon);
      couponsByOffer.set(offerId, list);
    }
    return rows.map((row) => {
      const id = String(row._id ?? '');
      const forOffer = couponsByOffer.get(id) ?? [];
      return {
        ...row,
        offer_display_tags: applyAutoBrandCardTags({
          stored: row.offer_display_tags,
          autoEnabled: true,
          extraCashback: autoExtraCashbackTag(row, nowMs),
          grabCoupon: autoGrabCouponTag(forOffer, now),
        }),
      };
    }) as T[];
  }

  /**
   * Overlay Brand-owned presentation on an Offer-shaped response without
   * changing its existing tracking, commission, or conversion identity.
   */
  private async projectLinkedBrandPresentation<T>(
    offers: readonly T[],
    options: {
      preserveAdminPartnerFallback?: boolean;
      /**
       * #2839 — required so every caller decides. `true` (customer reads)
       * replaces `offer_name_display` with the customer-facing name: the
       * Brand name, else the display/partner name minus programme text.
       * `offer_name` stays raw. Admin reads pass `false` so editors see and
       * edit the stored value.
       */
      customerName: boolean;
    },
  ): Promise<T[]> {
    const rows = offers
      .filter((offer): offer is NonNullable<T> => offer != null)
      .map((offer) => {
        const document = offer as {
          toObject?: () => Record<string, unknown>;
        };
        return document.toObject ? document.toObject() : offer;
      }) as Array<Record<string, unknown>>;
    const brandIds = [
      ...new Set(
        rows
          .map((row) => row.brand_id)
          .filter((id): id is NonNullable<typeof id> => Boolean(id))
          .map((id) => String(id)),
      ),
    ];
    const brands = brandIds.length
      ? await this.brandModel
          .find({
            _id: mongoose.trusted({ $in: brandIds }),
            disabled: mongoose.trusted({ $ne: true }),
          } as any)
          .select(
            'brand_name logo logo_asset logo_circle logo_circle_asset banner banner_asset',
          )
          .lean()
      : [];
    const brandById = new Map(
      brands.map((brand) => [String((brand as { _id: unknown })._id), brand]),
    );
    return rows.map((row) => {
      const brandId = row.brand_id;
      const brand = brandId
        ? (brandById.get(String(brandId)) as Brand | undefined)
        : undefined;
      const candidateRow =
        options.preserveAdminPartnerFallback && !brandId
          ? {
              ...row,
              ...(typeof row.partner_display_name === 'string' &&
              row.partner_display_name.trim()
                ? {
                    offer_name:
                      (typeof row.offer_name === 'string' &&
                        row.offer_name.trim()) ||
                      row.partner_display_name,
                    offer_name_display:
                      (typeof row.offer_name_display === 'string' &&
                        row.offer_name_display.trim()) ||
                      row.partner_display_name,
                  }
                : {}),
              ...(typeof row.partner_description === 'string' &&
              row.partner_description.trim() &&
              !(typeof row.description === 'string' && row.description.trim())
                ? { description: row.partner_description }
                : {}),
            }
          : row;
      const projected = projectIntegrationWithBrandPresentation(
        brand ?? EMPTY_BRAND_PRESENTATION,
        candidateRow as unknown as Offer,
      );
      if (!options.customerName) return projected;
      return {
        ...projected,
        offer_name_display: resolveCustomerOfferName({
          brandName: brand?.brand_name,
          offer_name_display: projected.offer_name_display,
          offer_name: projected.offer_name,
        }),
      };
    }) as T[];
  }

  /**
   * #498 — highest-conversion brands to fill the Top Brands rail up to the
   * minimum. Ranks active offers by approved-conversion count over a recent
   * window (aggregated from the Conversion collection), excludes the given
   * offer ObjectIds (already-curated). The ranked numeric offer-id list is
   * cached so the aggregation runs at most once per TTL, not per request.
   */
  private async resolveTopBrandConversionFill(
    excludedOfferObjectIds: Set<string>,
  ): Promise<TopBrandCard[]> {
    let rankedOfferIds = await this.cacheManager.get<number[]>(
      TOP_BRAND_FILL_CACHE_KEY,
    );
    if (!Array.isArray(rankedOfferIds)) {
      const since = new Date(Date.now() - TOP_BRAND_FILL_WINDOW_MS);
      const ranked = await this.conversionModel.aggregate<{ _id: number }>([
        {
          $match: {
            // Every stored spelling of approved — legacy rows carry `paid`.
            conversion_status: approvedConversionStatusMongoMatch(),
            datetime_conversion: mongoose.trusted({ $gte: since }),
          },
        },
        { $group: { _id: '$offer_id', count: mongoose.trusted({ $sum: 1 }) } },
        { $sort: { count: -1 } },
        { $limit: TOP_BRAND_FILL_CANDIDATES },
      ]);
      rankedOfferIds = ranked
        .map((row) => row._id)
        .filter((id): id is number => typeof id === 'number');
      await this.cacheManager.set(
        TOP_BRAND_FILL_CACHE_KEY,
        rankedOfferIds,
        TOP_BRAND_FILL_CACHE_TTL_MS,
      );
    }
    if (rankedOfferIds.length === 0) {
      return [];
    }

    const offers = await this.offerModel
      .find({
        offer_id: mongoose.trusted({ $in: rankedOfferIds }),
        ...ACTIVE_OFFER_FILTER,
      } as any)
      .select(TOP_BRAND_CARD_FIELDS)
      .exec();
    const offerByNumericId = new Map(
      offers.map((offer) => [(offer as { offer_id: number }).offer_id, offer]),
    );
    const cardsByOfferId = await this.resolveTopBrandCards(offers);

    const cards: TopBrandCard[] = [];
    for (const numericId of rankedOfferIds) {
      const offer = offerByNumericId.get(numericId);
      if (!offer) continue;
      if (excludedOfferObjectIds.has(String((offer as { _id: unknown })._id))) {
        continue;
      }
      const card = cardsByOfferId.get(String((offer as { _id: unknown })._id));
      if (card) cards.push(card);
      if (cards.length >= MIN_TOP_BRANDS) break;
    }
    return cards;
  }

  /**
   * Public home "landing rails": every enabled admin-curated rail
   * ("Trending Brands", "Travel Deals are Here!", "Makeup Must Have!"), ordered
   * by position, each hydrated from live offer economics exactly like
   * {@link getDisplayTopBrands}. Rails whose curated offers all resolve to
   * unknown/inactive offers still return (with empty cards) so the customer app
   * can fall back to its fixture for that rail. No rails → empty list (the
   * client falls back to fixtures entirely).
   */
  async getDisplayLandingRails(country?: string) {
    const market = toMarket(country);
    // Wave B — market-authored rails win; legacy untagged rails are last resort.
    // Do not fall back to TH for uncured markets (Thai shops that cannot pay).
    let railDocs = await this.landingRailConfigModel
      .find({ enabled: mongoose.trusted({ $ne: false }), market })
      .exec();
    if (railDocs.length === 0) {
      railDocs = await this.landingRailConfigModel
        .find({
          enabled: mongoose.trusted({ $ne: false }),
          market: mongoose.trusted({ $exists: false }),
        })
        .exec();
    }
    const rails = sortLandingRails(railDocs);
    if (rails.length === 0) {
      return { data: [] };
    }

    const unionIds = [
      ...new Set(
        rails.flatMap((rail) => [
          ...resolveDeviceBrandEntries(rail, 'desktop').map((e) => e.offerId),
          ...resolveDeviceBrandEntries(rail, 'mobile').map((e) => e.offerId),
        ]),
      ),
    ];

    const offers =
      unionIds.length === 0
        ? []
        : await this.offerModel
            .find({
              _id: mongoose.trusted({ $in: unionIds }),
              ...ACTIVE_OFFER_FILTER,
            } as any)
            .select(TOP_BRAND_CARD_FIELDS)
            .exec();
    const cardsByOfferId = await this.resolveTopBrandCards(offers);

    const toDisplay = (entries: { offerId: string; cashback: string }[]) =>
      entries
        .map((entry) => cardsByOfferId.get(entry.offerId) ?? null)
        .filter((brand): brand is TopBrandCard => brand !== null);

    const data = rails.map((rail, index) => {
      const meta = normalizeLandingRailMeta(rail, index);
      const dataDesktop = toDisplay(resolveDeviceBrandEntries(rail, 'desktop'));
      const dataMobile = toDisplay(resolveDeviceBrandEntries(rail, 'mobile'));
      return {
        railId: meta.railId,
        title: meta.title,
        emoji: meta.emoji,
        link: meta.link,
        cardVariant: meta.cardVariant || DEFAULT_LANDING_RAIL_CARD_VARIANT,
        position: meta.position,
        // `data` stays desktop-shaped for legacy clients / E2E pollers.
        data: dataDesktop,
        dataDesktop,
        dataMobile,
      };
    });

    return { data };
  }

  async updateCoupon(
    body: UpdateCouponDto,
    access: AdminGeoAccess = HQ_ACCESS,
    actor: AdminActor,
  ) {
    assertCouponUpdateRuntimeShape(body);
    assertCouponActorId(actor?.id);
    const offerId = requireObjectId(String(body.offer_id), 'offer_id');
    if (!isHqCountrySet(access.countrySet)) {
      const offer = await this.offerModel
        .findById(offerId)
        .select('countries_iso countries')
        .lean()
        .exec();
      if (!offer) {
        throw new NotFoundException('Offer not found');
      }
      assertOfferWritable(tokensFromOffer(offer), access);
    }
    const discount = body.discount ? Number(body.discount) : 0;
    const quantity = body.quantity ? Number(body.quantity) : 0;
    const disabled = parseBoolean(body.disabled);
    const codeEnabled = body.code_enabled ?? Boolean(body.code?.trim());
    const isEdit = Boolean(body.id);
    // New coupons retain the documented one-time / one-use default. Existing
    // legacy coupons are sparse data: omitted fields must remain omitted on an
    // unrelated edit instead of silently changing their redemption semantics.
    const oneTimeUseEnabled = body.one_time_use_enabled ?? true;
    const usagePerUser =
      body.one_time_use_enabled === true ||
      (!isEdit && body.one_time_use_enabled === undefined)
        ? 1
        : (parseOptionalNumber(body.usage_per_user) ?? 1);
    const unlimitedAmountEnabled =
      body.unlimited_amount_enabled ?? quantity <= 0;
    const maxCap = parseOptionalNumber(body.max_cap);
    const patch = {
      offer_id: offerId,
      discount,
      quantity,
      disabled,
      name: body.name,
      code: codeEnabled ? (body.code ?? '') : '',
      code_enabled: codeEnabled,
      description: body.description ?? '',
      start_date: body.start_date,
      end_date: body.end_date,
      ...(body.start_time !== undefined
        ? { start_time: body.start_time.trim() }
        : {}),
      ...(body.end_time !== undefined
        ? { end_time: body.end_time.trim() }
        : {}),
      eligibility: body.eligibility ?? '',
      min_spend: body.min_spend ?? '',
      ...(body.min_spend_currency !== undefined
        ? { min_spend_currency: body.min_spend_currency }
        : {}),
      ...(body.max_cap !== undefined ? { max_cap: maxCap } : {}),
      ...(body.max_cap_enabled !== undefined
        ? { max_cap_enabled: body.max_cap_enabled }
        : {}),
      ...(body.max_cap_currency !== undefined
        ? { max_cap_currency: body.max_cap_currency }
        : {}),
      ...(body.discount_type !== undefined
        ? { discount_type: body.discount_type }
        : {}),
      ...(body.discount_currency !== undefined
        ? { discount_currency: body.discount_currency }
        : {}),
      ...(!isEdit || body.one_time_use_enabled !== undefined
        ? { one_time_use_enabled: oneTimeUseEnabled }
        : {}),
      ...(!isEdit || body.usage_per_user !== undefined
        ? { usage_per_user: usagePerUser }
        : {}),
      unlimited_amount_enabled: unlimitedAmountEnabled,
      link: body.link ?? '',
      ...(body.terms_and_conditions !== undefined
        ? { terms_and_conditions: body.terms_and_conditions.trim() }
        : {}),
    };
    const couponAuditKeys = Object.keys(patch);
    const couponAuditRow = (row: Record<string, unknown>) =>
      Object.fromEntries(couponAuditKeys.map((key) => [key, row[key]]));
    if (body?.id) {
      const couponId = requireObjectId(body.id);
      // The read is in the transaction, so the before values are the ones the
      // save replaced.
      return this.inCouponTransaction(async (session, activity) => {
        const before = await this.couponModel
          .findById(couponId)
          .session(session)
          .lean()
          .exec();
        // #5603: the check above covers the offer the request names; this one
        // covers the offer the coupon belongs to now, so a country admin
        // cannot move, rewrite or switch off another country's coupon. An id
        // that names no coupon saves nothing and answers null, as before.
        if (before) {
          await this.assertStoredCouponOfferWritable(
            before.offer_id,
            access,
            session,
          );
        }
        const updated = await this.couponModel.findByIdAndUpdate(
          couponId,
          mongoSetUpdate(patch),
          { returnDocument: 'after', session },
        );
        if (before && updated) {
          const beforeRow = couponAuditRow(
            before as unknown as Record<string, unknown>,
          );
          const afterRow = couponAuditRow(
            updated.toObject() as unknown as Record<string, unknown>,
          );
          const changes = diffActivityFields(
            beforeRow,
            afterRow,
            couponAuditKeys,
          );
          if (changes.length > 0) {
            await activity.appendRequired(
              {
                actor_type: 'admin',
                actor_id: actor.id,
                actor_label: actor.label,
                action: 'brand_coupon.updated',
                entity_type: 'brand_coupon',
                entity_id: String(couponId),
                summary: summarizeActivityChanges(changes),
                metadata: { changes },
              },
              session,
            );
          }
        }
        return updated;
      });
    }
    return this.inCouponTransaction(async (session, activity) => {
      const [created] = await this.couponModel.create(
        [{ ...patch, disabled: disabled as boolean }],
        { session },
      );
      const afterRow = couponAuditRow(
        created.toObject() as unknown as Record<string, unknown>,
      );
      const changes = diffActivityFields(
        Object.fromEntries(couponAuditKeys.map((key) => [key, null])),
        afterRow,
        couponAuditKeys,
      );
      await activity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'brand_coupon.created',
          entity_type: 'brand_coupon',
          entity_id: String(created._id),
          summary: summarizeActivityChanges(changes),
          metadata: { changes },
        },
        session,
      );
      return created;
    });
  }

  /**
   * #5603: a country admin may edit a coupon only when the offer it belongs to
   * now is writable in their markets, the same rule the request's offer
   * meets. The coupon and its offer are read in the save's transaction, so if
   * someone else moves the coupon between this check and the save, the save
   * conflicts and the transaction runs again against the new offer. A change
   * to the offer's own countries at the same moment is not seen, as with the
   * check on the request's offer. A coupon with no offer, an offer id that is
   * not an ObjectId (`offer_id` is a Mixed path, so a legacy row can hold any
   * string) or an offer that is gone has no country to check, so only head
   * office may edit it. Throws 403 `ADMIN_GEO_OUT_OF_SCOPE`, which aborts the
   * transaction before anything is written.
   */
  private async assertStoredCouponOfferWritable(
    offerId: unknown,
    access: AdminGeoAccess,
    session: ClientSession,
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    // Refused before the read: Mongoose would throw a CastError, a 500.
    if (!Types.ObjectId.isValid(String(offerId ?? ''))) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const offer = await this.offerModel
      .findById(offerId)
      .select('countries_iso countries')
      .session(session)
      .lean()
      .exec();
    if (!offer) {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    assertOfferWritable(tokensFromOffer(offer), access);
  }

  /**
   * #3960: `work` in one transaction on the coupon collection's connection,
   * with the Platform activity writer it records through. A brand coupon's
   * discount, cap and quantity are money settings, so each save and its event
   * commit together, as a tier's and a plan's do (#5594): a lost event aborts
   * the save, and a save that fails records nothing. OfferModule imports
   * AdminActivityModule, so a missing writer is a wiring fault; the save is
   * refused rather than left unlogged.
   */
  private async inCouponTransaction<T>(
    work: (
      session: ClientSession,
      activity: AdminActivityService,
    ) => Promise<T>,
  ): Promise<T> {
    const activity = this.adminActivity;
    if (!activity) {
      throw new InternalServerErrorException(
        'Platform activity is not available, so the coupon was not saved.',
      );
    }
    const session = await this.couponModel.db.startSession();
    try {
      return await session.withTransaction(() => work(session, activity));
    } finally {
      await session.endSession();
    }
  }

  async getCoupon(
    page: number,
    limit: number,
    search: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const filter: Record<string, unknown> = {
      archived_at: mongoose.trusted({ $exists: false }),
    };
    if (!isHqCountrySet(access.countrySet)) {
      const clause = countrySetInClause(access.countrySet);
      if (!clause) {
        return { page, limit, total: 0, totalPages: 0, data: [] };
      }
      const offerIds = await this.offerModel.distinct('_id', clause);
      if (offerIds.length === 0) {
        return { page, limit, total: 0, totalPages: 0, data: [] };
      }
      filter.offer_id = mongoose.trusted({ $in: offerIds });
    }
    if (search.trim().length > 0) {
      filter.$or = [
        {
          name: mongoose.trusted({
            $regex: escapeRegexLiteral(search),
            $options: 'i',
          }),
        },
        {
          code: mongoose.trusted({
            $regex: escapeRegexLiteral(search),
            $options: 'i',
          }),
        },
      ];
    }
    const data = await this.couponModel
      .find(filter)
      .populate('offer_id', ['offer_name'])
      .skip((page - 1) * limit)
      .limit(limit)
      .exec();

    const total = await this.couponModel.countDocuments(filter);
    const totalPages = Math.ceil(total / limit);

    return { page, limit, total, totalPages, data };
  }

  async archiveCoupon(
    id: string,
    actor: { adminEmail?: string; adminId: string },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const couponId = requireObjectId(id, 'coupon id');
    assertCouponActorId(actor?.adminId);
    if (!isHqCountrySet(access.countrySet)) {
      const coupon = await this.couponModel
        .findById(couponId)
        .select('offer_id')
        .lean()
        .exec();
      if (!coupon) {
        throw new NotFoundException('Coupon not found.');
      }
      const offer = await this.offerModel
        .findById(coupon.offer_id)
        .select('countries_iso countries')
        .lean()
        .exec();
      if (!offer) {
        throw new NotFoundException('Offer not found');
      }
      assertOfferWritable(tokensFromOffer(offer), access);
    }
    const archivedAt = new Date();
    // #3960: the delete and its Platform activity event share one
    // transaction, so a lost event leaves the coupon live.
    return this.inCouponTransaction(async (session, activity) => {
      const archived = await this.couponModel.findOneAndUpdate(
        {
          _id: couponId,
          archived_at: mongoose.trusted({ $exists: false }),
        },
        mongoSetUpdate({
          archived_at: archivedAt,
          archived_by_admin_id: actor.adminId,
          ...(actor.adminEmail
            ? { archived_by_admin_email: actor.adminEmail }
            : {}),
          disabled: true,
        }),
        { returnDocument: 'after', session },
      );

      if (archived) {
        await activity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.adminId,
            actor_label: actor.adminEmail?.trim() || actor.adminId,
            action: 'brand_coupon.archived',
            entity_type: 'brand_coupon',
            entity_id: couponId.toHexString(),
            summary: 'Archived brand coupon',
            metadata: {
              changes: [
                {
                  field: 'archived_at',
                  from: null,
                  to: archivedAt.toISOString(),
                },
              ],
            },
          },
          session,
        );
        return {
          alreadyArchived: false,
          archived: true,
          id: couponId.toHexString(),
          message: 'Coupon deleted successfully.',
        };
      }

      const existingCoupon = await this.couponModel
        .exists({ _id: couponId })
        .session(session);
      if (!existingCoupon) {
        throw new NotFoundException('Coupon not found.');
      }

      return {
        alreadyArchived: true,
        archived: true,
        id: couponId.toHexString(),
        message: 'Coupon was already deleted.',
      };
    });
  }

  async getCouponId(id: string, now = new Date()) {
    const offerId = requireObjectId(id, 'offer id');
    const coupons = (await this.couponModel
      .find({
        archived_at: mongoose.trusted({ $exists: false }),
        offer_id: offerId,
      })
      .populate('offer_id', [
        'offer_name',
        'offer_name_display',
        'tracking_link',
        'brand_id',
      ])
      .select(PUBLIC_COUPON_SELECT)
      .sort({ end_date: 1, createdAt: -1 })
      .lean()) as unknown as Record<string, any>[];
    const eligible = coupons.filter((coupon) =>
      isPublicCouponEligible(coupon, now),
    );
    return (await this.withCustomerCouponOfferNames(eligible)).map(
      pickPublicCoupon,
    );
  }

  /**
   * Every live brand coupon, for the customer browse screen (#2611).
   *
   * Brand coupons reach members in exactly one place today — a shop's own
   * detail page — so anyone without a brand already in mind cannot find one.
   *
   * Deliberately the same public contract as `getCouponId` above: same field
   * allowlist, same eligibility rules, same mapper, same soonest-expiry-first
   * order, so nothing becomes public here that was not already public there.
   * A cross-brand list needs exactly two things that a single-brand one does
   * not: the brand mark in the populate (on a shop page the member already
   * knows whose coupon it is) and {@link PUBLIC_COUPON_BROWSE_LIMIT}.
   */
  async getPublicCoupons(now = new Date()) {
    const coupons = (await this.couponModel
      .find({ archived_at: mongoose.trusted({ $exists: false }) })
      .populate('offer_id', [
        'offer_name',
        'offer_name_display',
        'tracking_link',
        'logo_circle',
        'brand_id',
      ])
      .select(PUBLIC_COUPON_SELECT)
      .sort({ end_date: 1, createdAt: -1 })
      .limit(PUBLIC_COUPON_BROWSE_LIMIT)
      .lean()) as unknown as Record<string, any>[];
    const eligible = coupons.filter((coupon) =>
      isPublicCouponEligible(coupon, now),
    );
    return (await this.withCustomerCouponOfferNames(eligible)).map(
      pickPublicCoupon,
    );
  }

  /**
   * #2839 (#2872): a coupon names its shop like the shop page does: the linked
   * Brand's name, else the display or partner name without programme text. Only
   * `offer_name_display` changes. `brand_id` is read here and never leaves,
   * because `pickPublicCoupon` allowlists the populated offer's fields.
   */
  private async withCustomerCouponOfferNames(
    coupons: Record<string, any>[],
  ): Promise<Record<string, any>[]> {
    const populated = (offer: unknown): offer is Record<string, unknown> =>
      Boolean(offer) &&
      typeof offer === 'object' &&
      !(offer instanceof Types.ObjectId);
    const offers = coupons.map((coupon) => coupon.offer_id).filter(populated);
    if (offers.length === 0) return coupons;
    const brandNames = await loadLinkedBrandNames(this.brandModel, offers);
    return coupons.map((coupon) =>
      populated(coupon.offer_id)
        ? {
            ...coupon,
            offer_id: withCustomerOfferName(coupon.offer_id, brandNames),
          }
        : coupon,
    );
  }

  private questTaskOfferObjectId(
    task: Partial<QuestTask> | any,
  ): Types.ObjectId | null {
    const raw = task?.offer?._id ?? task?.offer;
    if (!raw) return null;
    const value =
      raw instanceof Types.ObjectId ? raw.toHexString() : String(raw);
    return Types.ObjectId.isValid(value) ? new Types.ObjectId(value) : null;
  }

  async getOfferExtraPoint() {
    const quest = await this.questModel
      .findOne(activeQuestFilter(new Date(), { questType: 'ggq' }))
      .sort({ start_date: -1, _id: -1 })
      .lean();
    const tasks = ((quest as any)?.tasks ?? [])
      .filter(
        (task: Partial<QuestTask>) =>
          task.enabled !== false &&
          (task.task_type === undefined ||
            task.task_type === 'brand_purchase') &&
          Number(task.points ?? task.extra_point) > 1 &&
          this.questTaskOfferObjectId(task),
      )
      .sort(
        (a: Partial<QuestTask>, b: Partial<QuestTask>) =>
          Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0),
      );

    if (tasks.length > 0) {
      const orderedOfferIds = tasks.map((task: Partial<QuestTask>) =>
        this.questTaskOfferObjectId(task),
      ) as Types.ObjectId[];
      const offers = await this.offerModel
        .find({
          _id: mongoose.trusted({ $in: orderedOfferIds }),
          ...ACTIVE_OFFER_FILTER,
        } as any)
        .select(PUBLIC_OFFER_LIST_SELECT)
        .lean();
      const presentedOffers = await this.withAutoBrandCardTags(
        await this.projectLinkedBrandPresentation(offers, CUSTOMER_NAME),
      );
      const offerById = new Map(
        presentedOffers.map((offer) => [String((offer as any)._id), offer]),
      );

      return tasks
        .map((task: Partial<QuestTask>) => {
          const offerId = this.questTaskOfferObjectId(task);
          if (!offerId) return null;
          const offer = offerById.get(offerId.toHexString());
          if (!offer) return null;
          const brand =
            (offer as any).offer_name_display ||
            (offer as any).offer_name ||
            'this merchant';
          const wordingEn =
            typeof task.wording_en === 'string' && task.wording_en.trim()
              ? task.wording_en.trim()
              : typeof task.wording === 'string' && task.wording.trim()
                ? task.wording.trim()
                : `Make an order on ${brand}`;
          const wordingTh =
            typeof task.wording_th === 'string' && task.wording_th.trim()
              ? task.wording_th.trim()
              : `สั่งซื้อที่ ${brand}`;
          const publicOffer = pickPublicOfferListItem(
            offer as unknown as Record<string, any>,
          );
          return {
            ...publicOffer,
            extra_point: Number(task.points ?? task.extra_point),
            quest_task_sort_order: Number(task.sort_order ?? 0),
            quest_task_wording: wordingEn,
            quest_task_wording_en: wordingEn,
            quest_task_wording_th: wordingTh,
          };
        })
        .filter((offer) => offer !== null);
    }

    if (effectiveQuestRewardModel((quest as any)?.reward_model) === 'task_v2') {
      return [];
    }

    const offers = await this.offerModel
      .find({
        extra_point: mongoose.trusted({ $gt: 1 }),
        ...ACTIVE_OFFER_FILTER,
      } as any)
      .select(PUBLIC_OFFER_EXTRA_POINT_SELECT)
      .sort({ extra_point: -1, offer_name: 1 })
      .lean();
    const presented = await this.withAutoBrandCardTags(
      await this.projectLinkedBrandPresentation(offers, CUSTOMER_NAME),
    );
    return presented.map((offer) => {
      const row = offer as unknown as Record<string, any>;
      return {
        ...pickPublicOfferListItem(row),
        ...(row.extra_point !== undefined
          ? { extra_point: row.extra_point }
          : {}),
      };
    });
  }

  /**
   * #3094 — refuse a claim for an order the partner has already reported or
   * that the member already claimed, instead of sending the partner a repeat
   * it rejects as "Not match with advertiser report".
   *
   * A conversion is this order only when the merchant-order identity (#3093)
   * reads this order number from it, the same reading the merchant-order
   * fence uses: a Shopee checkout id or a sibling order of the same checkout
   * never blocks. Both lookups read only the claimant's own rows (`user_id`
   * equality first, so the conversion read seeks on `user_id_1`). Another
   * member's conversion or claim for the same order number never blocks and
   * is never read, and the 409 names only the closed-set status, not the
   * partner's conversion id. Blocks under every status, including rejected or
   * cancelled: the partner answers a second filing for a known order with
   * "Not match" anyway. Read-only: nothing tracked or paid is changed.
   *
   * Each block is logged as `missing_order_claim_blocked` with the code, the
   * closed-set status, the identity strategy that read the order and the
   * offer's source, so the block rate is measurable. Never the order number,
   * the conversion id or anything about the member.
   */
  private async assertMissingOrderNotRepeated(
    userObjectId: Types.ObjectId,
    typedOrderId: string,
    offerSource: string,
  ): Promise<void> {
    const orderNumber = normalizeClaimOrderNumber(typedOrderId);
    if (!orderNumber) return;
    const [candidates, openClaim] = await Promise.all([
      this.conversionModel
        .find(trackedOrderFilter(userObjectId, orderNumber) as never)
        .select(TRACKED_ORDER_PROJECTION)
        .limit(MISSING_ORDER_TRACKED_LOOKUP_LIMIT)
        .lean(),
      this.missionOrderModel
        .findOne(claimedOrderFilter(userObjectId, orderNumber) as never)
        .select('_id')
        .lean(),
    ]);
    const tracked = (
      (candidates ?? []) as unknown as Record<string, unknown>[]
    ).flatMap((row) => {
      const identity = trackedOrderIdentity(row, orderNumber);
      return identity ? [{ row, identity }] : [];
    });
    if (tracked.length > 0) {
      const trackedStatus = combinedTrackedOrderStatus(
        tracked.map(({ row }) => row.conversion_status),
      );
      this.logger.log({
        event: 'missing_order_claim_blocked',
        code: MISSING_ORDER_ALREADY_TRACKED_CODE,
        tracked_status: trackedStatus,
        strategy: tracked[0].identity.strategy,
        offer_source: offerSource,
      });
      throw new ConflictException({
        code: MISSING_ORDER_ALREADY_TRACKED_CODE,
        tracked_status: trackedStatus,
        message: MISSING_ORDER_ALREADY_TRACKED_MESSAGES[trackedStatus],
      });
    }
    if (openClaim) {
      this.logger.log({
        event: 'missing_order_claim_blocked',
        code: MISSING_ORDER_ALREADY_CLAIMED_CODE,
        offer_source: offerSource,
      });
      throw new ConflictException({
        code: MISSING_ORDER_ALREADY_CLAIMED_CODE,
        message: MISSING_ORDER_ALREADY_CLAIMED_MESSAGE,
      });
    }
  }

  async saveMissingOrder(
    user_id: string,
    payload: SaveMissingOrderDto,
    files: Express.Multer.File[] | undefined,
  ) {
    if (files !== undefined && !Array.isArray(files)) {
      throw new BadRequestException(
        'Evidence files must be provided as an array.',
      );
    }
    const userObjectId = requireObjectId(user_id, 'user id');
    const offerObjectId = requireObjectId(payload.offer_id, 'offer id');
    /*
     * #5497 — the order ID, amount and purchase date exactly as the apps send
     * them (DD-MM-YYYY, the amount as typed), the note within its cap, and a
     * 400 that names each field to fix. The amount is read only in the shape
     * the app's check sheet shows the same figure for (review round 2 M1).
     * The claim window (#1433, #3115: filing closes on day 85) is
     * checked there too, in whole Bangkok days for a calendar date. The
     * client caps its picker at the same span, but a client-only cap is
     * cosmetic: this endpoint accepts whatever it is sent.
     */
    const { orderId, amount, purchaseDate, note } = readMissingOrderClaimFields(
      payload,
      new Date(),
    );
    /*
     * #1861 — the evidence fence, now a rollout flag instead of a hard wall.
     *
     * The fence originally stood "until malware scanning exists". The founder
     * call of 2026-08-15 replaced that plan: evidence is made safe by DECODE +
     * RE-ENCODE (`neutralizeEvidenceImage` below), not by an AV verdict — the
     * reviewing admin never receives a byte the member sent. With that
     * mechanism in the path, the remaining reason to stay closed is rollout,
     * not safety: the customer app has no upload UI yet (slice 2), so the
     * surface ships DARK behind `MISSING_ORDER_EVIDENCE_ENABLED` and with the
     * flag anything but '1' this 503 is byte-for-byte what it always was,
     * before any DB or storage I/O. Read at request time, never module load.
     */
    if (files && files.length > 0 && !isMissingOrderEvidenceEnabled()) {
      throw new ServiceUnavailableException(
        MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE,
      );
    }
    /*
     * Count/type/size gate — re-checked here even though the route's multer
     * interceptor already caps count and bytes: the interceptor is route
     * configuration (easy to drop in a refactor), this call is unit-tested
     * against the service directly (missing-order-evidence.spec.ts). It is a
     * shape gate, never a safety verdict — the safety verdict is the decode +
     * re-encode below.
     */
    assertMissingOrderEvidenceAcceptable(files);
    /*
     * #1861 slice 1 — neutralize BEFORE any DB or storage I/O, all-or-nothing.
     *
     * Every file must (a) carry magic bytes matching its declared type,
     * (b) decode, and (c) re-encode as WebP q100. Any failure rejects the
     * WHOLE claim with a 400 naming the file: nothing is stored, no claim is
     * written. Slice 3 kept that all-or-nothing contract and made the 400
     * machine-parseable ({ code, file, reason }) instead of introducing
     * per-file partial acceptance. The optimizer's public-upload fallback
     * (store the ORIGINAL when decoding fails) is deliberately unreachable on
     * this path: a member byte must never reach storage on the strength of
     * its label.
     */
    let neutralizedEvidence: Express.Multer.File[] = [];
    if (files && files.length > 0) {
      try {
        neutralizedEvidence = await Promise.all(
          files.map((file) => neutralizeEvidenceImage(file)),
        );
      } catch (error) {
        if (error instanceof EvidenceImageRejectionError) {
          // #1861 slice 3 — same human message, plus { code, file, reason }
          // so the client maps the stable kind to copy instead of parsing it.
          throw new BadRequestException(
            buildMissingOrderEvidenceRejection(
              error.message,
              error.fileName,
              error.kind,
            ),
          );
        }
        throw error;
      }
    }
    const [offer, user] = await Promise.all([
      this.offerModel
        .findById(offerObjectId)
        .select('source offer_id offer_name offer_name_display')
        .lean(),
      this.userModel
        .findOne({ _id: userObjectId })
        .select('username name email mobile phone merged_into_user_id')
        .lean(),
    ]);
    if (!offer) {
      throw new NotFoundException(`Offer ${payload.offer_id} not found`);
    }
    if (!user) {
      throw new NotFoundException(`User ${user_id} not found`);
    }
    // #4336 slice B2, privacy review L-P2: a closed (merged) account's token
    // can still pass the guard for up to 60 s after the merge. A claim filed
    // then would copy the closed account's contact details onto a row no
    // mover or sweep moves, so it is refused as a money write to a merged
    // account is (409 MEMBER_ACCOUNT_MERGED). The read is lean, so a
    // malformed pointer refuses too. Before any evidence is stored.
    if (hasMergePointer(user)) throw mergedAccountRefusal();

    const offerRow = offer as unknown as {
      source?: string;
      offer_id?: number;
      offer_name?: string;
      offer_name_display?: string;
    };
    const userRow = user as unknown as {
      username?: string;
      name?: string;
      email?: string;
      mobile?: string;
      phone?: string;
    };
    const offerSource = offerRow.source?.trim() ?? '';
    const providerOfferId = Number(offerRow.offer_id);
    const offerName =
      offerRow.offer_name_display?.trim() || offerRow.offer_name?.trim() || '';
    if (!offerName) {
      throw new BadRequestException(
        'The selected brand is missing a display name. Choose another brand.',
      );
    }
    if (!offerSource || !Number.isFinite(providerOfferId)) {
      throw new ServiceUnavailableException(
        'The selected offer is missing canonical provider details.',
      );
    }
    // #3094 — after the evidence fence and decode (both free of DB I/O) and
    // the offer checks, before any evidence is stored or a claim written.
    await this.assertMissingOrderNotRepeated(
      userObjectId,
      orderId,
      offerSource,
    );
    // #3109 — the claim copies the member's tap on this programme, so the
    // chain member -> tap -> claim survives the tap record's expiry. Tracing
    // only, and read before any evidence is stored; a claim with no recorded
    // tap is saved exactly as before.
    const tapSnapshot = await readClaimTapSnapshot(this.trackingTapModel, {
      userId: userObjectId,
      partner: offerSource,
      providerOfferId,
      purchaseDate,
    });

    /*
     * #1861 — store the freshly encoded evidence only after the claim's offer
     * and user are known to exist, so a claim that would 404 leaves no objects
     * behind. `evidence_refs` holds exactly what `StoredMediaService.upload`
     * returns (the withdraw-slip convention); the folder is private, and the
     * admin streams these back via /admin/stored-media/stream.
     *
     * Slice 3 — orphan cleanup. The uploads run as one settled batch: if any
     * of them fails after siblings stored, every stored object is best-effort
     * deleted before the failure is rethrown, because the claim below is never
     * written on failure and an unreferenced private object would be invisible
     * to every admin surface forever. Deletes are per-object try/catch — a
     * failed delete is logged and must never mask the original upload error.
     */
    const uploadOutcomes = await Promise.allSettled(
      neutralizedEvidence.map((file) =>
        this.storedMediaService.upload(file, MEDIA_FOLDER.MISSING_ORDERS),
      ),
    );
    const storedEvidenceRefs = uploadOutcomes
      .filter(
        (outcome): outcome is PromiseFulfilledResult<string> =>
          outcome.status === 'fulfilled',
      )
      .map((outcome) => outcome.value);
    const failedUpload = uploadOutcomes.find(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === 'rejected',
    );
    if (failedUpload) {
      for (const storedRef of storedEvidenceRefs) {
        try {
          await this.storedMediaService.deleteStored(storedRef);
        } catch (cleanupError) {
          this.logger.error(
            `Evidence orphan cleanup failed for ${storedRef}: ${
              cleanupError instanceof Error
                ? cleanupError.message
                : 'unknown error'
            }`,
          );
        }
      }
      throw failedUpload.reason;
    }
    const evidenceRefs = storedEvidenceRefs;

    const missingOrder = new this.missionOrderModel({
      user_id: userObjectId,
      offer_id: offerObjectId,
      customer_snapshot: buildMissionOrderCustomerSnapshot(userRow),
      offer_snapshot: {
        source: offerSource,
        provider_offer_id: providerOfferId,
        name: offerName,
      },
      evidence_refs: evidenceRefs,
      order_id: orderId,
      purchase_date: purchaseDate,
      remarks: note,
      order_amount: amount,
      currency: 'THB',
      status: 'pending',
      notes: [],
      schema_version: MISSION_ORDER_SCHEMA_VERSION,
      dedupe_key: buildMissionOrderDedupeKey(
        user_id,
        payload.offer_id,
        orderId,
      ),
      ...(tapSnapshot ?? {}),
    });
    const saved = await missingOrder.save();
    if (this.analytics) {
      // #5497: today's date before 07:00 in Bangkok is still ahead of UTC.
      const daysSincePurchase = Math.max(
        0,
        Math.floor(
          (Date.now() - purchaseDate.getTime()) / (24 * 60 * 60 * 1000),
        ),
      );
      this.analytics
        .capture(
          'missing_conversion_reported',
          { userId: user_id, distinctId: user_id, platform: 'api' },
          {
            brand_id: payload.offer_id,
            days_since_purchase: daysSincePurchase,
            has_receipt: Boolean(files && files.length > 0),
          },
        )
        .catch((error: unknown) =>
          this.logger.error(
            `Analytics emit failed for missing_conversion_reported: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          ),
        );
    }
    const savedRow =
      typeof (saved as any).toObject === 'function'
        ? (saved as any).toObject()
        : saved;
    return toCustomerMissionOrderClaim(savedRow as Record<string, unknown>);
  }

  async getMissingOrder(
    page: number,
    limit: number,
    search: string,
    user_id: string,
    filters?: MissingOrderListFilters,
  ) {
    // Escape user input before using it as a regex (ReDoS / injection guard).
    const safeSearch = escapeRegexLiteral(search ?? '');
    /*
     * Status and date filters (founder call 2026-08-14) are applied in the QUERY, never to
     * an already-paginated page: filtering after the fact returns a short page and a total
     * that disagrees with it.
     *
     * Every caller-supplied value is validated before it reaches the filter. `user_id` is
     * assigned last and unconditionally, so no filter can widen the caller's own scope.
     */
    const status = MISSION_ORDER_STATUSES.includes(
      filters?.status as MissionOrderStatus,
    )
      ? (filters?.status as MissionOrderStatus)
      : undefined;
    // #3115 (owner decision 2 Oct 2026): the member reads Submitted
    // (`pending`, filed) and Reviewing (`under_review`, sent to the partner) as
    // two statuses, so each filter returns only its own claims.
    // An Invalid Date in a Mongo comparison matches nothing, so a typo would silently empty
    // the member's list. Dropped instead.
    const parseDate = (value?: string) => {
      if (!value) return undefined;
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? undefined : parsed;
    };
    const dateFrom = parseDate(filters?.dateFrom);
    const dateTo = parseDate(filters?.dateTo);
    const purchaseDateRange = mongoose.trusted({
      ...(dateFrom ? { $gte: dateFrom } : {}),
      ...(dateTo ? { $lte: dateTo } : {}),
    });

    const filter = {
      $or: [
        { order_id: mongoose.trusted({ $regex: safeSearch, $options: 'i' }) },
        { orderId: mongoose.trusted({ $regex: safeSearch, $options: 'i' }) },
      ],
      ...(status ? { status } : {}),
      ...(Object.keys(purchaseDateRange).length
        ? { purchase_date: purchaseDateRange }
        : {}),
      user_id: new Types.ObjectId(user_id),
    };
    const data = await this.missionOrderModel
      .find(filter)
      .populate('offer_id', ['offer_name'])
      .populate('user_id', ['name', 'email'])
      .skip((page - 1) * limit)
      .limit(limit)
      .exec();

    const total = await this.missionOrderModel.countDocuments(filter);
    const totalPages = Math.ceil(total / limit);

    return {
      page,
      limit,
      total,
      totalPages,
      data: data.map((row) =>
        toCustomerMissionOrderClaim(row as unknown as Record<string, unknown>),
      ),
    };
  }
}
