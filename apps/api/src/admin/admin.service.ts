import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { getDomain } from 'tldts';
import { amountBand } from '@gogocash/analytics-schema';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { NotificationService } from 'src/notification/notification.service';
import { WITHDRAW_FAILURE_REASON } from 'src/withdraw/withdraw-analytics';
import { withdrawalNotificationInput } from 'src/withdraw/withdraw-notification';
import { assertWithdrawalSettlementsEnabled } from 'src/withdraw/withdraw-gate';
import { ADMIN_STORED_MEDIA_READ_SCOPE } from './admin-stored-media-read-scope';
import { assertInvolveReconciliationEnabled } from './involve-reconciliation-gate';
import { CreateAdminDto } from './dto/create-admin.dto';
import {
  ProductTypeDto,
  ADMIN_ASSIGNABLE_ROLES,
  SaveTopBrandsDto,
  SaveLandingRailsDto,
  UpdateAdminDto,
  UpdateBannerHomeDto,
  UpdateSpecificPageBannerDto,
  UpdateFeeRateDto,
  UpdateRequestWithdrawDto,
  MYCASHBACK_USERS_DEFAULT_LIMIT,
  MYCASHBACK_USERS_MAX_LIMIT,
  MYCASHBACK_USERS_MAX_PAGE,
  MYCASHBACK_USERS_MAX_SEARCH_LENGTH,
  MYCASHBACK_USER_SORTS,
  type MyCashbackUserSort,
} from './dto/update-admin.dto';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';
import {
  ClientSession,
  Connection,
  Model,
  Types,
  type PipelineStage,
} from 'mongoose';
import {
  Withdraw,
  type WithdrawDocument,
} from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import {
  isAllowedWithdrawStatusTransition,
  WITHDRAW_ADMIN_STATUSES,
} from './restore-withdraw-fee-coupon';
import { releaseWithdrawReservation } from './withdraw-reservation-release';
import {
  payoutCorrectionClockUnset,
  withPayoutCorrectionClockReset,
} from './payout-details-expiry/payout-details-expiry';
import { normalizePayoutCorrectionFields } from 'src/withdraw/payout-detail-correction';
import {
  AWAITING_PAYOUT_DETAILS,
  WITHDRAW_RETURNED,
  WITHDRAW_SETTLED_STATUSES,
  canonicalWithdrawStatus,
  isReleasedWithdrawStatus,
  isSettledWithdrawStatus,
  isUnsentReservedWithdrawStatus,
} from 'src/withdraw/withdraw-status';
import { withdrawSlaPauseFields } from 'src/withdraw/withdraw-sla-clock';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import {
  payoutAccountKey,
  payoutMethodIdsForAccounts,
  withdrawRowAccount,
} from 'src/withdraw/withdraw-returned';
import { convertToTHB } from 'src/utils/helper';
import {
  cutMoney2,
  cutMoneyToMinor,
  sumMoneyLines,
} from 'src/withdraw/cut-money';
import {
  bankTransferPayoutAmount,
  dualPayoutIncompleteConflict,
  evaluateDualPayoutSettlement,
  isSelfVoidedWithdraw,
  liveCompanionMongoFilter,
  selfVoidedWithdrawConflict,
  type DualPayoutCompanionRow,
} from 'src/withdraw/withdraw-dual-payout';
import {
  AdminActivityService,
  type AppendActivityInput,
} from './activity/admin-activity.service';
import type { AdminActor } from './activity/admin-activity.actor';
import {
  diffActivityFields,
  diffActivityRecord,
  summarizeActivityChanges,
} from './activity/admin-activity-changes';
import {
  brandIdOf,
  diffOfferProgrammeFields,
  offerProgrammeActivityMetadata,
  OFFER_PROGRAMME_AUDIT_FIELDS,
  programmeDisplayName,
  summarizeOfferProgrammeChanges,
} from './activity/offer-programme-activity';
import { InvolveService } from 'src/involve/involve.service';
import {
  ROLE_GRANT_FORBIDDEN_MESSAGE,
  assertCanGrantAdminRole,
} from './admin-role-grant';
import { assertAdminSaveNotStale } from './admin-expected-role';
import {
  assertNotOwnMemberContact,
  assertTwoPersonApproval,
} from './two-person-approval';
import { AdminRoleService } from './roles/admin-role.service';
import { roleHasAccess } from './user-admin/schemas/user-admin.schema';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { affSub1ForUserId } from 'src/withdraw/conversion-user-id.util';
import { isBoundedAdminMoneyAmount } from 'src/common/admin-money-amount';
import { isConversionMerchantOrderClaimsReady } from 'src/quest-task-engine/merchant-order-claim';

import { NOT_MERGED, refuseIfMerged } from 'src/user/merged-account-lock';
import { User } from 'src/user/schemas/user.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import {
  brandTermsVersionRecord,
  feeStructureTermsChange,
  offerTermsVersionRecord,
} from 'src/withdraw/brand-terms-versions';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from 'src/point/referral-bonus';
import { StoredMediaService } from 'src/media/stored-media.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { projectIntegrationWithBrandPresentation } from 'src/brand/brand-presentation';
import { OfferDisplayTags } from 'src/offer/offer-display-tags.util';
import { assertMaxCapNotNegative } from 'src/offer/negative-max-cap';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import {
  AdminBannersPort,
  type BannerFields,
  type BannerRow,
  type HomeBannerSlot,
  type PageBannerSlot,
} from './admin-banners.port';
import { AdminCategoryPort } from './admin-category.port';
import {
  AdminCuratedListsPort,
  type RailScope,
} from './admin-curated-lists.port';
import { AdminOfferReviewPort } from './admin-offer-review.port';
import {
  AdminOfferSavePort,
  type ProgrammeEdit,
  type ProgrammeRow,
} from './admin-offer-save.port';
import {
  AdminTopBrandsPort,
  type TopBrandScope,
} from './admin-top-brands.port';
import {
  DEFAULT_BANNER_LINK_KIND,
  isBannerAppDestination,
} from 'src/offer/banner-destination.contract';
import {
  parsePublicCountryQuery,
  requireAdminCmsMarket,
  type AdminCmsMarket,
} from 'src/utils/strict-cms-market';
import { requireSpecificPageBannerTarget } from 'src/offer/specific-page-banner.contract';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import {
  MAX_TOP_BRANDS,
  normalizeTopBrandEntries,
  resolveDeviceBrandEntries,
  resolveOfferCashbackLabel,
} from 'src/offer/top-brand.contract';
import {
  MAX_LANDING_RAILS,
  MAX_LANDING_RAIL_BRANDS,
  landingRailMemberIds,
  normalizeLandingRailMeta,
  normalizeLandingRailsForSave,
  sortLandingRails,
} from 'src/offer/landing-rail.contract';
import {
  mirrorTopBrandExtraStoreFlags,
  syncOfferTopBrandMembership,
  topBrandMemberIds,
} from 'src/offer/top-brand-membership';
import { UserService } from 'src/user/user.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { anomalousApprovedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { resolvePaidOnlyWithdrawFrom } from 'src/common/confirmed-conversion';
import {
  adminPaidOnlyFactsProjection,
  labelAwaitingPartnerPayment,
} from 'src/common/awaiting-partner-payment';
import {
  adminPartnerReversalProjection,
  labelOpenPartnerReversal,
} from 'src/common/partner-reversal';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { adminListPaging } from 'src/common/admin-list-paging';
import {
  ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS,
  ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
  type ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE,
  parseIso2,
  checkAdminV2PartnerCurrencyAccept,
  checkAdminV2UpsizeMaxCapCurrency,
  type AdminV2PartnerCurrencyAcceptBody,
} from '@gogocash/contracts';
import { capCurrencyGuardMode } from 'src/affiliate/cap-currency-guard';
import {
  capCurrencySavePatch,
  type StoredCaps,
} from 'src/offer/program-cap-currency-save';
import {
  partnerCurrencyAcceptedEntry,
  partnerCurrencyNotHeld,
} from './offer-partner-currency-accept';
import {
  CONVERSION_EXPORT_MARKET_MESSAGE,
  CONVERSION_EXPORT_PROJECTION,
  renderConversionCsv,
  type ConversionExportRow,
} from './conversion-export';
import { CountriesService } from 'src/countries/countries.service';
import { marketListFilterMatch, parseMarketListFilter } from 'src/utils/market';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  activityGeoMetadata,
  adminRosterScopeFilter,
  assertActorCanManageAdmin,
  assertCanMutateGlobal,
  assertInScope,
  assertMintingIsHq,
  assertOfferReadable,
  assertOfferWritable,
  clampRequestedMarket,
  isEmptyCountryAssignment,
  isHqCountrySet,
  marketCodesOf,
  marketScopeFilter,
  mergeMarketScope,
  requireAdminGeoAccess,
  tokensFromOffer,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';
import { normalizeConversionStatus } from 'src/involve/involve-postback.mapper';
import {
  mongoCaseInsensitiveRegex,
  mongoFilter,
  mongoIn,
  mongoNumberOrTextIn,
  mongoSetUpdate,
  normalizeSlugSegment,
  requireFiniteNumber,
  requireObjectId,
  requireObjectIdHex,
  requireOneOf,
  requireTrimmedString,
} from 'src/common/mongo-query';
import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { resolveAdminOfferLinkFields } from './admin-offer-link-fields';
import {
  heldMemberId,
  heldShopTarget,
  logErrorText,
  readHeldShop,
} from './money-operations/held-click-proof-shop';
import {
  presentAdminGeo,
  requireInviteAdminGeoScope,
  resolveAccessFromUser,
  SEA_ADMIN_REGION,
  type AdminGeoScope,
} from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
import {
  assertFeeRateUpdate,
  assertReferralBonusWrite,
  buildFeeRateUpdate,
} from './fee-rate-update';
import {
  FEE_RATE_ENTITY_TYPE,
  FEE_RATE_HISTORY_DEFAULT_LIMIT,
  FEE_RATE_UPDATED_ACTION,
  diffFeeRate,
  summarizeFeeRateChanges,
  toFeeRateHistoryEntry,
} from './fee-rate-history';
import { listOfferTermsHistory } from './offer-terms-history';
import type { FeeRateHistoryQueryDto } from './dto/fee-rate-history-query.dto';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import {
  PolicyMediaWriteService,
  policyMediaWritePayloadHash,
  type PolicyMediaWriteAssets,
} from 'src/policy/policy-media-write.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { requireProductTypeRowsField } from 'src/offer/product-type.util';
import {
  assertSafeTrackingLink,
  safeTrackingUrlOrNull,
} from 'src/offer/safe-tracking-link';
import { PARTNER_HIDDEN_CLEARED } from 'src/affiliate/catalogue-visibility';
import {
  accesstradeLinkRefused,
  assertGoLiveLinkCarriesMemberTag,
} from 'src/affiliate/member-tag';
import { isAccesstradeTrackingLink } from 'src/affiliate/tracking-link-authority';
import {
  checkShopNowUrl,
  SHOP_NOW_PAGE_REFUSED_CODE,
} from 'src/affiliate/shop-now-url';
import { isOfferCoverMediaRef } from 'src/offer/offer-logo.util';
import {
  assertCashbackAllowedAnswered,
  cashbackAllowedAlreadyAnsweredConflict,
  cashbackAllowedAnswerToSave,
} from 'src/offer/cashback-allowed';
import { isActiveOffer } from 'src/offer/active-offer-filter';
import {
  assertMemberRateForGoLive,
  memberRateCheck,
  resolveMemberRateFeePercent,
  type MemberRateCheck,
} from 'src/offer/member-rate-rule';
import {
  enforceMemberRateCeiling,
  memberRateRefuseMode,
  type MemberRateRefuseMode,
  refusesAboveLimit,
} from 'src/offer/member-rate-refusal';
import { programFeeModePatch } from 'src/offer/program-fee-mode';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import type { CompetitorRate } from 'src/offer/competitor-rates';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { buildSuggestedAppDeeplink } from './commission-management/commission-partner.util';
import { toPublicMyCashbackRow } from 'src/user/mycashback-public-row';
import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';
import type {
  AdminV2ConversionListCounts,
  AdminV2ConversionListSummary,
  AdminV2MyCashbackUsersCounts,
  AdminV2MyCashbackUsersSummary,
  AdminV2ProgramFeeMode,
  AdminV2SummaryResponse,
} from '@gogocash/contracts';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  noSummaryPart,
} from './summary/admin-v2-summary';

/**
 * #3982, #5466: who saves and their scope, for the programme field history
 * an admin save records (`recordOfferProgrammeActivity`). Absent when the
 * save names no admin: no history row.
 */
type OfferProgrammeAudit = { actor: AdminActor; access: AdminGeoAccess };

/**
 * #6402 Part 43: a programme row from `AdminOfferSavePort`, read with the
 * offer schema's field types. The port types its rows loosely; each holds
 * the fields its read selects, with the values the service read before the
 * move (as stored, or as the schema reads them back).
 */
type StoredOffer = Offer & { _id: unknown };

/** A port row read as `StoredOffer` (a type assertion only; nothing is copied). */
const storedOffer = (row: ProgrammeRow | null) =>
  row as unknown as StoredOffer | null;

type AdminOfferUpdateData = {
  logo_desktop?: Express.Multer.File;
  logo_mobile?: Express.Multer.File;
  banner?: Express.Multer.File;
  banner_mobile?: Express.Multer.File;
  logo_circle?: Express.Multer.File;
  offer_name_display?: string;
  lookup_value?: string;
  offer_display_tags?: OfferDisplayTags;
  disabled?: boolean;
  /**
   * #3112: the admin's "Partner allows cashback" answer. Absent = leave it as
   * stored; only Yes/No can be saved, never back to unanswered.
   */
  cashback_allowed?: boolean;
  commission_store?: number;
  /** #4969: the GoGoCash fee mode; absent leaves the stored one. */
  fee_mode?: AdminV2ProgramFeeMode;
  competitor_rates?: CompetitorRate[];
  max_cap?: number;
  extra_store?: boolean;
  is_platform?: boolean;
  tracking_link?: string;
  /** Reviewed advertiser hosts allowed for product-targeted redirects. */
  merchant_domains?: string[];
  /** #3054: absent = leave unchanged; null or "" = clear the Shop now page. */
  shop_now_url?: string | null;
  /** Affiliate network for this brand line; absent key leaves it unchanged. */
  affiliate_network_id?: string;
  /** Advertiser line emitted as `store=` on the generated app deeplink. */
  deeplink_store_id?: string;
  /** Present only when the admin PATCH included product_type(s). */
  product_type?: ProductTypeDto[] | Array<Record<string, unknown>> | string;
  all_product_types?: boolean;
  upsize_start_date?: string | null;
  upsize_end_date?: string | null;
  upsize_start_time?: string | null;
  upsize_end_time?: string | null;
  upsize_special_commission?: number | null;
  upsize_max_cap?: number | null;
  /**
   * #4365: ISO-4217 currency of `upsize_max_cap`, checked by
   * `checkAdminV2UpsizeMaxCapCurrency` before any write and never stored
   * (it is derived from the program currency on read).
   */
  upsize_max_cap_currency?: string | null;
  upsize_all_product_types?: boolean;
  /** Present only when the admin PATCH included upsize_product_types. */
  upsize_product_types?:
    ProductTypeDto[] | Array<Record<string, unknown>> | string;
  tracking_period_mode?: 'auto' | 'manual';
  tracking_mode?: 'auto' | 'manual';
  confirm_mode?: 'auto' | 'manual';
  tracking_days?: number;
  confirm_days?: number;
  flow_type?: 'three_step' | 'two_step';
  tracking_subtitle?: string;
  confirm_subtitle?: string;
  policy_category_id?: string;
  custom_terms?: string;
  note_to_user?: string;
  brand_color?: string;
};

function normalizeReviewedMerchantDomains(values: readonly string[]): string[] {
  if (values.length > 20) {
    throw new BadRequestException('merchant_domains accepts at most 20 hosts');
  }
  const normalized = values.map((value) => {
    const domain = value
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
    const labels = domain.split('.');
    if (
      !domain ||
      domain.length > 253 ||
      labels.length < 2 ||
      labels.some(
        (label) =>
          label.length === 0 ||
          label.length > 63 ||
          !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
      ) ||
      isIP(domain) !== 0 ||
      domain.includes('/') ||
      domain.includes('@') ||
      domain.includes(':') ||
      !/^[a-z0-9.-]+$/.test(domain) ||
      domain.includes('..')
    ) {
      throw new BadRequestException(
        'merchant_domains must contain public hostnames only',
      );
    }
    const safe = safeTrackingUrlOrNull(`https://${domain}`);
    if (
      !safe ||
      new URL(safe).hostname.toLowerCase() !== domain ||
      // A public suffix (for example `co.th` or `com.au`) would allow every
      // merchant beneath it because redirect validation intentionally accepts
      // subdomains of reviewed hosts. Require at least one registrable label;
      // explicit shop subdomains remain valid.
      getDomain(domain, { allowPrivateDomains: true }) === null
    ) {
      throw new BadRequestException(
        'merchant_domains must contain public hostnames only',
      );
    }
    return domain;
  });
  return [...new Set(normalized)];
}

function resolveBrandMediaSlug(
  values: readonly unknown[],
  offerId: string,
): string {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const slug = normalizeSlugSegment(value, 80);
    if (slug) return slug;
  }
  return `offer-${offerId.slice(0, 8)}`;
}

/** Persist product_type rows; string input is validated (400 on bad JSON). */
function coerceProductTypeForPersist(
  value:
    | AdminOfferUpdateData['product_type']
    | AdminOfferUpdateData['upsize_product_types'],
): Array<Record<string, unknown>> | ProductTypeDto[] {
  if (typeof value === 'string') {
    return requireProductTypeRowsField(value, 'product_type') ?? [];
  }
  return (value ?? []) as Array<Record<string, unknown>> | ProductTypeDto[];
}

/** Partial $set fragment for upsize fields (absent key = leave unchanged). */
function upsizePersistPatch(
  updateData: AdminOfferUpdateData,
): Record<string, unknown> {
  return {
    ...(updateData.upsize_start_date !== undefined
      ? { upsize_start_date: updateData.upsize_start_date }
      : {}),
    ...(updateData.upsize_end_date !== undefined
      ? { upsize_end_date: updateData.upsize_end_date }
      : {}),
    ...(updateData.upsize_start_time !== undefined
      ? { upsize_start_time: updateData.upsize_start_time }
      : {}),
    ...(updateData.upsize_end_time !== undefined
      ? { upsize_end_time: updateData.upsize_end_time }
      : {}),
    ...(updateData.upsize_special_commission !== undefined
      ? { upsize_special_commission: updateData.upsize_special_commission }
      : {}),
    ...(updateData.upsize_max_cap !== undefined
      ? { upsize_max_cap: updateData.upsize_max_cap }
      : {}),
    ...(updateData.upsize_all_product_types !== undefined
      ? { upsize_all_product_types: updateData.upsize_all_product_types }
      : {}),
    ...(updateData.upsize_product_types !== undefined
      ? {
          upsize_product_types: coerceProductTypeForPersist(
            updateData.upsize_product_types,
          ),
        }
      : {}),
  };
}

/**
 * #4365, review round 5: a positive upsize Max cap saved with no currency
 * (`withCheckedUpsizeMaxCapCurrency`). On the error filter's allowlist
 * (FEATURE_ERROR_CODES); the admin shows the message, which says to reload.
 */
const UPSIZE_MAX_CAP_CURRENCY_REQUIRED =
  'UPSIZE_MAX_CAP_CURRENCY_REQUIRED' satisfies typeof ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_REQUIRED_CODE;

/**
 * When an operator edits a partner offer in the Brands edit modal (`updateOffer`)
 * and keeps it active (`disabled: false`) or marks it as a Top Brand
 * (`extra_store: true`), promote `status` from `'pending_review'` to `'approved'`
 * and backfill `offer_name` / `description` from partner fields so
 * `ACTIVE_OFFER_FILTER` and customer surfaces (`/offer`, `/offer/top-brands`)
 * include the brand.
 *
 * #3825 (26 Oct 2026): a save un-hides a row, restoring `partner_availability`
 * from `'unavailable'` to `'available'`, only when it switches the row on (it
 * was switched off and this save leaves it on) or approves it. Any other edit
 * leaves a hidden row hidden, so keeping an approved row on or putting it in
 * Top Brands does not un-hide it. Unhide (with its probe and checks) is the
 * way back.
 */
function resolveAdminOfferLifecyclePatch(
  offer: {
    status?: unknown;
    partner_availability?: unknown;
    disabled?: unknown;
    extra_store?: unknown;
    offer_name?: unknown;
    offer_name_display?: unknown;
    partner_display_name?: unknown;
    description?: unknown;
    partner_description?: unknown;
  },
  updateData: AdminOfferUpdateData,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const nextDisabled = Boolean(updateData.disabled ?? offer.disabled);
  const nextExtraStore = Boolean(updateData.extra_store ?? offer.extra_store);
  const currentStatus =
    typeof offer.status === 'string' ? offer.status.trim().toLowerCase() : '';
  const approves =
    currentStatus === 'pending_review' && (!nextDisabled || nextExtraStore);
  if (approves) {
    patch.status = 'approved';
    patch.reviewed_at = new Date();
    patch.rejection_reason = undefined;
  }
  const switchesOn = offer.disabled === true && !nextDisabled;
  const currentAvailability =
    typeof offer.partner_availability === 'string'
      ? offer.partner_availability.trim().toLowerCase()
      : '';
  if (currentAvailability === 'unavailable' && (switchesOn || approves)) {
    patch.partner_availability = 'available';
    // #4108: the saved hide reason goes with the un-hide, as the auto-return clears it.
    Object.assign(patch, PARTNER_HIDDEN_CLEARED);
  }
  const existingOfferName =
    typeof offer.offer_name === 'string' ? offer.offer_name.trim() : '';
  if (!existingOfferName) {
    const fallbackName = [
      updateData.offer_name_display,
      offer.offer_name_display,
      offer.partner_display_name,
    ]
      .map((candidate) =>
        typeof candidate === 'string' ? candidate.trim() : '',
      )
      .find((candidate) => candidate.length > 0);
    if (fallbackName) {
      patch.offer_name = fallbackName;
    }
  }
  const existingDescription =
    typeof offer.description === 'string' ? offer.description.trim() : '';
  const partnerDescription =
    typeof offer.partner_description === 'string'
      ? offer.partner_description.trim()
      : '';
  if (!existingDescription && partnerDescription) {
    patch.description = offer.partner_description;
  }
  return patch;
}

/**
 * #3112: refuses an editor save that puts a programme live while "Partner
 * allows cashback" is unanswered, using the row the write path just read.
 *
 * Going live is switching an Off row on, or approving a row waiting for
 * review, which this save does under the same rule as
 * `resolveAdminOfferLifecyclePatch` (kept on, or put in Top Brands). An
 * answer sent in the same save counts. A row that is already on and approved
 * is never blocked, so a live programme from before the question can still be
 * edited or switched off, and its customers see no change.
 */
function assertAdminSaveGoLiveAnswered(
  offer: {
    status?: unknown;
    disabled?: unknown;
    extra_store?: unknown;
    cashback_allowed?: unknown;
  },
  updateData: AdminOfferUpdateData,
): void {
  if (typeof updateData.cashback_allowed === 'boolean') return;
  const nextDisabled = Boolean(updateData.disabled ?? offer.disabled);
  const nextExtraStore = Boolean(updateData.extra_store ?? offer.extra_store);
  const waitingForReview =
    typeof offer.status === 'string' &&
    offer.status.trim().toLowerCase() === 'pending_review';
  const approves = waitingForReview && (!nextDisabled || nextExtraStore);
  const switchesOn = offer.disabled === true && !nextDisabled;
  if (approves || switchesOn) {
    assertCashbackAllowedAnswered(offer.cashback_allowed);
  }
}

/**
 * #3112 S4: refuses an editor save that puts a programme live without a
 * member rate (`assertMemberRateForGoLive`), using the row the write path just
 * read merged with the rates sent in the same save. It also refuses, first, an
 * AccessTrade link on a row that is not an AccessTrade programme (#3808).
 *
 * Going live here means the row is on after the save and was not live before:
 * it was switched off, or it was waiting for review and this save approves it
 * while keeping it on. A save that approves a row but leaves it off (Top
 * Brands on an Off row) is not live yet; its switch-on is checked later. A row
 * that is already live is never blocked, so a live programme with no member
 * rate can still be edited or switched off.
 */
function assertAdminSaveGoLiveMemberRate(
  offer: AdminSaveGoLiveRow,
  updateData: AdminOfferUpdateData,
): void {
  if (!adminSaveGoesLive(offer, updateData)) return;
  // The link the write stores: a blank or null send keeps the stored link.
  assertGoLiveLinkCarriesMemberTag({
    source: offer.source,
    tracking_link: resolveAdminOfferLinkFields(offer, updateData).tracking_link,
  });
  assertMemberRateForGoLive({
    commission_store: updateData.commission_store ?? offer.commission_store,
    product_type:
      updateData.product_type !== undefined
        ? coerceProductTypeForPersist(updateData.product_type)
        : offer.product_type,
  });
}

type LifecycleOfferRow = Parameters<typeof resolveAdminOfferLifecyclePatch>[0];

/** The stored row, or the projection a go-live check reads. */
type AdminSaveGoLiveRow = LifecycleOfferRow & {
  cashback_allowed?: unknown;
  commission_store?: unknown;
  product_type?: unknown;
  source?: unknown;
  tracking_link?: unknown;
};

/**
 * #3112 S4 / #3130 slice D / #3825: an editor save puts the row live when the
 * row is live after the save and was not live before. "Live" is the catalogue
 * rule (`isActiveOffer`, the in-memory twin of `ACTIVE_OFFER_FILTER`) read on
 * the four fields this save can move: the admin switch, the review status, the
 * partner's availability (which `resolveAdminOfferLifecyclePatch` restores) and
 * the cashback answer. The member-rate rule and the programme-rules gate both
 * go by it, so no save puts a row live without them.
 */
function adminSaveGoesLive(
  offer: AdminSaveGoLiveRow,
  updateData: AdminOfferUpdateData,
): boolean {
  const lifecycle = resolveAdminOfferLifecyclePatch(offer, updateData);
  const after = {
    disabled: updateData.disabled ?? offer.disabled,
    status: lifecycle.status ?? offer.status,
    partner_availability:
      lifecycle.partner_availability ?? offer.partner_availability,
    cashback_allowed: updateData.cashback_allowed ?? offer.cashback_allowed,
  };
  return isActiveOffer(after) && !isActiveOffer(offer);
}

/** #3112 S4: the saved row the member-rate flag reads. */
type MemberRateFlagRow = Parameters<typeof memberRateCheck>[0] & {
  countries_iso?: readonly string[] | null;
  countries?: string | null;
};

/** #3112 S4: a save that writes a member rate (headline or product rows). */
function adminSaveSendsMemberRates(updateData: AdminOfferUpdateData): boolean {
  return (
    updateData.commission_store !== undefined ||
    updateData.product_type !== undefined ||
    updateData.upsize_special_commission !== undefined ||
    updateData.upsize_product_types !== undefined
  );
}

type AdminCategoryUpdateData = {
  name?: string;
  image?: Express.Multer.File;
  banner?: Express.Multer.File;
};

const SUPERADMIN_ROLES = ['superadmin', 'super_admin'] as const;
const ADMIN_SECURITY_LOCK_COLLECTION = 'admin_security_locks';
const ADMIN_ROSTER_LOCK_ID = 'superadmin-roster';

function isSuperadminRole(role: unknown): boolean {
  return SUPERADMIN_ROLES.includes(
    String(role ?? '') as (typeof SUPERADMIN_ROLES)[number],
  );
}

function storedAdminRole(role: unknown): string | undefined {
  return typeof role === 'string' && role.length > 0 ? role : undefined;
}

/**
 * Optimistic identity for roster CAS. Legacy rows predate `role` (schema
 * default `'viewer'`). A hydrated document would match `{ role: 'viewer' }`
 * against a BSON doc with no role field and 409. Read lean, then match the
 * stored value or its absence.
 */
function adminRosterIdentityFilter(
  adminId: Types.ObjectId,
  role: unknown,
):
  | { _id: Types.ObjectId; role: string }
  | {
      _id: Types.ObjectId;
      $or: Array<
        { role: { $exists: false } } | { role: null } | { role: string }
      >;
    } {
  const stored = storedAdminRole(role);
  if (stored) {
    return { _id: adminId, role: stored };
  }
  return {
    _id: adminId,
    $or: [{ role: { $exists: false } }, { role: null }, { role: '' }],
  };
}

function adminGeoScopesEqual(left: unknown, right: AdminGeoScope): boolean {
  const a = resolveAccessFromUser({ scope: left }, [SEA_ADMIN_REGION]).scope;
  return (
    a.kind === right.kind &&
    JSON.stringify(a.regionIds ?? []) ===
      JSON.stringify(right.regionIds ?? []) &&
    JSON.stringify(a.countryCodes ?? []) ===
      JSON.stringify(right.countryCodes ?? [])
  );
}

/**
 * #4809, with the rule #4965 set for page 7: the live MyCashback half the
 * admin list and summary fold into each request, by request id.
 *
 * While a request's own money is still to be sent (pending or awaiting
 * payout details, trimmed and lower case: the ledger's
 * `isUnsentReservedWithdrawStatus`, which page 7 reads as
 * `ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES`), a half is folded in only
 * while its own money is still to be sent too. A half rejected or returned on
 * its own is back in the member's balance, and one approved, paid or
 * completed on its own has already left GoGoCash, so adding either to the
 * amount ops wire would pay it twice. The SLA reminder applies the same rule.
 *
 * A request settled, released or in an unknown status keeps every live half,
 * as before. One half per request, the last one read, as before.
 */
function foldedCompanionByRequest<
  Half extends { parent_withdraw_id?: unknown; status?: unknown },
>(
  requests: ReadonlyArray<{ _id?: unknown; status?: unknown } | null>,
  halves: readonly Half[],
): Map<string, Half> {
  const unsentRequests = new Set(
    requests
      .filter((request) => isUnsentReservedWithdrawStatus(request?.status))
      .map((request) => String(request?._id)),
  );
  const byRequest = new Map<string, Half>();
  for (const half of halves) {
    const requestId = String(half.parent_withdraw_id);
    if (
      unsentRequests.has(requestId) &&
      !isUnsentReservedWithdrawStatus(half.status)
    ) {
      continue;
    }
    byRequest.set(requestId, half);
  }
  return byRequest;
}

/**
 * The landing rails a resolved merchandising market means (#6402 Part 27b):
 * head office with no market means every rail of every market, as the rail
 * calls always did; any other caller one market.
 */
function railScopeOf(
  resolved: { kind: 'legacy' } | { kind: 'market'; market: string },
): RailScope {
  return resolved.kind === 'legacy'
    ? { by: 'every-market' }
    : { by: 'market', market: resolved.market };
}

/**
 * The Top brands config a resolved merchandising market means (#6402 Part
 * 27c): head office with no market means the first config the store holds,
 * whatever its market, as the Top brands calls always did; any other caller
 * one market.
 */
function topBrandScopeOf(
  resolved: { kind: 'legacy' } | { kind: 'market'; market: string },
): TopBrandScope {
  return resolved.kind === 'legacy'
    ? { by: 'any-market' }
    : { by: 'market', market: resolved.market };
}

@Injectable()
export class AdminService {
  /** Analytics emits are fire-and-forget; a rejection must be logged, not thrown. */
  private readonly logger = new Logger(AdminService.name);
  constructor(
    @InjectModel(UserAdmin.name) private userAdminModel: Model<UserAdmin>,
    @InjectModel(Withdraw.name) private withdrawModel: Model<Withdraw>,
    @InjectModel(WithdrawFeeCoupon.name)
    private withdrawFeeCouponModel: Model<WithdrawFeeCoupon>,
    @InjectModel(WithdrawFeeCouponRedemption.name)
    private withdrawFeeCouponRedemptionModel: Model<WithdrawFeeCouponRedemption>,
    @InjectModel(GoGoPassBenefitRedemption.name)
    private goGoPassBenefitRedemptionModel: Model<GoGoPassBenefitRedemption>,
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(FeeRate.name) private feeRateModel: Model<FeeRate>,
    @InjectModel(Offer.name) private offerModel: Model<Offer>,
    @InjectModel(Brand.name) private brandModel: Model<Brand>,
    // #6402 Part 28: the categories the update methods read and save, only
    // through their port. In the Category model's place, so no positional
    // argument moves. Required: a module without
    // ADMIN_CATEGORY_PORT_PROVIDER fails to boot.
    private readonly adminCategory: AdminCategoryPort,
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    @InjectModel(UserMyCashback.name)
    private userMyCashbackModel: Model<UserMyCashback>,
    // #6402 Part 27: the home, page and legacy all-brand banners, read and
    // written only through their port (the three banner models).
    private readonly banners: AdminBannersPort,
    @InjectModel(TopBrandConfig.name)
    private topBrandConfigModel: Model<TopBrandConfig>,
    // #6402 Part 27b: the landing rails and the curated-list offer check, read
    // and written only through their port (the LandingRailConfig model).
    private readonly curatedLists: AdminCuratedListsPort,
    @InjectModel(Deeplink.name) private deeplinkModel: Model<Deeplink>,

    private readonly storedMediaService: StoredMediaService,
    private involveService: InvolveService,
    private readonly conversionIngest: ConversionIngestService,
    private userService: UserService,
    private readonly jobService: JobService,
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly policyMediaCleanup: PolicyMediaCleanupService,
    private readonly policyMediaWrite: PolicyMediaWriteService,
    private readonly policyMediaRegistry: PolicyMediaAssetRegistryService,
    private readonly adminActivity: AdminActivityService,
    private readonly countries: CountriesService,
    // #3130 slice D: going live needs the programme's rules record.
    private readonly programmeRules: ProgrammeRulesService,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly analytics?: AnalyticsService,
    /**
     * Optional for the same reason as `analytics`: a member notification is a
     * side effect of a money transition, never a precondition for it. A module
     * that does not wire it still approves withdrawals; it just tells nobody.
     */
    @Optional() private readonly notifications?: NotificationService,
    // Flags a saved payout method when a transfer to it comes back (#3113).
    // Registered in AdminModule; optional only so positional test
    // constructions keep compiling.
    @Optional()
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel?: Model<WithdrawMethod>,
    // #3106: the brand-terms history. Optional so specs that build the
    // service without it keep working; production registers it in AdminModule.
    @Optional()
    @InjectModel(BrandTermsVersion.name)
    private readonly brandTermsVersionModel?: Model<BrandTermsVersion>,
    // #3129 item 4: the save warning reads linked Xtra shops. Optional so a
    // spec that does not register the model still flags catalogue rates.
    // Registered in AdminModule. Read only: a flag never writes a shop.
    @Optional()
    @InjectModel(InvolveShop.name)
    private readonly involveShopModel?: Model<InvolveShop>,
    // #4262: resolve custom role ids on PATCH /admin/:id. Optional so specs
    // that construct AdminService without AdminRoleModule still compile.
    @Optional() private readonly adminRoles?: AdminRoleService,
    // #5650: lists the regions a region scope on PATCH /admin/:id is checked
    // against. Provided by AdminModule. Without it no region id is known, so a
    // region scope is refused (400); a country scope names no region.
    @Optional() private readonly adminScope?: AdminScopeService,
    // #6402 Part 42: the offer review's reads and writes (approve, reject,
    // the country membership, the member-rate check and the terms history),
    // and the Fee Structure and Xtra shop reads the offer save shares. Last,
    // so no positional argument moves. Not `@Optional()`: a module without
    // ADMIN_OFFER_REVIEW_PORT_PROVIDER fails to boot; the `?` only lets the
    // older positional constructions that stop before it compile.
    private readonly offerReview?: AdminOfferReviewPort,
    // #6402 Part 27c: the Top brands config and the offer and brand reads
    // around it, read and written only through their port. Last, so no
    // positional argument moves (the TopBrandConfig and Brand models stay in
    // their places until Part 44, the first for the offer module's membership
    // bridge). Not `@Optional()`: a module without
    // ADMIN_TOP_BRANDS_PORT_PROVIDER fails to boot; the `?` only lets the
    // older positional constructions that stop before it compile.
    private readonly topBrands?: AdminTopBrandsPort,
    // #6402 Part 43: the offer save's reads and writes (the brand page's
    // save, its checks and the programme history's before, the partner
    // currency accept and the brand terms history), read and written only
    // through their port. Last, so no positional argument moves (the Offer
    // and BrandTermsVersion models stay injected until Part 44, for the
    // money half). Not `@Optional()`: a module without
    // ADMIN_OFFER_SAVE_PORT_PROVIDER fails to boot; the `?` only lets the
    // older positional constructions that stop before it compile.
    private readonly offerSave?: AdminOfferSavePort,
  ) {}

  private async registeredCmsCodes(): Promise<readonly string[]> {
    return this.countries.listIso2Codes();
  }

  private async surfaceMediaCleanup<T>(
    saved: T,
    requestKey: string,
    code: 'OFFER_MEDIA_CLEANUP_PENDING' | 'CATEGORY_MEDIA_CLEANUP_PENDING',
  ): Promise<T | (Record<string, unknown> & { media_cleanup_pending: true })> {
    let cleanup: { deleted: number; pending: number };
    try {
      cleanup = await this.policyMediaCleanup.processRequest(requestKey);
    } catch {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code,
        message: `The update committed, but media cleanup is pending. Retry with key ${requestKey}.`,
        request_key: requestKey,
      });
    }
    if (cleanup.pending === 0) return saved;
    const value =
      saved &&
      typeof saved === 'object' &&
      'toObject' in saved &&
      typeof saved.toObject === 'function'
        ? saved.toObject()
        : saved && typeof saved === 'object'
          ? { ...saved }
          : { value: saved };
    return {
      ...(value as Record<string, unknown>),
      media_cleanup_pending: true,
      media_cleanup_request_key: requestKey,
    };
  }
  create(_createAdminDto: CreateAdminDto) {
    void _createAdminDto;
    return 'This action adds a new admin';
  }

  async findAll(
    page: number = 1,
    limit: number = 10,
    search: string | undefined,
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    const roster = adminRosterScopeFilter(access.countrySet, [
      SEA_ADMIN_REGION,
    ]);
    if (roster.kind === 'empty') {
      return {
        data: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 0,
        },
      };
    }

    const skip = (page - 1) * limit;

    const searchFilter = search
      ? {
          $or: [
            { username: { $regex: escapeRegexLiteral(search), $options: 'i' } },
            { email: { $regex: escapeRegexLiteral(search), $options: 'i' } },
          ],
        }
      : null;
    const query =
      roster.kind === 'unrestricted'
        ? (searchFilter ?? {})
        : searchFilter
          ? { $and: [searchFilter, roster.filter] }
          : roster.filter;

    const [data, total] = await Promise.all([
      this.userAdminModel
        .find(query)
        .select('-password')
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.userAdminModel.countDocuments(query).exec(),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data: data.map((row) => ({
        ...row,
        ...presentAdminGeo(resolveAccessFromUser(row, [SEA_ADMIN_REGION])),
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  findOne(id: string) {
    return this.userAdminModel
      .findById(requireObjectId(id))
      .select('-password')
      .exec();
  }

  async update(
    id: string,
    updateAdminDto: UpdateAdminDto,
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    const adminId = requireObjectId(id, 'admin id');
    const role = await this.requireAssignableAdminRole(
      updateAdminDto.role,
      actor.role,
    );
    const actorId = requireTrimmedString(actor.id, 128, 'admin actor id');
    const actorLabel = requireTrimmedString(
      actor.label || actor.id,
      320,
      'admin actor label',
    );
    // #5650: each region id on the edit is lower-cased and must name a region
    // that exists. The regions are read before the roster lock is taken, so no
    // read waits inside it; an edit that sends no scope reads none.
    const regions =
      updateAdminDto.scope !== undefined
        ? await this.adminScope?.listRegions()
        : undefined;
    const { updated, changed } = await this.withAdminRosterLock(
      async (session) => {
        const previous = await this.userAdminModel
          .findById(adminId)
          .select('-password')
          .session(session)
          .lean()
          .exec();
        if (!previous) {
          throw new NotFoundException('Admin user not found.');
        }
        const nextScope =
          updateAdminDto.scope !== undefined
            ? requireInviteAdminGeoScope(updateAdminDto.scope, regions)
            : undefined;
        const scopeUnchanged =
          nextScope === undefined ||
          adminGeoScopesEqual(previous.scope, nextScope);
        // The admin UI resends the target's current scope on every role
        // change, so only a scope that differs from the stored one is a scope
        // change and gets the invite cap.
        assertActorCanManageAdmin(
          access,
          actorId,
          { id: String(previous._id), scope: previous.scope },
          scopeUnchanged ? undefined : nextScope,
        );
        // #5705: a save made from an older read (another Super Admin changed
        // the role or the countries after the page read them) writes nothing.
        // After the country gate, so an admin outside the target's countries
        // learns nothing about the role; before the no-op and the
        // last-Super-Admin check, so a stale Undo is refused, not replayed.
        assertAdminSaveNotStale(previous, updateAdminDto);
        const previousRole = storedAdminRole(previous.role);
        const roleUnchanged = previousRole === role;
        if (roleUnchanged && scopeUnchanged) {
          return { previous, updated: previous, changed: false };
        }
        if (
          !roleUnchanged &&
          isSuperadminRole(previousRole) &&
          !isSuperadminRole(role)
        ) {
          await this.assertAnotherSuperadminExists(session);
        }

        const patch: { role?: string; scope?: AdminGeoScope } = {};
        if (!roleUnchanged) patch.role = role;
        if (nextScope !== undefined) patch.scope = nextScope;

        const updated = await this.userAdminModel
          .findOneAndUpdate(
            adminRosterIdentityFilter(adminId, previousRole),
            mongoSetUpdate(patch),
            { returnDocument: 'after', session },
          )
          .select('-password')
          .exec();
        if (!updated) {
          throw new ConflictException(
            'The admin role changed while you were editing. Refresh and try again.',
          );
        }
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actorId,
            actor_label: actorLabel,
            action: roleUnchanged
              ? 'admin_scope.changed'
              : 'admin_role.changed',
            entity_type: 'admin_user',
            entity_id: String(updated._id),
            summary: roleUnchanged
              ? `Admin scope updated for ${updated.email}`
              : `Admin role ${previousRole ?? 'unset'} → ${updated.role}`,
            metadata: {
              email: updated.email,
              previous_role: previousRole ?? null,
              role: updated.role,
              ...(nextScope !== undefined ? { scope: nextScope } : {}),
            },
          },
          session,
        );
        return { previous, updated, changed: true };
      },
    );

    if (!changed) return updated;
    return updated;
  }

  async updateRequestWithdraw(
    updateRequestWithdrawDto: UpdateRequestWithdrawDto,
    file: Express.Multer.File,
    actor: AdminActor,
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    const withdrawId = requireObjectId(
      updateRequestWithdrawDto.id,
      'withdraw id',
    );
    const nextStatus = requireOneOf(
      requireTrimmedString(
        updateRequestWithdrawDto.status,
        64,
        'withdraw status',
      ).toLowerCase(),
      WITHDRAW_ADMIN_STATUSES,
      'withdraw status',
    );
    if (nextStatus === 'approved' || nextStatus === 'paid') {
      assertWithdrawalSettlementsEnabled();
    }
    // A rejection ends a member's request with no money and, until this field,
    // no explanation — support had only the status to answer "why was mine
    // refused?". Checked HERE, before the upload and the transaction, for the
    // same reason the settlement guard is: a request that cannot succeed should
    // not first write a file or open a session.
    //
    // Enforced in the service rather than the admin form because the form is one
    // caller. A rule that lives only in the UI is a habit, not a guarantee about
    // what is in the database.
    let rejectionReason: string | undefined;
    if (nextStatus === 'rejected') {
      const raw = updateRequestWithdrawDto.rejection_reason;
      if (typeof raw !== 'string' || !raw.trim()) {
        throw new BadRequestException(
          'A reason is required when rejecting a withdrawal request.',
        );
      }
      // Bounded like every other admin-authored string on this path: this is
      // free text landing on a money record.
      rejectionReason = requireTrimmedString(raw, 500, 'rejection reason');
    }
    let payoutCorrectionFields: string[] | undefined;
    let payoutCorrectionNote: string | undefined;
    if (nextStatus === AWAITING_PAYOUT_DETAILS) {
      payoutCorrectionFields = normalizePayoutCorrectionFields(
        updateRequestWithdrawDto.payout_correction_fields,
      );
      if (payoutCorrectionFields.length === 0) {
        throw new BadRequestException(
          'Name at least one field the member must correct (account number, account name, or bank name).',
        );
      }
      const rawNote = updateRequestWithdrawDto.payout_correction_note;
      if (typeof rawNote === 'string' && rawNote.trim()) {
        payoutCorrectionNote = requireTrimmedString(
          rawNote,
          500,
          'payout correction note',
        );
      }
    }
    // #3113, founder decision Q2 (2026-10-03): the bank sent a confirmed
    // transfer back. Reason and evidence are checked here, before the upload
    // and the transaction, like the rejection reason. The reason is
    // admin-only; the member is told what to fix through the correction
    // fields, which default to the account number.
    let returnReason: string | undefined;
    let returnCorrectionFields: string[] | undefined;
    let returnCorrectionNote: string | undefined;
    if (nextStatus === WITHDRAW_RETURNED) {
      const raw = updateRequestWithdrawDto.return_reason;
      if (typeof raw !== 'string' || !raw.trim()) {
        throw new BadRequestException(
          'A reason is required when marking a transfer as returned.',
        );
      }
      returnReason = requireTrimmedString(raw, 500, 'return reason');
      if (!file) {
        throw new BadRequestException(
          'Attach the bank evidence that the transfer was returned.',
        );
      }
      const named = normalizePayoutCorrectionFields(
        updateRequestWithdrawDto.payout_correction_fields,
      );
      returnCorrectionFields = named.length > 0 ? named : ['account_number'];
      const rawNote = updateRequestWithdrawDto.payout_correction_note;
      if (typeof rawNote === 'string' && rawNote.trim()) {
        returnCorrectionNote = requireTrimmedString(
          rawNote,
          500,
          'payout correction note',
        );
      }
    }
    const actorId = requireTrimmedString(actor.id, 128, 'admin actor id');
    const actorLabel = requireTrimmedString(
      actor.label || actor.id,
      320,
      'admin actor label',
    );
    let slipFile: string | undefined;
    let returnEvidenceFile: string | undefined;
    if (file) {
      const stored = await this.storedMediaService.upload(
        file,
        MEDIA_FOLDER.WITHDRAW_SLIPS,
      );
      // A return's file is evidence of the RETURN. It never touches the
      // payout slip, which stays immutable once attached.
      if (nextStatus === WITHDRAW_RETURNED) returnEvidenceFile = stored;
      else slipFile = stored;
    }

    let session: ClientSession | undefined;
    let updated: WithdrawDocument | undefined;
    let previousStatus: string | undefined;
    let statusChanged = false;
    let previousSlipFile: string | undefined;
    let slipChanged = false;
    let companionStatusChanges = 0;
    // MyCashback halves that move with this request, for the member notice
    // amount (#3113).
    let liveCompanionAmountTotal = 0;
    // A returned -> returned replay commits nothing, so its upload is unused.
    let returnEvidenceUnused = false;
    let payoutMethodsFlagged = 0;
    try {
      session = await this.connection.startSession();
      await session.withTransaction(async () => {
        // Mongo may retry this callback after a transient conflict. Clear all
        // attempt-local audit state so an aborted attempt cannot leak events.
        updated = undefined;
        previousStatus = undefined;
        statusChanged = false;
        previousSlipFile = undefined;
        slipChanged = false;
        companionStatusChanges = 0;
        liveCompanionAmountTotal = 0;
        returnEvidenceUnused = false;
        payoutMethodsFlagged = 0;

        const existing = await this.withdrawModel
          .findById(withdrawId)
          .session(session)
          .exec();
        if (!existing) {
          throw new NotFoundException('Withdrawal request not found.');
        }
        const owner = existing.user_id
          ? await this.userModel
              .findById(existing.user_id)
              .session(session)
              .lean()
              .exec()
          : null;
        assertInScope(marketCodesOf(owner ?? {}), access.countrySet);
        // #3113 two-person rule: whoever approves, pays or records a return
        // is not the member who requested the withdrawal. Refused before any
        // write; the catch below deletes an uploaded slip or evidence file.
        if (
          nextStatus === 'approved' ||
          nextStatus === 'paid' ||
          nextStatus === WITHDRAW_RETURNED
        ) {
          assertTwoPersonApproval({
            approverEmail: actor.email,
            requesterEmail: (owner as { email?: unknown } | null)?.email,
          });
        }

        if (existing.method !== 'bank_transfer') {
          throw new ConflictException(
            'This endpoint can update bank-transfer withdrawals only. Use the dedicated settlement action for other payout methods.',
          );
        }

        // #3113: a MyCashback companion comes back only with its parent.
        // Returned on its own it would release the MyCashback half while the
        // parent stays approved and reserved, so that money could become
        // withdrawable a second time. Refused before any write; the catch
        // below deletes the uploaded evidence.
        if (nextStatus === WITHDRAW_RETURNED && existing.parent_withdraw_id) {
          throw new ConflictException(
            'Record the return on the main withdrawal; the MyCashback half comes back with it.',
          );
        }

        previousStatus = String(existing.status).trim().toLowerCase();
        if (existing.withdraw_mode === 'manual' && nextStatus === 'approved') {
          throw new ConflictException(
            'Manual withdrawals must be completed with mark-paid.',
          );
        }
        previousSlipFile = existing.slip_file;
        slipChanged = Boolean(slipFile && slipFile !== existing.slip_file);
        if (slipChanged && existing.slip_file) {
          throw new ConflictException(
            'Payout evidence is immutable once attached. Use a dedicated correction workflow.',
          );
        }
        if (!isAllowedWithdrawStatusTransition(previousStatus, nextStatus)) {
          throw new ConflictException(
            `Withdrawal status cannot change from ${previousStatus} to ${nextStatus}.`,
          );
        }
        statusChanged = previousStatus !== nextStatus;
        // #4809: a row whose own MyCashback void stamp is set (#810) no longer
        // settles against a MyCashback balance, so its amount can be withdrawn
        // again. It is never asked for payout details (an ask or a re-ask), never
        // moved back to pending (the admin undo of an ask) and never moved to a
        // settled status. Rejecting it and returning an approved one stay
        // allowed. Refused before any write; the catch below deletes an uploaded
        // slip.
        if (
          isSelfVoidedWithdraw(existing) &&
          (nextStatus === AWAITING_PAYOUT_DETAILS ||
            (statusChanged &&
              (isSettledWithdrawStatus(nextStatus) ||
                nextStatus === 'pending')))
        ) {
          throw selfVoidedWithdrawConflict('admin');
        }

        if (
          statusChanged &&
          nextStatus === 'approved' &&
          !slipFile &&
          !existing.slip_file
        ) {
          throw new ConflictException(
            'Bank-transfer payout evidence is required before approval.',
          );
        }

        if (statusChanged && nextStatus === 'approved') {
          // #5441: the same member lock as WithdrawService.runSerializedWithdraw,
          // so a merged (closed) account is never locked and nothing is
          // approved on it (`merged-account-lock.ts`).
          const payoutUser = await this.userModel
            .findOneAndUpdate(
              {
                _id: existing.user_id,
                wallet_frozen: { $ne: true },
                ...NOT_MERGED,
              },
              { $inc: { withdraw_lock_seq: 1 } },
              { returnDocument: 'after', session },
            )
            .exec();
          if (!payoutUser) {
            // The merged check first, through the shared lean read: a hydrated
            // read drops a pointer that is not an id, which would answer
            // "frozen" or "not found" instead of the merged 409 (#5199 round 2).
            if (existing.user_id) {
              await refuseIfMerged(this.userModel, existing.user_id, session);
            }
            const currentUser = await this.userModel
              .findById(existing.user_id)
              .session(session)
              .exec();
            if (currentUser?.wallet_frozen) {
              throw new ForbiddenException(
                'This wallet is frozen. Unfreeze it before approving a payout.',
              );
            }
            throw new NotFoundException('Withdrawal owner not found.');
          }
        }

        if (!statusChanged && !slipFile && !payoutCorrectionFields) {
          returnEvidenceUnused = Boolean(returnEvidenceFile);
          updated = existing;
          return;
        }

        if (statusChanged && nextStatus === WITHDRAW_RETURNED) {
          // Same per-member serialisation point as withdrawal creation: a
          // createBankTransfer running now conflicts with this transaction and
          // retries after it, so it sees the returned-account block (#3113).
          // No frozen-wallet check: money coming back is not a payout.
          // #5441, decided: no NOT_MERGED either. A merged account cannot
          // start a bank transfer (runSerializedWithdraw refuses it), and the
          // bank has already sent this one back, so refusing would only leave
          // a real return unrecorded.
          await this.userModel
            .updateOne(
              { _id: existing.user_id },
              { $inc: { withdraw_lock_seq: 1 } },
              { session },
            )
            .exec();
        }

        let liveCompanions: DualPayoutCompanionRow[] = [];
        if (statusChanged) {
          liveCompanions = (await this.withdrawModel
            .find(liveCompanionMongoFilter(withdrawId))
            .session(session)
            .lean()
            .exec()) as DualPayoutCompanionRow[];
          // The member notice names what moved with the parent; a half
          // already released never reached the bank, so it is not counted.
          liveCompanionAmountTotal = liveCompanions
            .filter(
              (row) =>
                nextStatus !== WITHDRAW_RETURNED ||
                canonicalWithdrawStatus(row.status) === previousStatus,
            )
            .reduce((sum, row) => sum + (Number(row.amount_total) || 0), 0);
          const ready = evaluateDualPayoutSettlement({
            expectedCompanionAmount: existing.mycashback_companion_amount,
            companions: liveCompanions,
            previousStatus,
            nextStatus,
          });
          if (ready.ok === false) {
            throw dualPayoutIncompleteConflict(ready);
          }
          // Full refund (#3113): the MyCashback half must come back with the
          // GoGoCash half. A live half still reserved in any other status
          // would not match the companion update below and would stay
          // reserved, leaving the member short by its amount, so the return
          // is refused before any write. A half already released (rejected or
          // returned) holds no money and is left as it is.
          if (
            nextStatus === WITHDRAW_RETURNED &&
            liveCompanions.some((row) => {
              const status = canonicalWithdrawStatus(row.status);
              return (
                status !== previousStatus && !isReleasedWithdrawStatus(status)
              );
            })
          ) {
            throw new ConflictException(
              'The MyCashback half of this withdrawal is not in the same state as the GoGoCash half, so it cannot be returned with it. Nothing was changed.',
            );
          }
        }

        const withdrawCas: Record<string, unknown> = {
          _id: withdrawId,
          status: existing.status,
        };
        if (slipFile) {
          if (existing.slip_file) {
            withdrawCas.slip_file = existing.slip_file;
          } else {
            withdrawCas.$or = [
              { slip_file: { $exists: false } },
              { slip_file: null },
              { slip_file: '' },
            ];
          }
        }

        const nextWithdraw = await this.withdrawModel
          .findOneAndUpdate(
            withdrawCas,
            withPayoutCorrectionClockReset(
              mongoSetUpdate({
                status: nextStatus,
                ...(slipFile ? { slip_file: slipFile } : {}),
                ...(statusChanged && nextStatus === 'approved'
                  ? { approved_by: actorId, approved_at: new Date() }
                  : {}),
                // Written on the rejection itself so the reason and the status it
                // explains land in the same atomic update — a separate write could
                // leave a rejected request with no reason on it.
                ...(rejectionReason
                  ? { rejection_reason: rejectionReason }
                  : {}),
                ...(payoutCorrectionFields
                  ? {
                      payout_correction_fields: payoutCorrectionFields,
                      payout_correction_requested_at: new Date(),
                      payout_correction_requested_by: actorId,
                      ...(payoutCorrectionNote
                        ? { payout_correction_note: payoutCorrectionNote }
                        : {}),
                    }
                  : {}),
                // #3113: written in the same atomic update as the status, so a
                // return never exists without its reason, evidence and ask.
                ...(statusChanged && nextStatus === WITHDRAW_RETURNED
                  ? {
                      returned_at: new Date(),
                      returned_by: actorId,
                      return_reason: returnReason,
                      return_evidence_file: returnEvidenceFile,
                      payout_correction_fields: returnCorrectionFields,
                      payout_correction_requested_at: new Date(),
                      payout_correction_requested_by: actorId,
                      ...(returnCorrectionNote
                        ? { payout_correction_note: returnCorrectionNote }
                        : {}),
                    }
                  : {}),
                // #3113: the 3-day payout clock pauses while the member owes us
                // bank details. The pause starts and ends with the status.
                ...withdrawSlaPauseFields({
                  previousStatus,
                  nextStatus,
                  row: existing,
                  now: new Date(),
                }),
              }),
              // #3473: an ask starts a new payout-details clock (see the
              // expiry job). A return is not an ask of this clock.
              payoutCorrectionFields !== undefined,
            ),
            { returnDocument: 'after', session },
          )
          .exec();
        if (!nextWithdraw) {
          throw new ConflictException(
            'The withdrawal changed while you were editing. Refresh and try again.',
          );
        }
        updated = nextWithdraw;

        // A re-ask keeps the status, so the block below does not run for it.
        // Its MyCashback halves still take the new ask time, so the admin view
        // and the audit read the same clock for the whole request (#3473).
        if (!statusChanged && payoutCorrectionFields !== undefined) {
          await this.withdrawModel
            .updateMany(
              {
                ...liveCompanionMongoFilter(withdrawId),
                status: existing.status,
              },
              {
                $set: {
                  payout_correction_fields: payoutCorrectionFields,
                  payout_correction_requested_at: new Date(),
                  payout_correction_requested_by: actorId,
                  ...(payoutCorrectionNote
                    ? { payout_correction_note: payoutCorrectionNote }
                    : {}),
                },
                $unset: payoutCorrectionClockUnset(),
              },
              { session },
            )
            .exec();
        }

        if (statusChanged) {
          const companions = await this.withdrawModel
            .updateMany(
              {
                ...liveCompanionMongoFilter(withdrawId),
                status: existing.status,
              },
              withPayoutCorrectionClockReset(
                mongoSetUpdate({
                  status: nextStatus,
                  ...(payoutCorrectionFields
                    ? {
                        payout_correction_fields: payoutCorrectionFields,
                        payout_correction_requested_at: new Date(),
                        payout_correction_requested_by: actorId,
                        ...(payoutCorrectionNote
                          ? { payout_correction_note: payoutCorrectionNote }
                          : {}),
                      }
                    : {}),
                }),
                payoutCorrectionFields !== undefined,
              ),
              { session },
            )
            .exec();
          companionStatusChanges = Number(
            companions.matchedCount ?? companions.modifiedCount ?? 0,
          );
          const settled = evaluateDualPayoutSettlement({
            expectedCompanionAmount: existing.mycashback_companion_amount,
            companions: liveCompanions,
            previousStatus,
            nextStatus,
            companionUpdateMatchedCount: companionStatusChanges,
          });
          if (settled.ok === false) {
            throw dualPayoutIncompleteConflict(settled);
          }
          if (nextStatus === WITHDRAW_RETURNED) {
            // Every half still reserved was checked to be in the parent's
            // status above; each must also have been written. Fail closed; the
            // transaction undoes the parent's write.
            const reservedCompanions = liveCompanions.filter(
              (row) => canonicalWithdrawStatus(row.status) === previousStatus,
            ).length;
            if (companionStatusChanges !== reservedCompanions) {
              throw new ConflictException(
                'The MyCashback half of this withdrawal could not be returned with the GoGoCash half. Nothing was changed; refresh and try again.',
              );
            }
          }
        }

        // Rejected and returned (#3113) both release the reservation, so both
        // give the GoGoPass waiver slot and the fee coupon back.
        const releaseLabel =
          nextStatus === WITHDRAW_RETURNED
            ? 'a returned transfer'
            : 'withdraw reject';
        // The release itself is shared with the payout-details expiry job
        // (#3473), so both paths give the slot and the coupon back the same way.
        // A status change is needed: a replay of an already-released row never
        // reaches this block.
        if (statusChanged) {
          await releaseWithdrawReservation(
            {
              goGoPassBenefitRedemptionModel:
                this.goGoPassBenefitRedemptionModel,
              withdrawFeeCouponRedemptionModel:
                this.withdrawFeeCouponRedemptionModel,
              withdrawFeeCouponModel: this.withdrawFeeCouponModel,
              adminActivity: this.adminActivity,
            },
            {
              withdrawId,
              couponId: existing.coupon_id,
              previousStatus,
              nextStatus,
              releaseLabel,
              actor: {
                actor_type: 'admin',
                actor_id: actorId,
                actor_label: actorLabel,
              },
              session,
            },
          );
        }

        if (
          statusChanged &&
          nextStatus === WITHDRAW_RETURNED &&
          this.withdrawMethodModel &&
          payoutAccountKey(existing.account_number)
        ) {
          // The member must fix the account the bank refused before using it
          // again: flag every saved method for it. Matched as one account by
          // `isSamePayoutAccount`: the digits, since a method can hold the
          // number with the separators the member typed, and a PromptPay
          // phone with or without its leading 0. Cleared by the member's
          // correction (WithdrawService.correctPayoutDetails or the method
          // editor).
          const savedMethods = (await this.withdrawMethodModel
            .find(
              { user_id: existing.user_id },
              { account_no: 1, bank_name: 1 },
            )
            .session(session)
            .lean()
            .exec()) as Array<{
            _id: Types.ObjectId;
            account_no?: unknown;
            bank_name?: unknown;
          }>;
          const methodIds = payoutMethodIdsForAccounts(savedMethods, [
            withdrawRowAccount(existing),
          ]);
          if (methodIds.length > 0) {
            const flagged = await this.withdrawMethodModel
              .updateMany(
                { _id: { $in: methodIds }, user_id: existing.user_id },
                {
                  $set: {
                    needs_update_at: new Date(),
                    needs_update_reason: 'transfer_returned',
                  },
                },
                { session },
              )
              .exec();
            payoutMethodsFlagged = Number(flagged.modifiedCount ?? 0);
          }
        }

        if (slipChanged && slipFile) {
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actorId,
              actor_label: actorLabel,
              action: 'withdraw.slip_updated',
              entity_type: 'withdraw',
              entity_id: String(withdrawId),
              summary: 'Updated withdrawal payout evidence',
              metadata: {
                previous_slip_file: previousSlipFile,
                slip_file: slipFile,
                status: nextStatus,
              },
            },
            session!,
          );
        }

        if (statusChanged) {
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actorId,
              actor_label: actorLabel,
              action: 'withdraw.status_changed',
              entity_type: 'withdraw',
              entity_id: String(withdrawId),
              summary: `Withdraw status ${previousStatus ?? 'unknown'} → ${nextStatus}`,
              metadata: {
                from: previousStatus,
                to: nextStatus,
                coupon_code: updated?.coupon_code,
                amount_net: updated?.amount_net,
                companion_status_changes: companionStatusChanges,
                ...(payoutCorrectionFields
                  ? { payout_correction_fields: payoutCorrectionFields }
                  : {}),
                ...(nextStatus === WITHDRAW_RETURNED
                  ? {
                      return_reason: returnReason,
                      return_evidence_file: returnEvidenceFile,
                      payout_correction_fields: returnCorrectionFields,
                      payout_methods_flagged: payoutMethodsFlagged,
                    }
                  : {}),
              },
            },
            session!,
          );
        }
      });
    } catch (error: unknown) {
      const uploadedFile = slipFile ?? returnEvidenceFile;
      if (!uploadedFile) throw error;

      let authoritative: WithdrawDocument | null;
      try {
        const authoritativeQuery = this.withdrawModel.findById(withdrawId);
        authoritative = await (
          returnEvidenceFile
            ? authoritativeQuery.select('+return_evidence_file')
            : authoritativeQuery
        )
          .read('primary')
          .exec();
      } catch {
        // The transaction may have committed even though the driver surfaced an
        // error. Without a primary read we cannot prove that this object is
        // unreferenced, so preserving payout evidence is the only safe action.
        throw new ServiceUnavailableException({
          statusCode: 503,
          code: 'WITHDRAW_EVIDENCE_COMMIT_OUTCOME_UNKNOWN',
          message:
            'The withdrawal evidence update may have committed, but its outcome could not be confirmed. Do not retry or replace the evidence; contact support.',
        });
      }

      if (
        slipFile
          ? authoritative?.slip_file === slipFile
          : authoritative?.return_evidence_file === returnEvidenceFile
      ) {
        // UnknownTransactionCommitResult can be reported after a successful
        // commit. The unique fresh reference is authoritative proof that this
        // request committed, so reconcile to the stored record and continue.
        updated = authoritative;
      } else {
        try {
          await this.storedMediaService.deleteStored(uploadedFile);
        } catch {
          throw new ServiceUnavailableException({
            statusCode: 503,
            code: 'WITHDRAW_EVIDENCE_CLEANUP_PENDING',
            message:
              'The withdrawal update failed and uploaded evidence cleanup is pending. Contact support before retrying.',
          });
        }
        throw error;
      }
    } finally {
      await session?.endSession();
    }

    // Analytics AFTER commit. Skip approveWithdrawRequest's on-chain path —
    // bank-transfer admin "approved" is the payout-confirmed success state.
    if (
      this.analytics &&
      statusChanged &&
      updated &&
      previousStatus === 'pending'
    ) {
      const userId = String(updated.user_id ?? '');
      const amount = Number(updated.amount_net ?? 0);
      const withdrawMethod = String(updated.method || 'bank_transfer');
      if (nextStatus === 'approved' || nextStatus === 'paid') {
        this.analytics
          .capture(
            'cashback_withdraw_success',
            { userId, platform: 'api' },
            {
              withdraw_method: withdrawMethod,
              amount_band: amountBand(amount),
            },
          )
          .catch((error: unknown) =>
            this.logger.error(
              `Analytics emit failed for cashback_withdraw_success: ${
                error instanceof Error ? error.name : 'unknown error'
              }`,
            ),
          );
      } else if (nextStatus === 'rejected') {
        this.analytics
          .capture(
            'withdraw_failed',
            { userId, platform: 'api' },
            {
              failure_reason: WITHDRAW_FAILURE_REASON.ADMIN_REJECTED,
              amount_band: amountBand(amount),
            },
          )
          .catch((error: unknown) =>
            this.logger.error(
              `Analytics emit failed for withdraw_failed: ${
                error instanceof Error ? error.name : 'unknown error'
              }`,
            ),
          );
      }
    }

    // MONEY-PATH NOTIFICATION — fire-and-forget, after commit.
    // Reached only once the transaction above has committed (or a provably
    // committed outcome was reconciled), so the member is never told about an
    // approval that did not happen. Only a real pending -> approved transition
    // notifies: a replay of an already-approved row, or a legacy `completed`
    // row being renamed to `approved`, is not news to the member. The stored
    // status is re-checked rather than trusting the in-memory flags alone.
    if (
      statusChanged &&
      updated &&
      previousStatus === 'pending' &&
      nextStatus === 'approved' &&
      canonicalWithdrawStatus(updated.status) === 'approved'
    ) {
      this.notifyWithdrawalApproved(updated);
    }

    if (returnEvidenceUnused && returnEvidenceFile) {
      // A replay of an already-returned transfer: nothing references this
      // upload. Best effort; an orphan object is not a money problem.
      await this.storedMediaService
        .deleteStored(returnEvidenceFile)
        .catch(() =>
          this.logger.warn(
            'Unused returned-transfer evidence could not be deleted.',
          ),
        );
    }

    // #3113: tell a bank-transfer member when the withdrawal could not be
    // completed or came back from the bank. Same rules as the approval notice
    // above: after commit, real transitions only, never failing the action.
    this.notifyBankTransferOutcome({
      updated,
      statusChanged,
      previousStatus,
      nextStatus,
      companionAmountTotal: liveCompanionAmountTotal,
    });

    return updated;
  }

  /**
   * `withdrawal.rejected` (pending or awaiting details -> rejected) and
   * `withdrawal.returned` (approved -> returned) for the member's own
   * bank-transfer row (#3113). A MyCashback companion row, a no-op replay and
   * every other move send nothing. The withdraw id is the occurrence id, so a
   * replayed action cannot notify twice.
   *
   * The amount is what the transfer was for: GGC + the MyCashback halves that
   * moved with it - the fee charged, the formula the SLA reminder and the
   * admin amount cell use. The admin's `rejection_reason` and `return_reason`
   * are admin-only, so neither is passed; the copy's generic wording is shown.
   */
  private notifyBankTransferOutcome(input: {
    updated: WithdrawDocument | undefined;
    statusChanged: boolean;
    previousStatus: string | undefined;
    nextStatus: string;
    companionAmountTotal: number;
  }): void {
    const notifications = this.notifications;
    const { updated, previousStatus, nextStatus } = input;
    if (!notifications || !input.statusChanged || !updated) return;
    if (updated.parent_withdraw_id) return;
    if (String(updated.method ?? '') !== 'bank_transfer') return;
    const stored = canonicalWithdrawStatus(updated.status);

    let event: 'withdrawal.rejected' | 'withdrawal.returned' | undefined;
    if (
      previousStatus === 'approved' &&
      nextStatus === WITHDRAW_RETURNED &&
      stored === WITHDRAW_RETURNED
    ) {
      event = 'withdrawal.returned';
    } else if (
      nextStatus === 'rejected' &&
      stored === 'rejected' &&
      (previousStatus === 'pending' ||
        previousStatus === AWAITING_PAYOUT_DETAILS)
    ) {
      event = 'withdrawal.rejected';
    }
    if (!event) return;
    const notice = event;

    void Promise.resolve()
      .then(() =>
        notifications.dispatch(
          withdrawalNotificationInput(notice, {
            _id: updated._id,
            user_id: updated.user_id,
            amount_net: bankTransferPayoutAmount(
              updated.amount_total,
              input.companionAmountTotal,
              updated.withdraw_fee_final,
            ),
            currency: updated.currency,
            method: updated.method,
          }),
        ),
      )
      .catch((error: unknown) =>
        this.logger.error(
          `${notice} notification failed; the withdrawal transition is unaffected: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  /**
   * Tell the member their bank withdrawal was approved, without ever letting
   * that affect the approval.
   *
   * Deliberately not awaited, and wrapped so even a synchronous throw from the
   * dispatcher lands in the catch: the approval has already committed, and a
   * mail or push outage must not fail it, roll it back, or hold up the admin's
   * response. `NotificationService.dispatch` is idempotent on the withdrawal id,
   * so an admin double-submit cannot notify twice.
   */
  private notifyWithdrawalApproved(record: WithdrawDocument): void {
    const notifications = this.notifications;
    if (!notifications) return;
    void Promise.resolve()
      .then(() =>
        notifications.dispatch(
          withdrawalNotificationInput('withdrawal.approved', {
            _id: record._id,
            user_id: record.user_id,
            amount_net: record.amount_net,
            currency: record.currency,
            method: record.method,
          }),
        ),
      )
      .catch((error: unknown) =>
        this.logger.error(
          `withdrawal.approved notification failed; the approval is unaffected: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  async remove(id: string, actor: AdminActor, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const adminId = requireObjectId(id, 'admin id');
    const actorId = requireTrimmedString(actor.id, 128, 'admin actor id');
    const actorLabel = requireTrimmedString(
      actor.label || actor.id,
      320,
      'admin actor label',
    );
    await this.withAdminRosterLock(async (session) => {
      const existing = await this.userAdminModel
        .findById(adminId)
        .select('-password')
        .session(session)
        .lean()
        .exec();
      if (!existing) {
        throw new NotFoundException('Admin user not found.');
      }
      assertActorCanManageAdmin(access, actorId, {
        id: String(existing._id),
        scope: existing.scope,
      });
      const existingRole = storedAdminRole(existing.role);
      if (isSuperadminRole(existingRole)) {
        await this.assertAnotherSuperadminExists(session);
      }
      const deleted = await this.userAdminModel
        .findOneAndDelete(adminRosterIdentityFilter(adminId, existingRole), {
          session,
        })
        .select('-password')
        .exec();
      if (!deleted) {
        throw new ConflictException(
          'The admin account changed while you were deleting it. Refresh and try again.',
        );
      }
      await this.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: actorId,
          actor_label: actorLabel,
          action: 'admin_user.deleted',
          entity_type: 'admin_user',
          entity_id: String(deleted._id),
          summary: `Deleted admin user ${deleted.email || deleted.username}`,
          metadata: {
            email: deleted.email,
            role: deleted.role,
          },
        },
        session,
      );
      return deleted;
    });
    // Do not return the deleted document: it still contains the password hash.
    return { acknowledged: true, deletedCount: 1 };
  }

  /** Serialize mutations that could otherwise concurrently remove every root. */
  private async withAdminRosterLock<T>(
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();
    let result: T | undefined;
    try {
      await session.withTransaction(async () => {
        // Reset on driver retries so an aborted attempt cannot leak a result.
        result = undefined;
        await this.connection
          .collection<{ _id: string; sequence: number }>(
            ADMIN_SECURITY_LOCK_COLLECTION,
          )
          .findOneAndUpdate(
            { _id: ADMIN_ROSTER_LOCK_ID },
            { $inc: { sequence: 1 } },
            { upsert: true, session },
          );
        result = await work(session);
      });
    } finally {
      await session.endSession();
    }
    if (result === undefined) {
      throw new ServiceUnavailableException(
        'Admin account mutation did not complete.',
      );
    }
    return result;
  }

  private async assertAnotherSuperadminExists(
    session: ClientSession,
  ): Promise<void> {
    const count = await this.userAdminModel
      .countDocuments({ role: { $in: SUPERADMIN_ROLES } })
      .session(session)
      .exec();
    if (count <= 1) {
      throw new ConflictException(
        'At least one superadmin account must remain active.',
      );
    }
  }

  /**
   * Built-in roles use the #3113 grant ceiling; custom role ids (#4262) are
   * Super Admin only and must already exist in `admin_roles` (system: false).
   */
  private async requireAssignableAdminRole(
    rawRole: unknown,
    actorRole: string | undefined | null,
  ): Promise<string> {
    const role = requireTrimmedString(rawRole, 64, 'admin role');
    if ((ADMIN_ASSIGNABLE_ROLES as readonly string[]).includes(role)) {
      assertCanGrantAdminRole(actorRole, role);
      return role;
    }
    if (!roleHasAccess(actorRole, 'superadmin')) {
      throw new ForbiddenException(ROLE_GRANT_FORBIDDEN_MESSAGE);
    }
    const exists = this.adminRoles
      ? await this.adminRoles.existsCustomRole(role)
      : false;
    if (!exists) {
      throw new BadRequestException('Unknown admin role.');
    }
    return role;
  }

  /**
   * Free-text clauses for the admin withdraw list.
   *
   * Six clauses are plain regexes on the withdrawal row itself — the payout
   * details the operator can see (bank name, account number, account name)
   * alongside the method/status/address that were always matched. The search
   * box has advertised "bank" since it shipped; only these three make that true.
   *
   * The last clause reaches the CUSTOMER — username, email, id. Those live on
   * `users`, so no amount of `.populate()` makes them reachable from a `.find()`
   * on `withdraws`; they have to be resolved to ids first.
   *
   * That resolution deliberately hops through `distinct('user_id', scope)`
   * rather than querying `users` directly. An unanchored case-insensitive regex
   * cannot use an index, so running it straight at `users` would scan every
   * account on the platform on every debounced keystroke. Scoped this way it
   * only ever examines customers who already have a withdrawal matching the
   * filters in force — a set bounded by the withdraw collection, not by signups.
   * Same reasoning as the linked-id materialisation in the MyCashback list.
   *
   * That bound is what makes this shape safe, and it is also its limit: once a
   * single market routinely holds tens of thousands of DISTINCT withdrawers,
   * the id list stops being cheap to materialise and this should become an
   * aggregation `$lookup` (see the conversion list for the in-repo pattern).
   */
  private async buildWithdrawSearchClauses(
    search: string,
    scope: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> {
    const like = { $regex: escapeRegexLiteral(search), $options: 'i' };
    const clauses: Record<string, unknown>[] = [
      { method: like },
      { status: like },
      { address: like },
      { bank_name: like },
      { account_number: like },
      { account_name: like },
    ];

    // The row prints the customer id next to a copy button, so a pasted id is
    // the most precise search on the screen — matched exactly, not as text.
    // Tested against the hex shape rather than `ObjectId.isValid`, which also
    // accepts any 12-character string and would turn an ordinary word into an
    // id lookup.
    const trimmed = search.trim();
    if (/^[a-f0-9]{24}$/i.test(trimmed)) {
      clauses.push({ user_id: new Types.ObjectId(trimmed) });
    }

    const withdrawerIds = await this.withdrawModel.distinct('user_id', scope);
    if (!withdrawerIds.length) return clauses;

    const matched = await this.userModel
      .find({
        _id: { $in: withdrawerIds },
        $or: [{ email: like }, { username: like }],
      })
      .select('_id')
      .lean()
      .exec();
    // No match is not the same as no filter — an empty `$in` would match
    // nothing, but omitting the clause keeps the other six honest.
    if (matched.length) {
      clauses.push({ user_id: { $in: matched.map((row) => row._id) } });
    }

    return clauses;
  }

  async getWithdrawAll(
    requestedPage: number | undefined,
    requestedLimit: number | undefined,
    search: string | undefined,
    status: string | undefined,
    method: string | undefined,
    /**
     * #1890 — optional launch-market scope. Matches the DENORMALISED
     * `withdraws.market` stamped at row creation, not a $lookup into users:
     * the value is immutable per row and this is the hot operator list.
     */
    market: string | undefined,
    /**
     * Statuses to leave OUT (comma-separated). Serves the withdraw screen's
     * "already handled" table, which is this list minus `pending` — a shape an
     * exact-match `status` cannot express.
     *
     * Ignored when `status` is set: an exact status is the more specific
     * request, and must not be widened by a stale exclusion riding along in the
     * same query string.
     */
    excludeStatus: string | undefined,
    access: AdminGeoAccess,
    sort?: string,
  ) {
    // #5041: every caller gets at most 100 rows from a real page.
    requireAdminGeoAccess(access);
    const { page, limit } = adminListPaging(requestedPage, requestedLimit);
    const clamped = clampRequestedMarket(market, access.countrySet);
    if (clamped.kind === 'empty') {
      return {
        data: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 0,
        },
      };
    }
    const requestedMarket = clamped.kind === 'value' ? clamped.value : market;
    const skip = (page - 1) * limit;
    // Status/method are exact-match filters (from the admin table dropdowns);
    // search is a free-text regex that narrows *within* the selected filters.
    // Both compose as an implicit AND on the same query object.
    const query: Record<string, unknown> = {};
    // #540 — coerce user-supplied filters to primitives so a crafted object (e.g.
    // `{ $ne: null }`) can never inject Mongo query operators (CodeQL js/sql-injection).
    if (status) query.status = String(status);
    else if (excludeStatus) {
      // Same String() coercion as `status` above, applied per element, so a
      // crafted object stringifies to a harmless literal instead of reaching
      // Mongo as an operator.
      const excluded = String(excludeStatus)
        .split(',')
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
      // $nin, deliberately, rather than $in over a settled-status list: $nin
      // also MATCHES rows with no status field, so legacy rows carrying a
      // missing or unrecognised status stay visible in the handled table. An
      // include-list would silently drop them — the admin badge renderer keeps
      // a neutral "unknown status" case precisely because such rows exist.
      if (excluded.length) query.status = { $nin: excluded };
    }
    if (method) {
      const normalizedMethod = String(method).trim().toLowerCase();
      // PromptPay is a bank transfer whose stored `bank_name` starts with
      // "PromptPay (Phone)" or "PromptPay (Citizen ID)". The field is top
      // level on the withdraw row; there is no `bank_info` sub-document.
      if (normalizedMethod === 'promptpay') {
        query.method = 'bank_transfer';
        query.bank_name = /^PromptPay/i;
      } else if (
        normalizedMethod === 'bank' ||
        normalizedMethod === 'bank_only'
      ) {
        query.method = 'bank_transfer';
        query.bank_name = { $not: /^PromptPay/i };
      } else if (normalizedMethod === 'crypto' || normalizedMethod === 'web3') {
        query.method = {
          $in: [
            'minipay_manual',
            'minipay_auto',
            'minipay',
            'solana_usdc',
            'on_chain',
            'on_chain_signature',
            'metamask',
            'crypto',
          ],
        };
      } else {
        query.method = String(method);
      }
    }
    // Parsed, never interpolated — `parseMarketListFilter` only ever returns a
    // member of SUPPORTED_MARKETS or undefined, so this clause cannot carry a
    // caller-controlled operator either.
    const marketFilter = parseMarketListFilter(requestedMarket);
    if (marketFilter) query.market = marketListFilterMatch(marketFilter);

    // A MyCashback companion is a SEPARATE withdraw row linked by
    // `parent_withdraw_id`. Listing it top-level showed one payout as two
    // requests, and pagination could put the pair on different pages — so the
    // list returns parents only and folds the companion in below. `null` matches
    // a MISSING field too, so every row written before companions existed (and
    // any legacy MyCashback row that never got a parent) still lists normally.
    query.parent_withdraw_id = null;
    const scopedQuery = mergeMarketScope(query, access.countrySet);

    // Search narrows WITHIN the filters above, so it is attached after the
    // scope is merged — `mergeMarketScope` composes with `$and`, never `$or`,
    // so this cannot clobber the market clause.
    if (search) {
      scopedQuery.$or = await this.buildWithdrawSearchClauses(
        String(search),
        scopedQuery,
      );
    }

    const sortNorm = String(sort ?? '')
      .trim()
      .toLowerCase();
    const sortDirection: 1 | -1 =
      sortNorm === 'oldest' || sortNorm === 'asc' ? 1 : -1;

    const [data, total] = await Promise.all([
      this.withdrawModel
        .find(scopedQuery)
        // Admin-only, `select: false` on the schema (#3113): opted in here,
        // where the operator reviews a returned transfer.
        .select('+return_reason +return_evidence_file')
        .populate('user_id', 'username email address _id')
        .skip(skip)
        .limit(limit)
        .sort({ createdAt: sortDirection })
        .exec(),
      this.withdrawModel.countDocuments(scopedQuery).exec(),
    ]);

    const parentIds = (data ?? []).map((row) => row?._id).filter(Boolean);
    // #4809: only a half that still settles is folded in. A voided MyCashback
    // half no longer settles (#810), so the amount cell must not count it;
    // under a request still to be sent, neither does a half whose own money
    // is no longer to be sent (`foldedCompanionByRequest`).
    const companions = parentIds.length
      ? await this.withdrawModel
          .find(liveCompanionMongoFilter({ $in: parentIds }))
          .lean()
          .exec()
      : [];
    const companionByParent = foldedCompanionByRequest(data ?? [], companions);

    const rows = (data ?? []).map((row) => {
      const plain: Record<string, unknown> =
        typeof row?.toObject === 'function'
          ? (row.toObject() as unknown as Record<string, unknown>)
          : { ...(row as unknown as Record<string, unknown>) };
      const companion = companionByParent.get(String(plain._id));
      return companion ? { ...plain, mycashback_companion: companion } : plain;
    });

    const totalPages = Math.ceil(total / limit);

    return {
      data: rows,
      pagination: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  /**
   * #3523 — withdrawal summary cards across the full market-scoped dataset
   * (Pending, Transferred, and By method: Bank · PromptPay · Crypto), with
   * non-THB amounts converted to THB and flagged with `approx: true`.
   */
  async getWithdrawSummary(market: string | undefined, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const emptyMethodBuckets = () => [
      { key: 'bank' as const, count: 0, totalThb: 0, approx: false },
      { key: 'promptpay' as const, count: 0, totalThb: 0, approx: false },
      { key: 'crypto' as const, count: 0, totalThb: 0, approx: false },
    ];
    const clamped = clampRequestedMarket(market, access.countrySet);
    if (clamped.kind === 'empty') {
      return {
        pending: { count: 0, totalThb: 0, approx: false, oldestAt: null },
        transferred: { count: 0, totalThb: 0, approx: false },
        byMethod: emptyMethodBuckets(),
      };
    }
    const requestedMarket = clamped.kind === 'value' ? clamped.value : market;
    const query: Record<string, unknown> = {
      parent_withdraw_id: null,
      status: { $in: ['pending', ...WITHDRAW_SETTLED_STATUSES] },
    };
    const marketFilter = parseMarketListFilter(requestedMarket);
    if (marketFilter) query.market = marketListFilterMatch(marketFilter);
    const scopedQuery = mergeMarketScope(query, access.countrySet);

    const parents = await this.withdrawModel
      .find(scopedQuery)
      .select(
        '_id status method amount_total percent_fee withdraw_fee_final currency bank_name createdAt',
      )
      .lean()
      .exec();

    const parentIds = (parents ?? []).map((row) => row?._id).filter(Boolean);
    // #4809: the totals add only halves that still settle, as the list does,
    // and under a pending request only a half still to be sent
    // (`foldedCompanionByRequest`), so the half's status is read too.
    const companions = parentIds.length
      ? await this.withdrawModel
          .find(liveCompanionMongoFilter({ $in: parentIds }))
          .select('parent_withdraw_id amount_total status')
          .lean()
          .exec()
      : [];
    const companionByParent = foldedCompanionByRequest(
      parents ?? [],
      companions,
    );

    // The fee only: the charged fee keeps main's arithmetic (#3106 scope).
    const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
    let usdToThbRate: number | null = null;
    const resolveUsdRate = async (): Promise<number> => {
      if (usdToThbRate !== null) return usdToThbRate;
      const converted = await convertToTHB('USD', 1);
      usdToThbRate =
        converted.exchangeRate && Number.isFinite(converted.exchangeRate)
          ? converted.exchangeRate
          : 34;
      return usdToThbRate;
    };

    const pending = {
      count: 0,
      totalThb: 0,
      approx: false,
      oldestAt: null as string | null,
    };
    const transferred = { count: 0, totalThb: 0, approx: false };
    const byMethodMap = {
      bank: { key: 'bank' as const, count: 0, totalThb: 0, approx: false },
      promptpay: {
        key: 'promptpay' as const,
        count: 0,
        totalThb: 0,
        approx: false,
      },
      crypto: { key: 'crypto' as const, count: 0, totalThb: 0, approx: false },
    };

    for (const row of parents ?? []) {
      // #3106 (founder approval 2026-10-21): the per-row amount is the
      // bank-transfer amount operators paste (admin `withdrawAmountBreakdown`),
      // so each leg is cut, never rounded, and the totals add those cut
      // amounts. The fee keeps its own arithmetic.
      const ggcMinor = cutMoneyToMinor(Number(row.amount_total) || 0);
      const comp = companionByParent.get(String(row._id));
      const mcbMinor = comp
        ? cutMoneyToMinor(Number(comp.amount_total) || 0)
        : 0;
      const fee = Number.isFinite(Number(row.withdraw_fee_final))
        ? round2(Number(row.withdraw_fee_final))
        : round2(
            (round2(Number(row.amount_total) || 0) *
              (Number(row.percent_fee) || 0)) /
              100,
          );
      const netAmount =
        Math.max(0, ggcMinor + mcbMinor - cutMoneyToMinor(fee)) / 100;
      const currency = String(row.currency || 'THB')
        .trim()
        .toUpperCase();
      const isThb = currency === 'THB' || currency === '';
      const thbAmount = isThb
        ? netAmount
        : cutMoney2(netAmount * (await resolveUsdRate()));

      const status = canonicalWithdrawStatus(row.status);
      if (status === 'pending') {
        pending.count += 1;
        pending.totalThb = sumMoneyLines([pending.totalThb, thbAmount]);
        if (!isThb) pending.approx = true;
        const rawCreatedAt = (row as { createdAt?: unknown }).createdAt;
        const createdIso = rawCreatedAt
          ? new Date(String(rawCreatedAt)).toISOString()
          : null;
        if (
          createdIso &&
          (!pending.oldestAt || createdIso < pending.oldestAt)
        ) {
          pending.oldestAt = createdIso;
        }
        continue;
      }
      if (!isSettledWithdrawStatus(status)) continue;
      transferred.count += 1;
      transferred.totalThb = sumMoneyLines([transferred.totalThb, thbAmount]);
      if (!isThb) transferred.approx = true;

      // The method frames split what was TRANSFERRED (#3523: "each with its
      // count, total and share of transferred"), so they add up to the
      // Transferred frame and match the Transferred sub-page tabs.
      const methodStr = String(row.method || '')
        .trim()
        .toLowerCase();
      const bankName = String(
        (row as { bank_name?: unknown }).bank_name ?? '',
      ).trim();
      const bucketKey: 'bank' | 'promptpay' | 'crypto' =
        methodStr === 'bank_transfer'
          ? /^PromptPay/i.test(bankName)
            ? 'promptpay'
            : 'bank'
          : 'crypto';
      byMethodMap[bucketKey].count += 1;
      byMethodMap[bucketKey].totalThb = sumMoneyLines([
        byMethodMap[bucketKey].totalThb,
        thbAmount,
      ]);
      if (!isThb) byMethodMap[bucketKey].approx = true;
    }

    return {
      pending,
      transferred,
      byMethod: [byMethodMap.bank, byMethodMap.promptpay, byMethodMap.crypto],
    };
  }

  async getConversionInvolveAll(
    page: number = 1,
    limit: number = 10,
    search?: string,
    status?: string,
  ) {
    const conversions = await this.involveService.getConversionAll(
      {
        page: page,
        limit: limit,
      },
      search || status
        ? { offer_name: search, conversion_status: status }
        : null,
    );
    const data = await Promise.all(
      conversions?.data?.data?.map(async (conversion) => {
        if (conversion.aff_sub1?.includes('user_id:')) {
          conversion.aff_sub1 = conversion.aff_sub1.replace('user_id:', '');
        }
        const user = await this.userModel.findById(
          new Types.ObjectId(conversion.aff_sub1),
        );
        if (user) {
          return {
            ...conversion,
            user: { username: user.username, email: user.email, _id: user._id },
          };
        } else {
          return {
            ...conversion,
            user: null,
          };
        }
      }),
    );
    conversions.data.data = data?.sort(
      (a, b) =>
        new Date(b.datetime_conversion).getTime() -
        new Date(a.datetime_conversion).getTime(),
    );
    return conversions;
  }

  async getConversionAll(
    requestedPage: number | undefined,
    requestedLimit: number | undefined,
    search: string | undefined,
    key: string | undefined,
    status: string | undefined,
    /** #1890 — optional launch-market scope; see `getWithdrawAll`. */
    market: string | undefined,
    access: AdminGeoAccess,
  ) {
    // #5041: every caller gets at most 100 rows from a real page.
    requireAdminGeoAccess(access);
    const { page, limit } = adminListPaging(requestedPage, requestedLimit);
    const clamped = clampRequestedMarket(market, access.countrySet);
    if (clamped.kind === 'empty') {
      return {
        data: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 0,
        },
      };
    }
    const requestedMarket = clamped.kind === 'value' ? clamped.value : market;
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      throw new HttpException({ message: 'Fee rate not found' }, 400);
    }
    const filter = mergeMarketScope(
      this.buildConversionListFilter(search, key, status, requestedMarket),
      access.countrySet,
    );

    const skip = (page - 1) * limit;
    // #3107 follow-up 6: paid-only withdrawals. Unset is today's list
    // exactly: no facts are projected and no row is marked.
    const paidOnlyFrom = resolvePaidOnlyWithdrawFrom();

    const allConversions = await this.conversionModel
      .aggregate([
        {
          $match: filter,
        },
        // Sort BEFORE paginating — otherwise each page is sorted internally
        // but pages come back in natural insertion order (global newest-first
        // ordering regressed). And paginate BEFORE the offers $lookup: every
        // stage below is 1:1 per conversion (the join is $limit:1 and the
        // $unwind preserves nulls), so only this page needs joining.
        {
          $sort: { datetime_conversion: -1 },
        },
        { $skip: skip },
        { $limit: limit },
        ...this.conversionListOfferPayoutStages(fee),
        {
          $project: {
            conversion_id: 1,
            adv_sub1: 1,
            adv_sub2: 1,
            adv_sub3: 1,
            adv_sub4: 1,
            adv_sub5: 1,
            aff_sub1: 1,
            aff_sub2: 1,
            aff_sub3: 1,
            aff_sub4: 1,
            aff_sub5: 1,
            affiliate_remarks: 1,
            base_payout: 1,
            bonus_payout: 1,
            conversion_status: 1,
            // #1874 — the release control needs both of these, and neither was
            // projected. Without `flag_reason` the admin table cannot tell an
            // attribution quarantine from one raised for a different threat, so
            // a Release button conditioned on it never renders at all.
            flag_reason: 1,
            // What a release would restore the row TO. `quarantineConversion`
            // preserves it, and it is not the operator's choice — surfacing it
            // means they see whether releasing makes the row payable
            // (`approved`) or merely returns it to validation (`pending`)
            // BEFORE they click, rather than discovering it afterwards.
            original_conversion_status: '$raw.original_conversion_status',
            // #1874 leftover honesty — hide Release after a reviewed refusal
            // so the leftover 10 (4 network-rejected, 6 lifecycle-fenced)
            // stop looking clickable.
            release_refused_reason: '$raw.release_refused_reason',
            currency: 1,
            datetime_conversion: 1,
            merchant_id: 1,
            offer_id: 1,
            offer_name: 1,
            payout: 1,
            sale_amount: 1,
            // #1890 — the ledger Market column reads this. Dropping it left
            // every row as "—" even when ingest stamped a launch market.
            market: 1,
            // #1953 — VN withdraw-leg receipt. Present only when ingest
            // converted a non-ledger currency (VND, PHP, ...) to USD. The
            // admin modal shows these so the pin can be proven without Mongo.
            original_currency: 1,
            original_sale_amount: 1,
            original_payout: 1,
            original_base_payout: 1,
            original_bonus_payout: 1,
            ingest_fx_rate: 1,
            ingest_fx_at: 1,
            // #3097 — which rate priced the row: the provider, the Bank of
            // Thailand day and whether a stored last-good rate answered.
            ingest_fx_source: 1,
            ingest_fx_bot_day: 1,
            ingest_fx_last_good: 1,
            add_point: 1,
            payoutNew: 1,
            catalog_policy_resolved: 1,
            _id: 1,
            // #3107 follow-up 6: the facts the admin label reads, only while
            // the cut-over is set. Deleted from every row below.
            ...(paidOnlyFrom ? adminPaidOnlyFactsProjection() : {}),
            // #3107 D3-B follow-up 2: the take-back marker, for the "Taken
            // back" label, whatever the cut-over says. Deleted below.
            ...adminPartnerReversalProjection(),
          },
        },
      ])
      .exec();
    // #3107 follow-up 6: an approved order that waits for the partner's
    // payment is marked `awaiting_partner_payment: true`; its stored status
    // stays as it is. The facts never leave this call.
    if (paidOnlyFrom) labelAwaitingPartnerPayment(allConversions, paidOnlyFrom);
    // #3107 D3-B follow-up 2: an order whose take-back line is open is marked
    // `partner_reversal_open: true`; its stored status stays approved.
    labelOpenPartnerReversal(allConversions);
    const [data, counted] = await Promise.all([
      // this.conversionModel
      //   .find(filter)
      //   .skip(skip)
      //   .limit(limit)
      //   .sort({ datetime_conversion: -1 })
      //   .exec(),
      allConversions,
      // #3053: count with the rows' own uncast `$match`. `countDocuments`
      // casts the filter to the schema, so a Conversion ID search counted a
      // row the list never returned, and a non-numeric one threw a CastError.
      this.conversionModel
        .aggregate<{ total: number }>([{ $match: filter }, { $count: 'total' }])
        .exec(),
    ]);
    const total = counted[0]?.total ?? 0;

    const totalPages = Math.ceil(total / limit);

    return {
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }

  /**
   * #4361 (BE-02, page 20): `GET /admin/conversion-all/summary`, the Pending,
   * Approved and Rejected frames above the conversion list. Each count is the
   * list's own total for that `status` (`getConversionAll`): the list's
   * search, search field, market and country scope through the list's own
   * filter, so Approved also counts legacy `paid` rows and orders with an
   * open take-back, as the list's Approved view lists them, and a status no
   * frame names (held, yet to consume, invalid, reversed, none) counts in no
   * frame. An admin the list shows nothing reads nothing and counts zero.
   * The fee rate is not read: it prices the rows' cashback, and a count
   * needs none. `access` has no head-office default. Each read is bounded;
   * a timeout fails the call, never a zero.
   */
  async conversionListSummary(
    query: { search?: string; key?: string; market?: string },
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<AdminV2SummaryResponse<AdminV2ConversionListSummary>> {
    requireAdminGeoAccess(access);
    const counts: AdminV2ConversionListCounts = {
      pending: 0,
      approved: 0,
      rejected: 0,
    };
    const clamped = clampRequestedMarket(query.market, access.countrySet);
    if (clamped.kind !== 'empty') {
      // The market exactly as the list passes it on.
      const market = clamped.kind === 'value' ? clamped.value : query.market;
      const frameMatch = (status: keyof AdminV2ConversionListCounts) =>
        mergeMarketScope(
          this.buildConversionListFilter(
            query.search,
            query.key,
            status,
            market,
          ),
          access.countrySet,
        );
      // Built before any read, so a search the list refuses reads nothing.
      const matches = [
        frameMatch('pending'),
        frameMatch('approved'),
        frameMatch('rejected'),
      ];
      const [pending, approved, rejected] = await Promise.all(
        matches.map(async (filter) => {
          // #3053: the list's own uncast `$match` and `$count`. A
          // `countDocuments` casts the filter and miscounts a Conversion ID
          // search.
          const [counted] = await this.conversionModel
            .aggregate<{ total: number }>(
              [{ $match: filter }, { $count: 'total' }],
              { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
            )
            .exec();
          return counted?.total ?? 0;
        }),
      );
      Object.assign(counts, { pending, approved, rejected });
    }
    return adminV2SummaryBlock(
      { counts, totals: noSummaryPart(), items: noSummaryPart() },
      now,
    );
  }

  /**
   * #4364 (BE-23): the conversion list as a CSV file, page 20's "Export
   * (CSV)". Every matching row, newest first, with the list's own filter and
   * country scope (`buildConversionListFilter` + `mergeMarketScope`) and the
   * list's member cashback (`conversionListOfferPayoutStages`), so the file
   * and the list cannot disagree. `access` has no head-office default: the
   * controller refuses when it cannot resolve the admin's countries.
   *
   * Two refusals the list does not make, so the file is always the whole
   * answer to what was asked:
   * - a `market` that is not one ISO-2 code is a 400 (the list drops it,
   *   which would widen the file to every market);
   * - more than ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS matches is a 400 with the
   *   agreed message, never a cut file. The count runs first, so a refusal
   *   joins no offers; the read takes one row past the cap, so rows that
   *   arrive after the count are refused too.
   */
  async exportConversionList(
    query: { search?: string; key?: string; status?: string; market?: string },
    access: AdminGeoAccess,
  ): Promise<{ csv: string; rowCount: number }> {
    requireAdminGeoAccess(access);
    const market = query.market?.trim() ?? '';
    if (market !== '' && parseIso2(market) === undefined) {
      throw new BadRequestException(CONVERSION_EXPORT_MARKET_MESSAGE);
    }
    const clamped = clampRequestedMarket(market, access.countrySet);
    if (clamped.kind === 'empty') {
      return { csv: renderConversionCsv([]), rowCount: 0 };
    }
    const filter = mergeMarketScope(
      this.buildConversionListFilter(
        query.search,
        query.key,
        query.status,
        clamped.kind === 'value' ? clamped.value : undefined,
      ),
      access.countrySet,
    );
    const counted = await this.conversionModel
      .aggregate<{ total: number }>([{ $match: filter }, { $count: 'total' }])
      .exec();
    if ((counted[0]?.total ?? 0) > ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS) {
      throw new BadRequestException(
        ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
      );
    }
    const fee = await this.feeRateModel.findOne().exec();
    if (!fee) {
      throw new HttpException({ message: 'Fee rate not found' }, 400);
    }
    const rows = await this.conversionModel
      .aggregate<ConversionExportRow>([
        { $match: filter },
        { $sort: { datetime_conversion: -1 } },
        { $limit: ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS + 1 },
        ...this.conversionListOfferPayoutStages(fee),
        { $project: CONVERSION_EXPORT_PROJECTION },
      ])
      .exec();
    if (rows.length > ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS) {
      throw new BadRequestException(
        ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
      );
    }
    return { csv: renderConversionCsv(rows), rowCount: rows.length };
  }

  /**
   * The conversion list's offer join and member cashback (`payoutNew`), shared
   * by the list and its CSV export (#4364) so both read the same amount. Run
   * after the rows are cut to a page (or the export cap): every stage is 1:1
   * per conversion.
   */
  private conversionListOfferPayoutStages(fee: {
    system: number;
    max_cap: number;
  }): PipelineStage[] {
    return [
      {
        // offer_id is unique only WITHIN a source (Involve vs Optimise/
        // Accesstrade can share a numeric offer_id). Match the offer on BOTH
        // source and offer_id so $unwind can't duplicate the conversion by
        // joining a same-id offer from another network. For Involve-only data
        // $$src === 'involve', i.e. byte-identical to the previous behaviour.
        $lookup: {
          from: 'offers',
          let: buildConversionOfferLookupVariables(),
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                    { $eq: ['$offer_id', '$$oid'] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'offer',
        },
      },
      { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
      // #2848: the wallet's own payoutNew rule (fee and Max cap exemptions,
      // Max cap only from the enforcement cutoff), so support reads the
      // amount the wallet actually pays.
      ...buildConversionPayoutStages({
        feeSystemPercent: fee.system,
        feeMaxCap: fee.max_cap,
        maxCapEnforceFrom: resolveMaxCapEnforceFrom(
          process.env.MAX_CAP_ENFORCE_FROM,
        ),
      }),
    ];
  }

  async getConversionInWithdraw(body: number[], access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    const conversionIds = body.map((id) =>
      requireFiniteNumber(id, 'conversion id'),
    );
    return this.conversionModel
      .find(
        mongoFilter(
          mergeMarketScope(
            {
              conversion_id: mongoIn(conversionIds),
            },
            access.countrySet,
          ),
        ),
      )
      .sort({ datetime_conversion: -1 })
      .lean();
  }

  async getFeeRate() {
    return this.feeRateModel.find().exec();
  }

  /**
   * Public read of the referral bonus percentage for the customer app copy.
   * FeeRate is a singleton (admin uses find()[0]); this returns just the
   * percentage so the app never sees admin-only fee internals. Falls back to
   * the schema default when no singleton exists yet.
   */
  async getReferralBonusPercent(): Promise<{ referral_bonus_percent: number }> {
    const feeRate = await this.feeRateModel
      .findOne()
      .select('referral_bonus_percent')
      .lean();
    const value = feeRate?.referral_bonus_percent;
    return {
      referral_bonus_percent:
        typeof value === 'number' && Number.isFinite(value)
          ? value
          : REFERRAL_BONUS_DEFAULT_PERCENT,
    };
  }

  /**
   * Saves the fee singleton and its change history together (#3962).
   *
   * The stored values are read, the fee is written and the activity entry is
   * appended in ONE Mongo transaction. `appendRequired` throws on failure, the
   * throw escapes `withTransaction`, and Mongo aborts the fee write with it:
   * an admin is never told a fee saved when its record was lost, and a record
   * never names a change that did not commit. A save that moves nothing
   * records nothing, so re-sending the same form cannot flood the history.
   * #3106: a change to the fee % or global Max cap also appends a
   * brand_terms_versions record in the same transaction.
   */
  async updateFeeRate(
    updateFeeRateDto: UpdateFeeRateDto,
    id: string,
    access: AdminGeoAccess,
    actor?: AdminActor,
  ) {
    requireAdminGeoAccess(access);
    assertCanMutateGlobal(access);
    const objectId = requireObjectId(id);
    const update = buildFeeRateUpdate(updateFeeRateDto);
    if (!actor) {
      throw new UnauthorizedException(
        'Your admin session is missing an identity. Please sign in again.',
      );
    }
    const session = await this.connection.startSession();
    let saved: unknown;
    try {
      await session.withTransaction(async () => {
        // Mongo may retry this callback; an aborted attempt leaks nothing.
        saved = undefined;
        const before = (await this.feeRateModel
          .findOne({ _id: objectId })
          .session(session)
          .lean()
          .exec()) as unknown as Record<string, unknown> | null;
        // #5366: only head office changes the referral bonus, or creates
        // the fee record (a new record carries one). Checked here, against
        // the record this transaction read, so a save that sends the
        // stored number back is not a change and a newer head-office
        // number is never missed.
        assertReferralBonusWrite(update, before, access);
        // Refuse inside the transaction, before the write, so a rejected
        // change is never recorded and an untouched legacy field can be
        // compared with this request.
        assertFeeRateUpdate(update, before);
        let feeRateId: string;
        if (before) {
          saved = await this.feeRateModel
            .findOneAndUpdate({ _id: objectId }, mongoSetUpdate(update), {
              upsert: true,
              returnDocument: 'after',
              session,
            })
            .exec();
          feeRateId = objectId.toHexString();
        } else {
          const created = new this.feeRateModel(update);
          feeRateId = String(created._id);
          saved = await created.save({ session });
        }
        const changes = diffFeeRate(before, update);
        if (!changes.length) return;
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: FEE_RATE_UPDATED_ACTION,
            entity_type: FEE_RATE_ENTITY_TYPE,
            entity_id: feeRateId,
            summary: summarizeFeeRateChanges(changes),
            metadata: {
              ...(actor.role ? { actor_role: actor.role } : {}),
              changes,
            },
          },
          session,
        );
        // #3106: a change to the fee % or the global Max cap is a new terms
        // version, committed with the fee. A failed write aborts the save.
        const termsChange = feeStructureTermsChange(before, update);
        if (termsChange && this.brandTermsVersionModel) {
          await this.brandTermsVersionModel.create(
            [
              brandTermsVersionRecord({
                scope: 'fee_structure',
                change: termsChange,
                effectiveFrom: new Date(),
                actor,
                feeRateId,
              }),
            ],
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }
    return saved;
  }

  /**
   * The fee change history, newest first (#3962). Read from the admin activity
   * log the fee save writes to. Not market-scoped: the fee singleton is
   * worldwide and anyone who can read it (`get-fee-rate`) can read its trail.
   */
  async getFeeRateHistory(query: FeeRateHistoryQueryDto) {
    const result = await this.adminActivity.list(
      {
        action: FEE_RATE_UPDATED_ACTION,
        page: query.page ?? 1,
        limit: query.limit ?? FEE_RATE_HISTORY_DEFAULT_LIMIT,
      },
      HQ_ACCESS,
    );
    return {
      data: result.data.map((row) =>
        toFeeRateHistoryEntry(row as unknown as Record<string, unknown>),
      ),
      total: result.total,
      page: result.page,
      limit: result.limit,
    };
  }

  async updateOffer(
    id: string,
    updateData: AdminOfferUpdateData,
    access: AdminGeoAccess,
    /** #3112: who saves; required only when the save changes the cashback answer. */
    actor?: AdminActor,
  ) {
    // Reject an unsafe tracking_link before any side effect (top-brand sync,
    // media upload, persistence) — admins can paste this field directly and
    // it is the fallback openURL target on every mint timeout, so a
    // javascript:/intent:/embedded-credential value must never persist.
    requireAdminGeoAccess(access);
    if (
      typeof updateData.tracking_link === 'string' &&
      updateData.tracking_link.trim()
    ) {
      assertSafeTrackingLink(updateData.tracking_link);
    }
    // #2837: a negative Max cap is refused before any read or write.
    assertMaxCapNotNegative(updateData.max_cap, 'Max cap');
    assertMaxCapNotNegative(updateData.upsize_max_cap, 'Upsize Max cap');
    if (!isHqCountrySet(access.countrySet)) {
      const existingOffer = storedOffer(
        await this.offerSave.programmeForMarkets(id),
      );
      if (!existingOffer) {
        throw new HttpException('Offer not found', 404);
      }
      assertOfferWritable(tokensFromOffer(existingOffer), access);
    }
    // #4365: a sent upsize Max cap currency is checked (a wrong one refused)
    // before any upload, sync or write, and never stored.
    updateData = await this.withCheckedUpsizeMaxCapCurrency(id, updateData);
    // #5438 slice 2: a program whose caps keep a currency it no longer has.
    // Refused here only while the guard is 1 (review round 2, N1); off and
    // dry-run make no extra read (N3), and the write clears the record.
    updateData = await this.withCheckedCapCurrency(id, updateData);
    // #3808: only an AccessTrade row can take an AccessTrade link. Refused here,
    // before checkCashbackAnswerForSave and the Top Brands sync in
    // writeOfferUpdate (extra_store), so a refused save leaves the curated list
    // as it was. A missing row is left to the not-found answer.
    if (
      typeof updateData.tracking_link === 'string' &&
      isAccesstradeTrackingLink(updateData.tracking_link.trim())
    ) {
      const row = storedOffer(
        await this.offerSave.programmeSource(requireObjectIdHex(id)),
      );
      if (row && row.source !== 'accesstrade') {
        throw accesstradeLinkRefused();
      }
    }
    // #3112: switch-on needs "Partner allows cashback" answered, and a
    // changed answer is audited, so a save that changes it needs an actor.
    const cashbackBefore = await this.checkCashbackAnswerForSave(
      id,
      updateData,
    );
    const cashbackChange =
      cashbackBefore !== undefined &&
      cashbackBefore.stored !== updateData.cashback_allowed
        ? cashbackBefore
        : undefined;
    if (cashbackChange && !actor) {
      throw new UnauthorizedException(
        'Your admin session is missing an identity. Please sign in again.',
      );
    }
    // #3112 S4: a member rate above partner x (1 - fee) is flagged in the
    // activity log with who saved it. The admin editor's save always passes
    // its admin when it sends rates (AdminController.updateOffer); the fee is
    // read before anything is written.
    // #4939: behind MEMBER_RATE_CEILING_REFUSE_ENABLED, a save that raises one
    // is refused here, before any upload, Top Brands sync or write, whether or
    // not the session names an admin (an upsize-only save may not). Off, the
    // fee is read only with an admin, as before.
    const memberRateRefuse = memberRateRefuseMode();
    const memberRateFee =
      (actor || memberRateRefuse !== 'off') &&
      adminSaveSendsMemberRates(updateData)
        ? await this.memberRateFeePercent()
        : undefined;
    const memberRateWouldRefuse =
      memberRateFee !== undefined && memberRateRefuse !== 'off'
        ? await this.checkMemberRateCeilingForSave(
            id,
            updateData,
            memberRateFee,
            memberRateRefuse,
          )
        : false;
    if (updateData.merchant_domains !== undefined) {
      updateData = {
        ...updateData,
        merchant_domains: normalizeReviewedMerchantDomains(
          updateData.merchant_domains,
        ),
      };
    }
    if (updateData.shop_now_url !== undefined) {
      updateData = await this.withCheckedShopNowUrl(id, updateData);
    }
    // #3982: programme field history (rates, caps, the fee mode, …). On the
    // integrity path the write records it in its own transaction (#5466).
    // The legacy path has no transaction: the write hands back the before it
    // read just ahead of it, and the row is appended below, after the write
    // and its Top Brands syncs, as before #5466. See `offerProgrammeBefore`.
    const { updated, legacyProgrammeBefore } = await this.writeOfferUpdate(
      id,
      updateData,
      actor,
      actor ? { actor, access } : undefined,
    );
    if (memberRateFee !== undefined && actor && updated) {
      await this.flagMemberRateAbovePartner(
        id,
        updated,
        memberRateFee,
        actor,
        access,
        memberRateWouldRefuse,
      );
    }
    if (cashbackChange && actor) {
      // #3112: the brand page's "Partner allows cashback" answer is the
      // #2874 guard, so every change is in the activity log. Appended after
      // the write, as offer.approved is; a failed append is not swallowed.
      const next = updateData.cashback_allowed === true;
      const brandId = brandIdOf((updated ?? {}) as { brand_id?: unknown });
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'offer.cashback_allowed.updated',
        entity_type: 'offer',
        entity_id: id,
        summary: `Set "Partner allows cashback" to ${next ? 'Yes' : 'No'}`,
        metadata: {
          ...activityGeoMetadata(cashbackChange.markets, access),
          cashback_allowed_before: cashbackChange.stored,
          cashback_allowed: next,
          ...(brandId ? { brand_id: brandId, subject_ids: [brandId] } : {}),
        },
      });
    }
    // #5466: the legacy path's row, outside the write's error wrapping, so a
    // failed append is reported as itself and the write's Top Brands syncs
    // have already run.
    if (actor && legacyProgrammeBefore && updated) {
      await this.recordOfferProgrammeActivity({
        offerId: id,
        before: legacyProgrammeBefore,
        after: updated as unknown as Record<string, unknown>,
        patch: updateData as unknown as Record<string, unknown>,
        actor,
        access,
      });
    }
    return updated;
  }

  /**
   * #5438 slice 2: the early half of the caps' currency rule
   * (`program-cap-currency-save.ts`). Only while the guard is `1` does a
   * save that sets a new cap on a program whose caps keep another currency
   * get refused, and only then is the program read here (review round 2, N1
   * and N3). The write applies the rest of the rule to the row it loads, so
   * off and dry-run clear the record in the same write and make no extra
   * read.
   */
  private async withCheckedCapCurrency(
    id: string,
    updateData: AdminOfferUpdateData,
  ): Promise<AdminOfferUpdateData> {
    const { cap_currency: _client, ...rest } =
      updateData as AdminOfferUpdateData & { cap_currency?: unknown };
    if (rest.max_cap === undefined && rest.upsize_max_cap === undefined) {
      return rest;
    }
    if (capCurrencyGuardMode() !== 'on') return rest;
    const stored = (await this.offerSave.programmeCaps(
      requireObjectIdHex(id),
    )) as StoredCaps | null;
    // Throws the 400 before any upload, Top Brands sync or write. The write
    // decides again on the row it loads (`capCurrencySavePatch`).
    capCurrencySavePatch(stored, rest, 'on');
    return rest;
  }

  /**
   * #4365 (BE-26): the upsize Max cap's currency is checked by the contract
   * rule the admin mock applies too, then dropped from the write. The payout
   * counts a THB purchase in THB and converts any other to USD at ingest, so
   * the cap is in THB on a THB program and in USD on any other; another
   * currency is refused. A positive cap sent with no currency is refused too
   * (400 UPSIZE_MAX_CAP_CURRENCY_REQUIRED, review round 5): both admin upsize
   * saves send one, so only a page from before they did sends a cap without
   * it, and its number may be in the program's own currency. Nothing is
   * stored: the currency is derived from the program currency on read
   * (`adminV2UpsizeMaxCapCurrencyOf`), so a partner resync cannot leave a
   * stale one. Reads the program only when the save sends a currency (the
   * check needs only the sent cap without one); a missing row is left to the
   * not-found answer.
   */
  private async withCheckedUpsizeMaxCapCurrency(
    id: string,
    updateData: AdminOfferUpdateData,
  ): Promise<AdminOfferUpdateData> {
    const { upsize_max_cap_currency: sentCurrency, ...rest } = updateData;
    let stored: { upsize_max_cap?: unknown; currency?: unknown } | null = null;
    if (sentCurrency !== undefined) {
      stored = (await this.offerSave.programmeUpsizeCap(
        requireObjectIdHex(id),
      )) as typeof stored;
      if (!stored) return rest;
    }
    const check = checkAdminV2UpsizeMaxCapCurrency({
      sentCap: updateData.upsize_max_cap,
      sentCurrency,
      storedCap: stored?.upsize_max_cap,
      programCurrency: stored?.currency,
    });
    if (check.ok === false) {
      throw new BadRequestException(
        check.code === UPSIZE_MAX_CAP_CURRENCY_REQUIRED
          ? { code: UPSIZE_MAX_CAP_CURRENCY_REQUIRED, message: check.message }
          : check.message,
      );
    }
    return rest;
  }

  /**
   * #5438 slice 3 (founder decision C): the program page's one-step accept
   * of a partner currency a partner sync kept a capped program out of
   * (`PATCH /admin/offer/:id/partner-currency`). The admin types the caps
   * again in the new currency, and one write saves that currency and the
   * caps together and clears the held record
   * (`writePartnerCurrencyAccept`), so the program is never left without
   * its caps. The rule is the contract's
   * (`checkAdminV2PartnerCurrencyAccept`, which the admin mock applies too):
   * a 409 PARTNER_CURRENCY_NOT_HELD when the program does not hold that
   * currency now, and a 400 for a cap the program has that was not typed
   * again. Out-of-scope programs are refused before anything is checked.
   * On the integrity path the write, its terms version (#3106) and the
   * accept's own entry (`offer.partner_currency.accepted`) share one
   * transaction;
   * on the legacy path the write lands first and the records follow, as an
   * ordinary save does. Purchases held for their currency stay held: their
   * Release is a later change.
   */
  async acceptOfferPartnerCurrency(
    id: string,
    body: AdminV2PartnerCurrencyAcceptBody,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<Record<string, unknown>> {
    requireAdminGeoAccess(access);
    const objectId = requireObjectId(id);
    const before = (await this.offerSave.programmeToAccept(
      objectId.toHexString(),
    )) as unknown as Record<string, unknown> | null;
    if (!before) throw new NotFoundException('Offer not found');
    assertOfferWritable(tokensFromOffer(before), access);
    const check = checkAdminV2PartnerCurrencyAccept({
      program: before,
      body,
      // Review round 1, M1: only while a sync keeps currencies.
      guardOn: capCurrencyGuardMode() === 'on',
    });
    if (check.ok === false) {
      throw check.status === 409
        ? partnerCurrencyNotHeld(check.message)
        : new BadRequestException(check.message);
    }
    const save = async (tx: TransactionToken | null) => {
      const after: Record<string, unknown> =
        await this.offerSave.acceptPartnerCurrency(
          {
            programId: objectId.toHexString(),
            storedCurrency: before.currency,
            storedCaps: {
              max_cap: before.max_cap,
              upsize_max_cap: before.upsize_max_cap,
            },
            held: check.held,
            write: check.write,
          },
          tx,
        );
      await this.recordOfferTermsVersion(before, after, actor, tx);
      // The accept's own entry names both cap currencies. The program
      // history row of an ordinary save would print the old cap in the new
      // currency, so it is not written here.
      const entry = partnerCurrencyAcceptedEntry({
        offerId: id,
        before,
        after,
        held: check.held,
        actor,
        geo: activityGeoMetadata(
          tokensFromOffer(after) ?? tokensFromOffer(before),
          access,
        ),
        now: new Date(),
      });
      if (tx) await this.appendActivityInRun(entry, tx);
      else await this.adminActivity.append(entry);
      return after;
    };
    return this.categoryIntegrity.withNormalWrite({
      legacy: () => save(null),
      enforced: () =>
        this.categoryIntegrity.withIntegrityMutationWithTx((tx) => save(tx)),
    });
  }

  /**
   * #3982 — one activity row for programme field changes on an admin save.
   * Only fields the PATCH sends are compared, so media-only saves and
   * incomplete after-snapshots cannot invent false before→null diffs. The
   * controller passes every field a save did not send as undefined (#4969
   * review round 1), and the write leaves those alone, so an undefined field
   * is not sent: a section save of a Manual program wrote "GoGoCash fee:
   * manual → auto" and "cashback rate: 2.94 → none" while neither changed.
   * A null is sent: it clears the field.
   */
  private async recordOfferProgrammeActivity(input: {
    offerId: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    patch: Record<string, unknown>;
    actor: AdminActor;
    access: AdminGeoAccess;
    /**
     * #5466: the write's integrity transaction. The row is appended in it,
     * so it commits or aborts with the save, and a row that cannot be saved
     * fails the save. Without one (the legacy path) it is appended after.
     */
    tx?: TransactionToken;
  }): Promise<void> {
    const fields = OFFER_PROGRAMME_AUDIT_FIELDS.filter(
      (field) => input.patch[field] !== undefined,
    );
    if (fields.length === 0) return;
    // Diff the intended patch values against the before snapshot — not the
    // lean after document, which may omit unchanged keys in tests and in
    // projected returns.
    const afterForDiff: Record<string, unknown> = { ...input.before };
    for (const field of fields) {
      afterForDiff[field] = input.patch[field];
    }
    const changes = diffOfferProgrammeFields(
      input.before,
      afterForDiff,
      fields,
    );
    if (changes.length === 0) return;
    const brandId = brandIdOf(input.before) ?? brandIdOf(input.after);
    const program = programmeDisplayName(input.after);
    const entry: AppendActivityInput = {
      actor_type: 'admin',
      actor_id: input.actor.id,
      actor_label: input.actor.label,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: input.offerId,
      summary: summarizeOfferProgrammeChanges({
        program,
        changes,
        currency: input.after.currency ?? input.before.currency,
      }),
      metadata: {
        ...activityGeoMetadata(
          tokensFromOffer(input.after) ?? tokensFromOffer(input.before),
          input.access,
        ),
        ...offerProgrammeActivityMetadata({ brandId, changes }),
      },
    };
    if (input.tx) {
      await this.appendActivityInRun(entry, input.tx);
      return;
    }
    await this.adminActivity.append(entry);
  }

  /**
   * #6402 Part 43: an activity row of the offer save written in its run.
   * `AdminActivityService.appendRequired` still takes a MongoDB session, so
   * the run's token hands its session over until that service moves behind
   * the data-access layer. This is the one reference to `mongoSessionOf` in
   * this file. A failed write is not caught: it ends the run.
   */
  private appendActivityInRun(
    entry: AppendActivityInput,
    tx: TransactionToken,
  ): Promise<void> {
    return this.adminActivity.appendRequired(entry, mongoSessionOf(tx));
  }

  /**
   * #3982: the programme history's before snapshot, the audited fields and
   * who the program is. #5466: read by the write path. On the integrity path
   * it is read in the write's transaction, just before the write: a save
   * that commits after the transaction's snapshot makes this write a write
   * conflict, and the transaction runs again with a fresh read, so the
   * before is exactly the row the write replaces and a concurrent save cannot
   * log a change that did not happen. The legacy path has no transaction and
   * reads it before its uploads, as the save did before.
   */
  private async offerProgrammeBefore(
    id: string,
    tx?: TransactionToken,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.offerSave.programmeHistoryFields(
      requireObjectIdHex(id),
      tx,
    );
    return row as unknown as Record<string, unknown> | null;
  }

  /**
   * #3054: checks a Shop now page sent in this save against the offer as the
   * save leaves it (the domains it sends, else the stored ones), so a page that
   * saves is one the mint can use. A save that does not send the field never
   * reaches here, so it neither checks nor changes the saved page. The saved
   * page is checked again when a link is minted from it (a later slice).
   */
  private async withCheckedShopNowUrl(
    id: string,
    updateData: AdminOfferUpdateData,
  ): Promise<AdminOfferUpdateData> {
    const offer = storedOffer(
      await this.offerSave.programmeShopNowFields(requireObjectIdHex(id)),
    );
    if (!offer) throw new NotFoundException('Offer not found');
    const page = updateData.shop_now_url;
    if (typeof page !== 'string' || !page.trim()) {
      return { ...updateData, shop_now_url: null };
    }
    const checked = checkShopNowUrl(page, {
      source: offer.source,
      offer_id: offer.offer_id,
      merchant_id: offer.merchant_id,
      tracking_link: updateData.tracking_link?.trim() || offer.tracking_link,
      merchant_domains: updateData.merchant_domains ?? offer.merchant_domains,
    });
    if (!checked.ok) {
      throw new BadRequestException({
        code: SHOP_NOW_PAGE_REFUSED_CODE,
        message: checked.reason,
      });
    }
    return { ...updateData, shop_now_url: checked.url };
  }

  /**
   * The write half of `updateOffer`, after its checks. #5466: with an admin,
   * the integrity path records the programme history row in its transaction;
   * the legacy path returns the row's before (`legacyProgrammeBefore`) for
   * `updateOffer` to append the row after this returns.
   */
  private async writeOfferUpdate(
    id: string,
    updateData: AdminOfferUpdateData,
    actor?: AdminActor,
    programmeAudit?: OfferProgrammeAudit,
  ) {
    try {
      // #475 — enable Top Brand only after curated list accepts the offer
      // (throws at max capacity before we persist a divergent extra_store flag).
      if (updateData.extra_store === true) {
        await syncOfferTopBrandMembership(this.topBrandConfigModel, id, true);
      }
      let legacyProgrammeBefore = null as Record<string, unknown> | null;
      const updated = await this.categoryIntegrity.withNormalWrite({
        legacy: async () => {
          // #3982: ahead of the write and its media uploads, so a failed
          // read changes nothing.
          legacyProgrammeBefore = programmeAudit
            ? await this.offerProgrammeBefore(id)
            : null;
          return this.updateOfferLegacy(id, updateData, actor);
        },
        enforced: () =>
          this.updateOfferWithIntegrity(id, updateData, actor, programmeAudit),
      });
      if (updateData.extra_store === false) {
        await syncOfferTopBrandMembership(this.topBrandConfigModel, id, false);
      }
      // #479 — disabling an offer pulls it out of curated Top brands.
      if (updateData.disabled === true) {
        await syncOfferTopBrandMembership(this.topBrandConfigModel, id, false);
      }
      return { updated, legacyProgrammeBefore };
    } catch (error) {
      // #697 — the brand media-write path (durable R2 upload + integrity
      // transaction) could throw a bare Error, which Nest renders as a
      // contentless "Internal server error" — the same generic-error
      // anti-pattern as #278/#279/#289/#560. Typed HttpExceptions already carry
      // an actionable message, so pass those through untouched; wrap anything
      // else so the admin's inline notice (via getApiErrorMessage) names the
      // real reason instead of a mystery 500.
      if (error instanceof HttpException) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      // #706 — a Mongoose validation dump from the durable media-write command
      // (e.g. an unlisted `folder` enum value) is a server misconfiguration, not
      // admin-actionable input. Surface a short, actionable notice and keep the
      // full path detail in the API logs (anti-pattern #278/#279/#289/#560).
      if (
        /PolicyMediaWriteCommand validation failed|is not a valid enum value for path '(folder|role|upload_state)'/i.test(
          reason,
        )
      ) {
        new Logger('AdminService').error(
          `Brand media-write validation failure (update-offer ${id}): ${reason}`,
        );
        throw new InternalServerErrorException(
          'Brand media storage is misconfigured — contact engineering.',
        );
      }
      throw new InternalServerErrorException(`Brand update failed: ${reason}`);
    }
  }

  /**
   * #3106: a save that moves a brand's Max cap or member rate appends a terms
   * version, effective now. Inside the integrity transaction it is written in
   * the same session, so it commits or aborts with the save. Without a session
   * a failed write is logged and the save stands: purchases bought before this
   * edit and first stored after it are then stamped with the terms in force at
   * ingest, as before the history existed.
   */
  private async recordOfferTermsVersion(
    before:
      | {
          _id?: unknown;
          source?: unknown;
          offer_id?: unknown;
          max_cap?: unknown;
          commission_store?: unknown;
        }
      | null
      | undefined,
    after: unknown,
    actor?: AdminActor,
    tx?: TransactionToken | null,
  ): Promise<void> {
    const record = offerTermsVersionRecord({
      before,
      after: after as { max_cap?: unknown; commission_store?: unknown } | null,
      effectiveFrom: new Date(),
      actor,
    });
    if (!record) return;
    if (tx) {
      await this.offerSave.addOfferTermsVersion(record, tx);
      return;
    }
    try {
      await this.offerSave.addOfferTermsVersion(record, null);
    } catch (error) {
      new Logger('AdminService').error(
        `brand_terms_version_not_recorded offer=${String(before._id)} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  /**
   * #3130 slice D: an editor save that puts the programme live needs a rules
   * record an operator entered, and one that does not prohibit cashback
   * (`ProgrammeRulesService.assertGoLiveAllowed`, 409). Same go-live rule as
   * the member rate; a live row is never blocked.
   */
  private async assertSaveGoLiveProgrammeRules(
    id: string,
    offer: AdminSaveGoLiveRow,
    updateData: AdminOfferUpdateData,
  ): Promise<void> {
    if (!adminSaveGoesLive(offer, updateData)) return;
    await this.programmeRules.assertGoLiveAllowed(id);
  }

  /**
   * #3112: what this save needs for "Partner allows cashback" before anything
   * is written.
   *
   * The go-live check runs in the write paths, on the row they already read
   * (`assertAdminSaveGoLiveAnswered`). Top Brands is synced before those
   * writes, so a save that puts the row in Top Brands is checked here first,
   * or a refused save would leave it in the curated list.
   *
   * Returns the row's stored answer (`null` when unanswered or missing) and
   * its markets when this save sends a Yes/No, so the caller can audit a
   * change; `undefined` when the save does not send one.
   */
  private async checkCashbackAnswerForSave(
    id: string,
    updateData: AdminOfferUpdateData,
  ): Promise<{ stored: boolean | null; markets: string[] } | undefined> {
    const sendsAnswer = typeof updateData.cashback_allowed === 'boolean';
    if (!sendsAnswer && updateData.extra_store !== true) return undefined;
    const offer = storedOffer(
      await this.offerSave.programmeGoLiveFields(requireObjectIdHex(id)),
    );
    if (!offer) throw new NotFoundException('Offer not found');
    if (!sendsAnswer) {
      assertAdminSaveGoLiveAnswered(offer, updateData);
    }
    // #3112 S4: the member rate too, before Top Brands is synced.
    if (updateData.extra_store === true) {
      assertAdminSaveGoLiveMemberRate(offer, updateData);
      // #3130 slice D: and the programme's rules record.
      await this.assertSaveGoLiveProgrammeRules(id, offer, updateData);
    }
    if (!sendsAnswer) return undefined;
    return {
      stored:
        typeof offer.cashback_allowed === 'boolean'
          ? offer.cashback_allowed
          : null,
      markets: tokensFromOffer(offer),
    };
  }

  private resolveMerchandisingMarket(
    market: string | undefined,
    access: AdminGeoAccess,
  ):
    | { kind: 'legacy' }
    | { kind: 'empty' }
    | { kind: 'market'; market: string } {
    if (isHqCountrySet(access.countrySet) && !market?.trim()) {
      return { kind: 'legacy' };
    }
    const clamped = clampRequestedMarket(market, access.countrySet);
    if (clamped.kind === 'empty') return { kind: 'empty' };
    if (clamped.kind === 'value') {
      return { kind: 'market', market: clamped.value };
    }
    const first = access.countrySet[0];
    return first ? { kind: 'market', market: first } : { kind: 'empty' };
  }

  /** #479 — Top brands may only reference active (non-disabled) offers. */
  private async assertTopBrandOffersEligible(
    offerIds: readonly string[],
    access: AdminGeoAccess,
  ): Promise<void> {
    requireAdminGeoAccess(access);
    const unique = [
      ...new Set(
        offerIds
          .map((id) => String(id ?? '').trim())
          .filter((id) => id.length > 0),
      ),
    ];
    if (unique.length === 0) return;

    const offers = await this.curatedLists.curatableOffers(unique);
    const byId = new Map(
      (offers ?? []).map((offer) => [String(offer._id), offer]),
    );
    const bad: string[] = [];
    for (const id of unique) {
      const offer = byId.get(id);
      if (!offer || offer.disabled === true) {
        bad.push(id);
        continue;
      }
      const status = String((offer as { status?: unknown }).status ?? '')
        .trim()
        .toLowerCase();
      if (status === 'pending_review' || status === 'rejected') {
        bad.push(id);
        continue;
      }
      if (!isHqCountrySet(access.countrySet)) {
        assertOfferWritable(tokensFromOffer(offer), access);
      }
    }
    if (bad.length > 0) {
      throw new BadRequestException(
        `Disabled or missing offers cannot be top brands: ${bad.join(', ')}`,
      );
    }
  }

  /**
   * Persist a stable Brand identity beside the legacy Offer selection. The
   * server owns this projection so a request cannot attach an Offer to an
   * arbitrary Brand id.
   */
  private async attachCanonicalTopBrandIds(
    ...lists: Array<
      readonly { offerId: string; brandId?: string; cashback: string }[]
    >
  ): Promise<Array<{ offerId: string; brandId?: string; cashback: string }[]>> {
    const offerIds = [
      ...new Set(lists.flatMap((list) => list.map((entry) => entry.offerId))),
    ];
    if (offerIds.length === 0) return lists.map((list) => [...list]);
    const offers = await this.topBrands.offerBrandLinks(offerIds);
    const brandIdByOfferId = new Map(
      offers.map((offer) => [
        String(offer._id),
        offer.brand_id ? String(offer.brand_id) : undefined,
      ]),
    );
    return lists.map((list) =>
      list.map((entry) => {
        const brandId = brandIdByOfferId.get(entry.offerId);
        return {
          offerId: entry.offerId,
          ...(brandId ? { brandId } : {}),
          cashback: '',
        };
      }),
    );
  }

  /**
   * The Top brands record for the Platform activity panel (#3960): the desktop
   * and mobile lists a save stores, and the lists it replaces, each entry with
   * its offer id, canonical brand id and a display name.
   *
   * Saved-list names are looked up before the config write so a failed lookup
   * refuses the save. The previous lists come from the document
   * `findOneAndUpdate` returns (`returnDocument: 'before'`), so two concurrent
   * saves cannot both claim the same previous lists (#4176 LOW).
   */
  private async topBrandActivityLists(
    previous: unknown,
    savedDesktop: readonly { offerId: string }[],
    savedMobile: readonly { offerId: string }[],
  ) {
    const previousDesktop = resolveDeviceBrandEntries(previous, 'desktop');
    const previousMobile = resolveDeviceBrandEntries(previous, 'mobile');
    const offerIds = [
      ...new Set(
        [...savedDesktop, ...savedMobile, ...previousDesktop, ...previousMobile]
          .map((entry) => entry.offerId)
          .filter((offerId) => /^[0-9a-f]{24}$/i.test(offerId)),
      ),
    ];
    const offers = offerIds.length
      ? await this.topBrands.activityOffers(offerIds)
      : [];
    const brandIds = [
      ...new Set(
        offers
          .map((offer) => offer.brand_id)
          .filter((brandId): brandId is NonNullable<typeof brandId> =>
            Boolean(brandId),
          )
          .map(String),
      ),
    ];
    const brands = brandIds.length
      ? await this.topBrands.activityBrands(brandIds)
      : [];
    const brandNameById = new Map(
      brands.map((brand) => [String(brand._id), brand.brand_name]),
    );
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer]),
    );
    const describeList = (entries: readonly { offerId: string }[]) =>
      entries.map(({ offerId }) => {
        const offer = offerById.get(offerId);
        const brandId = offer?.brand_id ? String(offer.brand_id) : undefined;
        const name =
          (brandId ? brandNameById.get(brandId) : undefined) ||
          offer?.offer_name ||
          '';
        return {
          offer_id: offerId,
          ...(brandId ? { brand_id: brandId } : {}),
          name,
        };
      });
    return {
      brands_desktop: describeList(savedDesktop),
      brands_mobile: describeList(savedMobile),
      previous_brands_desktop: describeList(previousDesktop),
      previous_brands_mobile: describeList(previousMobile),
    };
  }

  /**
   * Look up display names for the lists this save will store (#3960). Runs
   * before the write so a failed lookup refuses the save. Previous-list names
   * are resolved after the atomic write with {@link topBrandActivityLists}.
   */
  private async assertTopBrandActivityNames(
    savedDesktop: readonly { offerId: string }[],
    savedMobile: readonly { offerId: string }[],
  ): Promise<void> {
    await this.topBrandActivityLists(null, savedDesktop, savedMobile);
  }

  /**
   * #1203 — when Info from partner touches tracking_link / network / store,
   * rewrite `app_deeplink` with the shared generator so the read-only GoGoCash
   * app link cannot stay stuck on a stale saved URL. Cashback-only saves do
   * not regenerate — hand-set links must not be overwritten.
   */
  private partnerInfoAppDeeplinkPatch(
    offer: {
      _id?: unknown;
      lookup_value?: string | null;
      currency?: string | null;
      commission_store?: number | null;
      commissions?: unknown;
      affiliate_network_id?: string | null;
      deeplink_store_id?: string | null;
    },
    updateData: AdminOfferUpdateData,
  ): { app_deeplink: string } | Record<string, never> {
    const touchingPartnerInfo =
      updateData.tracking_link !== undefined ||
      updateData.affiliate_network_id !== undefined ||
      updateData.deeplink_store_id !== undefined;
    if (!touchingPartnerInfo) return {};

    const affiliateNetworkId =
      (updateData.affiliate_network_id ?? offer.affiliate_network_id ?? '')
        .toString()
        .trim() || 'involve_asia';
    const deeplinkStoreId =
      updateData.deeplink_store_id !== undefined
        ? updateData.deeplink_store_id
        : offer.deeplink_store_id;
    const commissionStore =
      updateData.commission_store ?? offer.commission_store ?? 0;
    const commissions = (
      Array.isArray(offer.commissions) ? offer.commissions : []
    ) as Array<Record<string, unknown> | string | number | null>;
    const lookupValue =
      typeof updateData.lookup_value === 'string'
        ? updateData.lookup_value.trim() || offer.lookup_value
        : offer.lookup_value;

    return {
      app_deeplink: buildSuggestedAppDeeplink({
        offerId: String(offer._id ?? ''),
        lookupValue: lookupValue ?? String(offer._id ?? ''),
        currency: offer.currency ?? 'THB',
        commissions,
        commissionStore: Number(commissionStore) || 0,
        affiliateNetworkId,
        deeplinkStoreId,
      }),
    };
  }

  private async updateOfferLegacy(
    id: string,
    updateData: AdminOfferUpdateData,
    actor?: AdminActor,
  ) {
    const offerKey = requireObjectIdHex(id);
    const offer = storedOffer(await this.offerSave.programmeToEdit(offerKey));
    if (!offer) throw new NotFoundException('Offer not found');
    // #3112: before any media upload or write.
    assertAdminSaveGoLiveAnswered(offer, updateData);
    assertAdminSaveGoLiveMemberRate(offer, updateData);
    await this.assertSaveGoLiveProgrammeRules(id, offer, updateData);
    // #493 — the wide hero and the square logo need different width caps.
    const logoFolder = MEDIA_FOLDER.BRANDS;
    const bannerFolder = MEDIA_FOLDER.BRAND_BANNERS;
    const logoUpload = updateData.logo_desktop ?? updateData.logo_mobile;
    const logoAsset = logoUpload
      ? await this.storedMediaService.replace(
          logoUpload,
          logoFolder,
          offer.logo_desktop ?? offer.logo_mobile ?? offer.logo,
        )
      : undefined;
    const bannerUpload =
      updateData.banner ?? updateData.banner_mobile ?? updateData.logo_circle;
    const bannerAsset = bannerUpload
      ? await this.storedMediaService.replace(
          bannerUpload,
          bannerFolder,
          offer.banner ?? offer.banner_mobile ?? offer.logo_circle,
        )
      : undefined;
    // #1516 — preview_url and directory_page ride with an edited tracking_link.
    // preview_url is a routing authority, so leaving it behind let the mint
    // authorize a stale destination while the operator's edit appeared to stick.
    const linkFields = resolveAdminOfferLinkFields(offer, updateData);
    const nextLogoDesktop = logoAsset ?? offer.logo_desktop;
    const nextLogoMobile = logoAsset ?? offer.logo_mobile;
    const nextBanner = bannerAsset ?? offer.banner;
    const nextBannerMobile = bannerAsset ?? offer.banner_mobile;
    const nextLogoCircle =
      logoAsset ??
      (isOfferCoverMediaRef(String(offer.logo_circle ?? ''), offer)
        ? null
        : offer.logo_circle);
    const saved = await this.offerSave.editProgramme(
      offerKey,
      {
        set: {
          logo_desktop: nextLogoDesktop,
          logo_mobile: nextLogoMobile,
          logo: nextLogoDesktop || nextLogoMobile || offer.logo,
          banner: nextBanner,
          banner_mobile: nextBannerMobile,
          logo_circle: nextLogoCircle,
          offer_name_display:
            updateData.offer_name_display ?? offer.offer_name_display,
          lookup_value:
            typeof updateData.lookup_value === 'string'
              ? updateData.lookup_value.trim() || offer.lookup_value
              : offer.lookup_value,
          offer_display_tags:
            updateData.offer_display_tags !== undefined
              ? updateData.offer_display_tags
              : offer.offer_display_tags,
          disabled: Boolean(updateData.disabled ?? offer.disabled),
          ...(typeof updateData.cashback_allowed === 'boolean'
            ? { cashback_allowed: updateData.cashback_allowed }
            : {}),
          commission_store:
            updateData.commission_store ?? offer.commission_store ?? 0,
          // #4969: the GoGoCash fee mode; absent leaves the stored one.
          ...programFeeModePatch(updateData),
          ...(updateData.competitor_rates !== undefined
            ? { competitor_rates: updateData.competitor_rates }
            : {}),
          max_cap: updateData.max_cap ?? offer.max_cap ?? 0,
          // #5438 slice 2: clears a recorded caps' currency.
          ...capCurrencySavePatch(offer, updateData, capCurrencyGuardMode()),
          extra_store: Boolean(updateData.extra_store ?? offer.extra_store),
          is_platform: Boolean(updateData.is_platform ?? offer.is_platform),
          ...linkFields,
          ...(updateData.merchant_domains !== undefined
            ? { merchant_domains: updateData.merchant_domains }
            : {}),
          ...(updateData.shop_now_url !== undefined
            ? { shop_now_url: updateData.shop_now_url }
            : {}),
          // Absent key = leave unchanged, so a partial save (T&C, media, …) can
          // never blank the network or advertiser line (#516/#518).
          ...(updateData.affiliate_network_id !== undefined
            ? { affiliate_network_id: updateData.affiliate_network_id }
            : {}),
          ...(updateData.deeplink_store_id !== undefined
            ? { deeplink_store_id: updateData.deeplink_store_id }
            : {}),
          ...this.partnerInfoAppDeeplinkPatch(offer, updateData),
          // Partial updates (brand info, T&C, …) must not wipe product rows.
          ...(updateData.product_type !== undefined
            ? {
                product_type: coerceProductTypeForPersist(
                  updateData.product_type,
                ),
              }
            : {}),
          ...(updateData.all_product_types !== undefined
            ? { all_product_types: updateData.all_product_types }
            : {}),
          ...upsizePersistPatch(updateData),
          ...(updateData.tracking_mode !== undefined
            ? { tracking_mode: updateData.tracking_mode }
            : {}),
          ...(updateData.confirm_mode !== undefined
            ? { confirm_mode: updateData.confirm_mode }
            : {}),
          ...(updateData.tracking_period_mode !== undefined
            ? { tracking_period_mode: updateData.tracking_period_mode }
            : {}),
          ...(updateData.tracking_days !== undefined
            ? { tracking_days: updateData.tracking_days }
            : {}),
          ...(updateData.confirm_days !== undefined
            ? { confirm_days: updateData.confirm_days }
            : {}),
          ...(updateData.flow_type !== undefined
            ? { flow_type: updateData.flow_type }
            : {}),
          ...(updateData.tracking_subtitle !== undefined
            ? { tracking_subtitle: updateData.tracking_subtitle }
            : {}),
          ...(updateData.confirm_subtitle !== undefined
            ? { confirm_subtitle: updateData.confirm_subtitle }
            : {}),
          ...(updateData.policy_category_id !== undefined
            ? { policy_category_id: updateData.policy_category_id }
            : {}),
          ...(updateData.custom_terms !== undefined
            ? { custom_terms: updateData.custom_terms }
            : {}),
          ...(updateData.note_to_user !== undefined
            ? { note_to_user: updateData.note_to_user }
            : {}),
          ...(updateData.brand_color !== undefined
            ? { brand_color: updateData.brand_color }
            : {}),
          ...resolveAdminOfferLifecyclePatch(offer, updateData),
        },
      },
      null,
    );
    await this.recordOfferTermsVersion(offer, saved, actor);
    return saved;
  }

  private async updateOfferWithIntegrity(
    id: string,
    updateData: AdminOfferUpdateData,
    actor?: AdminActor,
    programmeAudit?: OfferProgrammeAudit,
  ) {
    const offerKey = requireObjectIdHex(id);
    const offer = storedOffer(await this.offerSave.programmeToEdit(offerKey));
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
    // #3112: before any media upload or write.
    assertAdminSaveGoLiveAnswered(offer, updateData);
    assertAdminSaveGoLiveMemberRate(offer, updateData);
    await this.assertSaveGoLiveProgrammeRules(id, offer, updateData);
    if (updateData.policy_category_id !== undefined) {
      await this.categoryIntegrity.assertPolicyCategoryAssignmentReady(
        updateData.policy_category_id,
      );
    }
    // #493 — the wide hero and the square logo need different width caps.
    const logoFolder = MEDIA_FOLDER.BRANDS;
    const bannerFolder = MEDIA_FOLDER.BRAND_BANNERS;
    const logoUpload = updateData.logo_desktop ?? updateData.logo_mobile;
    const bannerUpload =
      updateData.banner ?? updateData.banner_mobile ?? updateData.logo_circle;
    const mediaOfferId = requireObjectId(id).toHexString();
    const brandSlug = resolveBrandMediaSlug(
      [
        updateData.offer_name_display,
        offer.offer_name_display,
        offer.offer_name,
        offer.lookup_value,
      ],
      mediaOfferId,
    );
    const mediaKeyRoot = `${brandSlug}/${mediaOfferId}`;
    let logoAsset: string | undefined;
    let bannerAsset: string | undefined;
    let logoAssetProof: PolicyMediaWriteAssets[string] | undefined;
    let bannerAssetProof: PolicyMediaWriteAssets[string] | undefined;
    // #1516 — same rule as the legacy path, from the same helper so the two
    // cannot drift again. This is the drift that produced the bug: tracking_link
    // was moved in both builders, preview_url in neither.
    const linkFields = resolveAdminOfferLinkFields(offer, updateData);
    const buildUpdateDocument = () => {
      const nextLogoDesktop = logoAsset ?? offer.logo_desktop;
      const nextLogoMobile = logoAsset ?? offer.logo_mobile;
      const nextBanner = bannerAsset ?? offer.banner;
      const nextBannerMobile = bannerAsset ?? offer.banner_mobile;
      const nextLogoCircle =
        logoAsset ??
        (isOfferCoverMediaRef(String(offer.logo_circle ?? ''), offer)
          ? null
          : offer.logo_circle);
      return mongoSetUpdate({
        logo_desktop: nextLogoDesktop,
        logo_mobile: nextLogoMobile,
        logo: nextLogoDesktop || nextLogoMobile || offer.logo,
        ...(logoAssetProof ? { logo_asset: logoAssetProof } : {}),
        banner: nextBanner,
        banner_mobile: nextBannerMobile,
        logo_circle: nextLogoCircle,
        ...(bannerAssetProof ? { banner_asset: bannerAssetProof } : {}),
        offer_name_display:
          updateData.offer_name_display ?? offer.offer_name_display,
        lookup_value:
          typeof updateData.lookup_value === 'string'
            ? updateData.lookup_value.trim() || offer.lookup_value
            : offer.lookup_value,
        offer_display_tags:
          updateData.offer_display_tags !== undefined
            ? updateData.offer_display_tags
            : offer.offer_display_tags,
        disabled: Boolean(updateData.disabled ?? offer.disabled),
        // Mirrors updateOfferLegacy (#3112).
        ...(typeof updateData.cashback_allowed === 'boolean'
          ? { cashback_allowed: updateData.cashback_allowed }
          : {}),
        commission_store:
          updateData.commission_store ?? offer.commission_store ?? 0,
        // Mirrors updateOfferLegacy (#4969).
        ...programFeeModePatch(updateData),
        ...(updateData.competitor_rates !== undefined
          ? { competitor_rates: updateData.competitor_rates }
          : {}),
        max_cap: updateData.max_cap ?? offer.max_cap ?? 0,
        // Mirrors updateOfferLegacy (#5438 slice 2).
        ...capCurrencySavePatch(offer, updateData, capCurrencyGuardMode()),
        extra_store: Boolean(updateData.extra_store ?? offer.extra_store),
        is_platform: Boolean(updateData.is_platform ?? offer.is_platform),
        ...linkFields,
        ...(updateData.merchant_domains !== undefined
          ? { merchant_domains: updateData.merchant_domains }
          : {}),
        ...(updateData.shop_now_url !== undefined
          ? { shop_now_url: updateData.shop_now_url }
          : {}),
        // Mirrors updateOfferLegacy — this file keeps two patch builders and a
        // field added to only one silently works on the legacy path and not the
        // enforced one (#516/#518).
        ...(updateData.affiliate_network_id !== undefined
          ? { affiliate_network_id: updateData.affiliate_network_id }
          : {}),
        ...(updateData.deeplink_store_id !== undefined
          ? { deeplink_store_id: updateData.deeplink_store_id }
          : {}),
        ...this.partnerInfoAppDeeplinkPatch(offer, updateData),
        ...(updateData.product_type !== undefined
          ? {
              product_type: coerceProductTypeForPersist(
                updateData.product_type,
              ),
            }
          : {}),
        ...(updateData.all_product_types !== undefined
          ? { all_product_types: updateData.all_product_types }
          : {}),
        ...upsizePersistPatch(updateData),
        ...(updateData.tracking_mode !== undefined
          ? { tracking_mode: updateData.tracking_mode }
          : {}),
        ...(updateData.confirm_mode !== undefined
          ? { confirm_mode: updateData.confirm_mode }
          : {}),
        ...(updateData.tracking_period_mode !== undefined
          ? { tracking_period_mode: updateData.tracking_period_mode }
          : {}),
        ...(updateData.tracking_days !== undefined
          ? { tracking_days: updateData.tracking_days }
          : {}),
        ...(updateData.confirm_days !== undefined
          ? { confirm_days: updateData.confirm_days }
          : {}),
        ...(updateData.flow_type !== undefined
          ? { flow_type: updateData.flow_type }
          : {}),
        ...(updateData.tracking_subtitle !== undefined
          ? { tracking_subtitle: updateData.tracking_subtitle }
          : {}),
        ...(updateData.confirm_subtitle !== undefined
          ? { confirm_subtitle: updateData.confirm_subtitle }
          : {}),
        ...(updateData.custom_terms !== undefined
          ? { custom_terms: updateData.custom_terms }
          : {}),
        ...(updateData.note_to_user !== undefined
          ? { note_to_user: updateData.note_to_user }
          : {}),
        ...(updateData.brand_color !== undefined
          ? { brand_color: updateData.brand_color }
          : {}),
        ...resolveAdminOfferLifecyclePatch(offer, updateData),
      });
    };
    const cleanupRequestKey =
      logoUpload || bannerUpload
        ? `offer-media:${requireObjectId(id)}:${randomUUID()}`
        : undefined;
    const cleanupAttemptToken = cleanupRequestKey ? randomUUID() : undefined;
    const save = async (
      assignment: Record<string, unknown>,
      tx?: TransactionToken,
    ) => {
      let currentForCleanup = offer;
      if (cleanupRequestKey) {
        if (!tx) {
          throw new ServiceUnavailableException(
            'Brand media could not be saved: the integrity-write transaction ' +
              'was unavailable (a database session is required for media ' +
              'replacement). Please retry; if it persists the durable ' +
              'integrity/transaction backend needs attention.',
          );
        }
        const current = storedOffer(
          await this.offerSave.programmeInRun(offerKey, tx),
        );
        if (!current) throw new NotFoundException('Offer not found');
        currentForCleanup = current;
      }
      const { unset_policy_category_id, ...assignmentSet } = assignment;
      const updateDocument = buildUpdateDocument();
      if (cleanupRequestKey && tx) {
        for (const url of new Set(
          [logoAsset, bannerAsset].filter((value): value is string =>
            Boolean(value),
          ),
        )) {
          await this.policyMediaRegistry.touchAttach(url, tx);
        }
      }
      const edit: ProgrammeEdit = {
        set: { ...updateDocument.$set, ...assignmentSet },
        ...(unset_policy_category_id === true
          ? { unsetPolicyCategory: true as const }
          : {}),
      };
      // #3982, #5466: the programme history's before, in this transaction.
      const programmeBefore = programmeAudit
        ? await this.offerProgrammeBefore(id, tx)
        : null;
      const saved = await this.offerSave.editProgramme(
        offerKey,
        edit,
        tx ?? null,
      );
      if (cleanupRequestKey && cleanupAttemptToken) {
        const replacedReferences = new Set<unknown>();
        if (logoAsset) {
          if (currentForCleanup.logo_asset) {
            replacedReferences.add(currentForCleanup.logo_asset);
          }
          for (const value of [
            currentForCleanup.logo_desktop,
            currentForCleanup.logo_mobile,
            currentForCleanup.logo,
            currentForCleanup.logo_circle,
          ]) {
            if (typeof value === 'string' && value && value !== logoAsset) {
              replacedReferences.add(value);
            }
          }
        }
        if (bannerAsset) {
          if (currentForCleanup.banner_asset) {
            replacedReferences.add(currentForCleanup.banner_asset);
          }
          const bannerReferences = [
            currentForCleanup.banner,
            currentForCleanup.banner_mobile,
            ...(isOfferCoverMediaRef(
              String(currentForCleanup.logo_circle ?? ''),
              currentForCleanup,
            )
              ? [currentForCleanup.logo_circle]
              : []),
          ];
          for (const value of bannerReferences) {
            if (typeof value === 'string' && value && value !== bannerAsset) {
              replacedReferences.add(value);
            }
          }
        }
        await this.policyMediaCleanup.journalLegacyReplacements(
          {
            owner_type: 'offer',
            owner_id: requireObjectId(id),
            request_key: cleanupRequestKey,
            attempt_token: cleanupAttemptToken,
            reason: 'offer-replaced',
            references: [...replacedReferences],
          },
          tx,
        );
      }
      await this.recordOfferTermsVersion(offer, saved, actor, tx);
      if (programmeAudit && programmeBefore && saved) {
        await this.recordOfferProgrammeActivity({
          offerId: id,
          before: programmeBefore,
          after: saved as unknown as Record<string, unknown>,
          patch: updateData as unknown as Record<string, unknown>,
          ...programmeAudit,
          tx,
        });
      }
      return saved;
    };
    let saved: unknown;
    if (cleanupRequestKey) {
      const ownerId = requireObjectId(id);
      saved = await this.policyMediaWrite.executeWithTx({
        requestKey: cleanupRequestKey,
        payloadHash: policyMediaWritePayloadHash({
          request_key: cleanupRequestKey,
          owner_id: String(ownerId),
          operation: 'offer-update',
          media_key_root: mediaKeyRoot,
          has_logo: Boolean(logoUpload),
          has_banner: Boolean(bannerUpload),
        }),
        ownerType: 'offer',
        ownerId,
        operation: 'offer-update',
        uploads: [
          ...(logoUpload
            ? [
                {
                  role: 'logo',
                  file: logoUpload,
                  folder: logoFolder,
                  keyPath: `${mediaKeyRoot}/logo`,
                },
              ]
            : []),
          ...(bannerUpload
            ? [
                {
                  role: 'banner',
                  file: bannerUpload,
                  folder: bannerFolder,
                  keyPath: `${mediaKeyRoot}/banner`,
                },
              ]
            : []),
        ],
        commit: async (assets, tx) => {
          logoAssetProof = assets.logo;
          bannerAssetProof = assets.banner;
          logoAsset = logoAssetProof?.url;
          bannerAsset = bannerAssetProof?.url;
          let assignment: Record<string, unknown> = {};
          if (updateData.policy_category_id !== undefined) {
            const current = await this.offerSave.programmeCategories(
              offerKey,
              tx,
            );
            if (!current) throw new NotFoundException('Offer not found');
            assignment = await this.categoryIntegrity.policyCategoryAssignment(
              updateData.policy_category_id,
              current.categories,
              tx,
            );
          }
          return save(assignment, tx);
        },
        readCommittedOwner: () => this.offerSave.committedProgramme(offerKey),
      });
    } else {
      saved =
        updateData.policy_category_id !== undefined
          ? await this.categoryIntegrity.withPolicyCategoryAssignmentWithTx(
              updateData.policy_category_id,
              async (tx) => {
                const current = await this.offerSave.programmeCategories(
                  offerKey,
                  tx,
                );
                if (!current) throw new NotFoundException('Offer not found');
                return current.categories;
              },
              save,
            )
          : await this.categoryIntegrity.withIntegrityMutationWithTx((tx) =>
              save({}, tx),
            );
    }
    if (cleanupRequestKey) {
      return this.surfaceMediaCleanup(
        saved,
        cleanupRequestKey,
        'OFFER_MEDIA_CLEANUP_PENDING',
      );
    }
    return saved;
  }

  /**
   * Create a policy category. `name` is unique at the schema level; the Mongo
   * duplicate-key error is translated into a 400 the admin UI can toast
   * verbatim. Returns the bare created document (the UI reads `_id`/`name`).
   */
  async createCategory(
    name: string,
    actor: AdminActor | undefined,
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    assertCanMutateGlobal(access);
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) {
      throw new BadRequestException('name is required');
    }
    const created = await this.categoryIntegrity.createLegacyCategory(trimmed);
    if (actor?.id) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'category.created',
        entity_type: 'category',
        entity_id: String((created as { _id?: unknown })?._id ?? ''),
        summary: 'Created category',
        metadata: activityGeoMetadata([], access),
      });
    }
    return created;
  }

  async updateCategory(
    id: string,
    updateData: AdminCategoryUpdateData,
    access: AdminGeoAccess,
    actor?: AdminActor,
  ) {
    requireAdminGeoAccess(access);
    assertCanMutateGlobal(access);
    // Only read the before snapshot when an actor will write an activity row,
    // so media-integrity recovery paths keep their existing findById order.
    const before = actor?.id
      ? await this.adminCategory.storedCategory(id)
      : null;
    const result = await this.categoryIntegrity.withNormalWrite({
      legacy: () => this.updateCategoryLegacy(id, updateData),
      enforced: () => this.updateCategoryWithIntegrity(id, updateData),
    });
    if (actor?.id && before && result) {
      const after = result as {
        name?: unknown;
        image?: unknown;
        banner?: unknown;
      };
      const changes = diffActivityFields(
        {
          name: before.name,
          image: before.image,
          banner: before.banner,
        },
        {
          name: after.name,
          image: after.image,
          banner: after.banner,
        },
        ['name', 'image', 'banner'],
      );
      if (changes.length > 0) {
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'category.updated',
          entity_type: 'category',
          entity_id: id,
          summary: summarizeActivityChanges(changes),
          metadata: {
            ...activityGeoMetadata([], access),
            changes,
          },
        });
      }
    }
    return result;
  }

  private async updateCategoryLegacy(
    id: string,
    updateData: AdminCategoryUpdateData,
  ) {
    const data = await this.adminCategory.categoryToEdit(id);
    if (!data) throw new NotFoundException('Category not found');
    const image = updateData.image
      ? await this.storedMediaService.replace(
          updateData.image,
          MEDIA_FOLDER.CATEGORIES,
          data.image,
        )
      : undefined;
    const banner = updateData.banner
      ? await this.storedMediaService.replace(
          updateData.banner,
          MEDIA_FOLDER.CATEGORIES,
          data.banner,
        )
      : undefined;
    // #6402 Part 28: a duplicate key on a save that carries a name comes back
    // as the named result; any other store error (a duplicate on a save with
    // no name included) leaves the port as the store threw it, as before.
    const saved = await this.adminCategory.saveLegacyCategory(
      requireObjectId(id).toHexString(),
      {
        ...(updateData.name !== undefined ? { name: updateData.name } : {}),
        image: image ?? data.image,
        banner: banner ?? data.banner,
      },
    );
    if (saved.outcome === 'duplicate') {
      throw new BadRequestException(
        `A category named "${updateData.name}" already exists.`,
      );
    }
    return saved.category;
  }

  private async updateCategoryWithIntegrity(
    id: string,
    updateData: AdminCategoryUpdateData,
  ) {
    const data = await this.adminCategory.categoryToEdit(id);
    if (!data) {
      throw new NotFoundException('Category not found');
    }
    if (!updateData.image && !updateData.banner) {
      return this.categoryIntegrity.updateLegacyCategoryMetadata(
        id,
        updateData.name === undefined ? {} : { name: updateData.name },
      );
    }
    const ownerId = requireObjectId(id);
    const categoryKey = ownerId.toHexString();
    const requestKey = `category-media:${ownerId}:${randomUUID()}`;
    const cleanupAttemptToken = randomUUID();
    const saved = await this.policyMediaWrite.execute({
      requestKey,
      payloadHash: policyMediaWritePayloadHash({
        request_key: requestKey,
        owner_id: String(ownerId),
        operation: 'category-update',
        has_image: Boolean(updateData.image),
        has_banner: Boolean(updateData.banner),
      }),
      ownerType: 'category',
      ownerId,
      operation: 'category-update',
      uploads: [
        ...(updateData.image
          ? [
              {
                role: 'image',
                file: updateData.image,
                folder: MEDIA_FOLDER.CATEGORIES,
              },
            ]
          : []),
        ...(updateData.banner
          ? [
              {
                role: 'banner',
                file: updateData.banner,
                folder: MEDIA_FOLDER.CATEGORIES,
              },
            ]
          : []),
      ],
      // #6402 Part 28: the owner commit keeps `execute`'s session, through
      // the Part 1 bridge, as the #6402 Plan says for this Part: the rename
      // reservation still takes the session, and the category reads and
      // writes and the cleanup journal take a token bridged from it
      // (`mongoTokenFor`). A duplicate key in the save ends the run as
      // `DuplicateKeyError` (the adapter's `duplicateIn` spoils this token),
      // and `execute` hands the store's own error to the failure resolution,
      // as before: the command's `last_error` and the 500's log line keep the
      // store's text, which `executeWithTx` would replace with the port's.
      // Nothing in this commit may catch a store error: only this token is
      // spoiled, so a swallowed duplicate would leave the run's own token
      // usable and the driver would run the commit again for up to 120 s
      // (the #6668 review's L1).
      commit: async (assets, session) => {
        const tx = mongoTokenFor(session);
        const current = await this.adminCategory.activeCategoryInRun(
          categoryKey,
          tx,
        );
        if (!current) {
          throw new NotFoundException('Category not found or inactive');
        }
        const set: Record<string, unknown> = {};
        const replaced: unknown[] = [];
        if (updateData.name !== undefined) {
          Object.assign(
            set,
            await this.categoryIntegrity.reserveLegacyCategoryRenameInSession(
              id,
              updateData.name,
              session,
            ),
          );
        }
        if (assets.image) {
          set.image = assets.image.url;
          set.image_asset = assets.image;
          replaced.push(current.image_asset ?? current.image);
        }
        if (assets.banner) {
          set.banner = assets.banner.url;
          set.banner_asset = assets.banner;
          replaced.push(current.banner_asset ?? current.banner);
        }
        const updated = await this.adminCategory.saveCategoryAtRevision(
          categoryKey,
          current.revision,
          set,
          tx,
        );
        if (!updated) {
          throw new ConflictException(
            'Category changed; refresh and try again.',
          );
        }
        await this.policyMediaCleanup.journalLegacyReplacements(
          {
            owner_type: 'category',
            owner_id: ownerId,
            request_key: requestKey,
            attempt_token: cleanupAttemptToken,
            reason: 'legacy-category-replaced',
            references: replaced.filter(Boolean),
          },
          tx,
        );
        return updated;
      },
      readCommittedOwner: () =>
        this.adminCategory.committedCategory(categoryKey),
    });
    return this.surfaceMediaCleanup(
      saved,
      requestKey,
      'CATEGORY_MEDIA_CLEANUP_PENDING',
    );
  }

  async updateUser(
    id: string,
    mobile: string,
    access: AdminGeoAccess,
    actor?: AdminActor,
  ) {
    requireAdminGeoAccess(access);
    const userId = requireObjectId(id);
    const user = await this.userModel.findById(userId).lean();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    assertNotOwnMemberContact({
      adminEmail: actor?.email,
      memberEmail: user.email,
    });
    // users.mobile is a phone sign-in identifier (findUserByPhone falls back to
    // it), so rewriting it lets an admin sign in as the member. Same rule as
    // update-withdraw-user: no mobile change until SMS proof exists.
    if (mobile.trim() !== String(user.mobile ?? '').trim()) {
      throw new BadRequestException(
        'Phone OTP delivery is not available yet. Keep the existing mobile, or contact an engineer to enable SMS before changing it.',
      );
    }
    return user;
  }

  /**
   * Admin detail for a MyCashBack profile.
   *
   * The users table navigates with the **UserMyCashback** `_id`. Older call
   * sites still pass an app **User** `_id`. Resolve MyCashback first, then fall
   * back to the User-linked lookup. Always return an array (admin mock + UI
   * contract). Never surface `UnauthorizedException` — the admin axios client
   * treats any HTTP 401 as session expiry and redirects to `/signin`.
   */
  async getMyCashBackUser(id: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const trimmed = String(id ?? '').trim();
    if (!/^[0-9a-f]{24}$/i.test(trimmed)) {
      return [];
    }
    const row = await this.userMyCashbackModel
      .findById(trimmed)
      // buyerToken is read only so toPublicMyCashbackRow can build the
      // preview; the sanitiser below removes it before anything is returned.
      .select('-withdrawalPassword')
      .lean()
      .exec();
    if (row) {
      // A MyCashback row has no market of its own: country tokens see it only
      // through its linked owner's market, and never an unlinked row (the same
      // rule as the withdraw detail page, #810).
      if (!isHqCountrySet(access.countrySet)) {
        const ownerFilter = buildMyCashbackLinkOwnerFilter(row._id);
        const owner = ownerFilter
          ? await this.userModel.findOne(ownerFilter).select('market').lean()
          : null;
        assertInScope(owner ? marketCodesOf(owner) : [], access.countrySet);
      }
      return [toPublicMyCashbackRow(row)];
    }

    try {
      const myCashBack = await this.userService.getBalanceMyCashback(
        trimmed,
        access,
      );
      const rows = myCashBack?.userMyCashback;
      if (Array.isArray(rows)) {
        return rows.map(toPublicMyCashbackRow);
      }
      if (rows) {
        return [toPublicMyCashbackRow(rows)];
      }
      return [];
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        return [];
      }
      throw err;
    }
  }

  /**
   * Paginated MyCashBack user directory for the admin table.
   * Contract matches admin mock `POST|GET /admin/list-mycashback-users`.
   */
  async listMyCashbackUsers(
    params: {
      page?: number;
      limit?: number;
      search?: string;
      sort?: string;
      status?: string;
      banned?: string;
    } = {},
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    const page = Math.min(
      MYCASHBACK_USERS_MAX_PAGE,
      Math.max(1, Number(params.page) || 1),
    );
    const limit = Math.min(
      MYCASHBACK_USERS_MAX_LIMIT,
      Math.max(1, Number(params.limit) || MYCASHBACK_USERS_DEFAULT_LIMIT),
    );
    // Unlinked MyCashback rows have no market. Until a product rule exists,
    // non-HQ tokens get an empty page instead of the worldwide directory.
    if (!isHqCountrySet(access.countrySet)) {
      return {
        status: 'success',
        data: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 0,
        },
      };
    }
    const skip = (page - 1) * limit;
    const { search, status, bannedFilter } =
      this.myCashbackUsersFilterInput(params);
    const rawSort = String(params.sort ?? 'newest').trim() || 'newest';
    const sortKey = (MYCASHBACK_USER_SORTS as readonly string[]).includes(
      rawSort,
    )
      ? (rawSort as MyCashbackUserSort)
      : 'newest';

    // `linked`/`unlinked` filter against the GoGoCash side. Materialising every
    // linked id is safe HERE and only here: links are explicit operator records,
    // there are a few hundred of them, and the alternative ($lookup on `users`
    // per row) cannot be indexed against an array field cheaply. The per-row
    // flag below deliberately does NOT use this set — it queries only the ids on
    // the current page, so it stays flat as the link count grows.
    const linkedIds =
      status === 'linked' || status === 'unlinked'
        ? await this.allLinkedMyCashbackIds()
        : undefined;

    const query = this.buildMyCashbackUsersQuery(
      search,
      status,
      linkedIds,
      bannedFilter,
    );

    // Balance sort sums every currency row (not FX-normalized). Primary-row
    // sort would under-rank multi-wallet users; aggregation is required.
    if (sortKey === 'balance') {
      const [data, total] = await Promise.all([
        this.userMyCashbackModel
          .aggregate([
            { $match: query },
            {
              $addFields: {
                _balanceTotal: {
                  $sum: {
                    $map: {
                      input: { $ifNull: ['$balance', []] },
                      as: 'b',
                      in: { $ifNull: ['$$b.amount', 0] },
                    },
                  },
                },
              },
            },
            { $sort: { _balanceTotal: -1, createdAt: -1 } },
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                withdrawalPassword: 0,
                buyerToken: 0,
                _balanceTotal: 0,
              },
            },
          ])
          .exec(),
        this.userMyCashbackModel.countDocuments(query).exec(),
      ]);

      return {
        status: 'success',
        data: await this.withGoGoCashLinkStatus(data),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      };
    }

    let sort: Record<string, 1 | -1>;
    switch (sortKey) {
      case 'name':
        sort = { firstName: 1, lastName: 1, email: 1 };
        break;
      case 'newest':
      default:
        sort = { createdAt: -1 };
        break;
    }

    const [data, total] = await Promise.all([
      this.userMyCashbackModel
        .find(query)
        .select('-withdrawalPassword -buyerToken')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.userMyCashbackModel.countDocuments(query).exec(),
    ]);

    // Match findAll / mock paginate: empty result sets report totalPages 0.
    return {
      status: 'success',
      data: await this.withGoGoCashLinkStatus(data),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Every MyCashback id that some GoGoCash user explicitly links to.
   *
   * `distinct` flattens the `mycashback_linked_ids` arrays, so this is exactly
   * the set the money path settles against — the same authority as
   * `resolveLinkedMyCashbackIds`, read from the other side. Used only to satisfy
   * the linked/unlinked list filter and its frame counts (#4361), which bound
   * the read with `maxTimeMS`; the list reads it unbounded, as before.
   */
  private async allLinkedMyCashbackIds(
    maxTimeMS?: number,
  ): Promise<Types.ObjectId[]> {
    const read = this.userModel.distinct('mycashback_linked_ids');
    if (maxTimeMS !== undefined) read.maxTimeMS(maxTimeMS);
    const raw = await read.exec();
    const seen = new Set<string>();
    const ids: Types.ObjectId[] = [];
    for (const value of raw as unknown[]) {
      if (value === null || value === undefined) continue;
      const asString = String(value);
      if (!Types.ObjectId.isValid(asString) || seen.has(asString)) continue;
      seen.add(asString);
      ids.push(new Types.ObjectId(asString));
    }
    return ids;
  }

  /**
   * Stamp each listed MyCashback row with whether a GoGoCash user links to it.
   *
   * Scoped to the ids ON THIS PAGE, so the cost does not grow with the total
   * number of links. Reporting an existing link is not creating one: account
   * linking is product-disabled and nothing here writes.
   */
  private async withGoGoCashLinkStatus<T extends { _id?: unknown }>(
    rows: T[],
  ): Promise<(T & { hasLinkedGoGoCashUser: boolean })[]> {
    if (!Array.isArray(rows) || rows.length === 0) {
      return [];
    }

    const pageIds = rows
      .map((row) => String(row?._id ?? ''))
      .filter((id) => Types.ObjectId.isValid(id));
    const pageSet = new Set(pageIds);

    const linked = new Set<string>();
    if (pageIds.length > 0) {
      const owners = await this.userModel
        .find({
          mycashback_linked_ids: {
            $in: pageIds.map((id) => new Types.ObjectId(id)),
          },
        })
        .select('mycashback_linked_ids')
        .lean()
        .exec();
      for (const owner of owners) {
        for (const id of owner?.mycashback_linked_ids ?? []) {
          const asString = String(id);
          // A user may link several accounts; only stamp ones on this page.
          if (pageSet.has(asString)) linked.add(asString);
        }
      }
    }

    return rows.map((row) => ({
      ...row,
      hasLinkedGoGoCashUser: linked.has(String(row?._id ?? '')),
    }));
  }

  /**
   * #4361 (BE-02, page 24): `GET /admin/list-mycashback-users/summary`, the
   * Linked, Not linked and Banned frames above the list. Each count is the
   * list's own total for that `status`: the list's search and ban filter
   * through the list's filter builder, so `banned` wins over the Banned frame
   * as it does on the list. Head office only, like the list: any other scope
   * counts nothing and reads nothing. Every read is bounded.
   */
  async myCashbackUsersSummary(
    query: { search?: string; status?: string; banned?: string } = {},
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<AdminV2SummaryResponse<AdminV2MyCashbackUsersSummary>> {
    requireAdminGeoAccess(access);
    const counts: AdminV2MyCashbackUsersCounts = {
      linked: 0,
      unlinked: 0,
      banned: 0,
    };
    if (isHqCountrySet(access.countrySet)) {
      const { search, bannedFilter } = this.myCashbackUsersFilterInput(query);
      const linkedIds = await this.allLinkedMyCashbackIds(
        ADMIN_V2_SUMMARY_MAX_TIME_MS,
      );
      const count = (status: keyof AdminV2MyCashbackUsersCounts) =>
        this.userMyCashbackModel
          .countDocuments(
            this.buildMyCashbackUsersQuery(
              search,
              status,
              linkedIds,
              bannedFilter,
            ),
          )
          .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
          .exec();
      const [linked, unlinked, banned] = await Promise.all([
        count('linked'),
        count('unlinked'),
        count('banned'),
      ]);
      Object.assign(counts, { linked, unlinked, banned });
    }
    return adminV2SummaryBlock(
      { counts, totals: noSummaryPart(), items: noSummaryPart() },
      now,
    );
  }

  /**
   * #4361: the accounts a searched view of the counts matched, for its read
   * row, as the list's row names the accounts it showed. Every frame's
   * accounts are the list's rows for the same search and ban filter (its
   * `status` dropped), read in the list's newest-first order with the id
   * breaking ties, and capped at the list's largest page, which is also the
   * most ids a read row keeps. No search after the trim, or any scope but
   * head office, reads nothing; the scope has no head-office default. A
   * read that times out fails the view.
   */
  async myCashbackUsersMatchedIds(
    query: { search?: string; status?: string; banned?: string },
    access: AdminGeoAccess,
  ): Promise<string[]> {
    requireAdminGeoAccess(access);
    const { search, bannedFilter } = this.myCashbackUsersFilterInput(query);
    if (!search || !isHqCountrySet(access.countrySet)) return [];
    const rows = await this.userMyCashbackModel
      .find(this.buildMyCashbackUsersQuery(search, '', undefined, bannedFilter))
      .select('_id')
      .sort({ createdAt: -1, _id: -1 })
      .limit(MYCASHBACK_USERS_MAX_LIMIT)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .lean()
      .exec();
    return rows.map((row) => String(row._id));
  }

  /**
   * #4361: the list's query as its filter reads it, shared by the rows
   * (`listMyCashbackUsers`) and the frame counts (`myCashbackUsersSummary`)
   * so the two cannot drift. The search is trimmed and cut to 100
   * characters; `status` and `banned` are trimmed.
   */
  private myCashbackUsersFilterInput(params: {
    search?: string;
    status?: string;
    banned?: string;
  }): { search: string; status: string; bannedFilter: string } {
    return {
      search: String(params.search ?? '')
        .trim()
        .slice(0, MYCASHBACK_USERS_MAX_SEARCH_LENGTH),
      status: String(params.status ?? '').trim(),
      bannedFilter: String(params.banned ?? '').trim(),
    };
  }

  private buildMyCashbackUsersQuery(
    search: string,
    status: string,
    linkedIds?: Types.ObjectId[],
    bannedFilter?: string,
  ): Record<string, unknown> {
    const query: Record<string, unknown> = {};
    if (search) {
      const safe = escapeRegexLiteral(search);
      const or: Record<string, unknown>[] = [
        { email: { $regex: safe, $options: 'i' } },
        { phoneNumber: { $regex: safe, $options: 'i' } },
        { buyerId: { $regex: safe, $options: 'i' } },
        { firstName: { $regex: safe, $options: 'i' } },
        { lastName: { $regex: safe, $options: 'i' } },
      ];
      // Exact 24-char hex only — Types.ObjectId.isValid also accepts any
      // 12-char string, which would wrongly coerce free-text searches.
      if (/^[0-9a-f]{24}$/i.test(search)) {
        const objectId = new Types.ObjectId(search);
        or.push({ _id: objectId }, { publisherId: objectId });
      }
      query.$or = or;
    }
    if (status === 'active') {
      // Treat missing `banned` as active (legacy rows).
      query.banned = { $ne: true };
    } else if (status === 'banned') {
      query.banned = true;
    } else if (status === 'linked') {
      // An undefined `linkedIds` here would silently match everything, so treat
      // a missing set as "no links exist" rather than as "no filter".
      query._id = { $in: linkedIds ?? [] };
    } else if (status === 'unlinked') {
      query._id = { $nin: linkedIds ?? [] };
    }

    // Independent of `status`, and applied AFTER it so an explicit ban filter
    // wins over the legacy `status=active|banned` spelling of the same thing.
    // Ban state and link state are separate facts and compose with AND.
    if (bannedFilter === 'active') {
      // Treat missing `banned` as active (legacy rows).
      query.banned = { $ne: true };
    } else if (bannedFilter === 'banned') {
      query.banned = true;
    }
    return query;
  }

  private async updateBanner(
    updateData: UpdateBannerHomeDto,
    store: {
      /** The stored banner the save starts from: the slot's row, or null. */
      read: () => Promise<BannerRow | null>;
      /** Sets the save's fields on the slot's row, or inserts one (upsert). */
      write: (fields: BannerFields) => Promise<void>;
      /** The legacy banner that stands in when the slot has no row. */
      fallback?: () => Promise<BannerRow | null>;
    },
    mediaFolder: (typeof MEDIA_FOLDER)[keyof typeof MEDIA_FOLDER],
    successMessage: string,
    options: {
      deferMediaCleanup?: boolean;
      identity?: Record<string, unknown>;
      slotCount?: 3 | 5;
      activity?: {
        actor?: AdminActor;
        action: string;
        entity_type: string;
        entity_id: string;
        market?: string;
      };
    } = {},
  ) {
    const slotCount = options.slotCount ?? 5;
    let data = await store.read();
    const fallbackData = store.fallback ? await store.fallback() : null;
    if (!data && fallbackData) {
      // The legacy banner's schema has no `target` path, so its document
      // read none even where a stored row held one; the change list below
      // compares against what that document read.
      const { target: _notALegacyPath, ...legacyRow } = fallbackData;
      data = legacyRow as BannerRow;
    }
    const current = (data ?? {}) as Record<string, any>;
    const fallbackMedia = new Set<string>();
    if (fallbackData) {
      const fallback = fallbackData as unknown as Record<string, unknown>;
      for (let slot = 1; slot <= 5; slot += 1) {
        const reference = fallback[`image_${slot}`];
        if (typeof reference === 'string' && reference) {
          fallbackMedia.add(reference);
        }
      }
    }
    const stagedUploads: string[] = [];
    const replacedMedia = new Set<string>();
    const cleanupMedia = async (refs: Iterable<string>) => {
      await Promise.allSettled(
        Array.from(refs, (ref) => this.storedMediaService.deleteStored(ref)),
      );
    };

    const imageUpdates: Record<string, string | null> = {};
    for (let slot = 1; slot <= slotCount; slot += 1) {
      const imageKey = `image_${slot}` as const;
      const clearFlag =
        updateData[`clear_image_${slot}` as keyof UpdateBannerHomeDto] === true;
      const existing = current[imageKey];
      const upload = updateData[imageKey as keyof UpdateBannerHomeDto];

      if (clearFlag) {
        if (existing && !fallbackMedia.has(String(existing))) {
          if (options.deferMediaCleanup) {
            replacedMedia.add(String(existing));
          } else {
            await this.storedMediaService.deleteStored(String(existing));
          }
        }
        imageUpdates[imageKey] = null;
        continue;
      }

      if (this.isMulterUploadFile(upload)) {
        if (options.deferMediaCleanup) {
          try {
            const stored = await this.storedMediaService.upload(
              upload,
              mediaFolder,
            );
            stagedUploads.push(stored);
            imageUpdates[imageKey] = stored;
            if (existing && !fallbackMedia.has(String(existing))) {
              replacedMedia.add(String(existing));
            }
          } catch (error) {
            await cleanupMedia(stagedUploads);
            throw error;
          }
        } else {
          imageUpdates[imageKey] = await this.storedMediaService.replace(
            upload,
            mediaFolder,
            existing,
          );
        }
        continue;
      }

      if (existing !== undefined) {
        imageUpdates[imageKey] = existing;
      }
    }

    const resolveSlotLink = (value: unknown, existing: unknown) => {
      if (value === undefined || value === null) {
        return typeof existing === 'string' ? existing : '';
      }
      return String(value);
    };

    /*
     * #1412 follow-up — persist the destination discriminator.
     *
     * `updateBanner` used to drop `link_kind_N` entirely: the DTO validated it
     * and the schema declared it, but it never reached `$set`. An admin who
     * picked an in-app destination saw the choice revert to "paste a link" the
     * next time the slot was opened, because nothing had ever been written.
     *
     * Absent input keeps the stored kind (so a caller that omits the field
     * cannot silently downgrade a slot), and the `isBannerAppDestination`
     * guard is the safety net in both directions: a slot whose link is not a
     * routable destination can never stay `app`. That matters when a link is
     * repointed at a pasted URL without the kind being sent alongside it —
     * without the guard the stored `app` would outlive the destination and the
     * app would try to route to a URL.
     */
    const resolveSlotLinkKind = (
      value: unknown,
      existing: unknown,
      link: string,
    ) => {
      const provided =
        value === undefined || value === null || value === ''
          ? undefined
          : String(value);
      const stored =
        typeof existing === 'string' && existing ? existing : undefined;
      const next = provided ?? stored ?? DEFAULT_BANNER_LINK_KIND;
      return next === 'app' && !isBannerAppDestination(link)
        ? DEFAULT_BANNER_LINK_KIND
        : next;
    };

    const linkUpdates: Record<string, string> = {};
    for (let slot = 1; slot <= 5; slot += 1) {
      const linkKey = `link_${slot}`;
      const kindKey = `link_kind_${slot}`;
      const link = resolveSlotLink(
        updateData[linkKey as keyof UpdateBannerHomeDto],
        current[linkKey],
      );
      linkUpdates[linkKey] = link;
      linkUpdates[kindKey] = resolveSlotLinkKind(
        updateData[kindKey as keyof UpdateBannerHomeDto],
        current[kindKey],
        link,
      );
    }

    const payload: Record<string, any> = {
      ...(options.identity ?? {}),
      ...imageUpdates,
      ...linkUpdates,
      // preserve legacy schedule window if present on the old schema.
      start_date: current.start_date,
      end_date: current.end_date,
      // Persist the per-slot controls used by schedule/switch mechanics.
      enabled_1:
        updateData.enabled_1 === undefined
          ? current.enabled_1
          : updateData.enabled_1,
      enabled_2:
        updateData.enabled_2 === undefined
          ? current.enabled_2
          : updateData.enabled_2,
      enabled_3:
        updateData.enabled_3 === undefined
          ? current.enabled_3
          : updateData.enabled_3,
      enabled_4:
        updateData.enabled_4 === undefined
          ? current.enabled_4
          : updateData.enabled_4,
      enabled_5:
        updateData.enabled_5 === undefined
          ? current.enabled_5
          : updateData.enabled_5,
      start_date_1:
        updateData.start_date_1 === undefined
          ? current.start_date_1
          : updateData.start_date_1,
      start_date_2:
        updateData.start_date_2 === undefined
          ? current.start_date_2
          : updateData.start_date_2,
      start_date_3:
        updateData.start_date_3 === undefined
          ? current.start_date_3
          : updateData.start_date_3,
      start_date_4:
        updateData.start_date_4 === undefined
          ? current.start_date_4
          : updateData.start_date_4,
      start_date_5:
        updateData.start_date_5 === undefined
          ? current.start_date_5
          : updateData.start_date_5,
      end_date_1:
        updateData.end_date_1 === undefined
          ? current.end_date_1
          : updateData.end_date_1,
      end_date_2:
        updateData.end_date_2 === undefined
          ? current.end_date_2
          : updateData.end_date_2,
      end_date_3:
        updateData.end_date_3 === undefined
          ? current.end_date_3
          : updateData.end_date_3,
      end_date_4:
        updateData.end_date_4 === undefined
          ? current.end_date_4
          : updateData.end_date_4,
      end_date_5:
        updateData.end_date_5 === undefined
          ? current.end_date_5
          : updateData.end_date_5,
    };

    // Page-specific carousels have exactly three visible slots. Strip hidden
    // legacy home positions even when callers bypass the HTTP DTO.
    for (let slot = slotCount + 1; slot <= 5; slot += 1) {
      delete payload[`image_${slot}`];
      delete payload[`link_${slot}`];
      delete payload[`link_kind_${slot}`];
      delete payload[`enabled_${slot}`];
      delete payload[`start_date_${slot}`];
      delete payload[`end_date_${slot}`];
    }

    const bannerChanges =
      options.activity?.actor?.id &&
      diffActivityRecord(
        Object.fromEntries(
          Object.keys(payload).map((key) => [key, current[key]]),
        ),
        payload,
      );

    try {
      await store.write(payload);
    } catch (error) {
      if (options.deferMediaCleanup) {
        await cleanupMedia(stagedUploads);
      }
      throw error;
    }
    if (options.deferMediaCleanup) {
      await cleanupMedia(replacedMedia);
    }
    if (
      options.activity?.actor?.id &&
      bannerChanges &&
      bannerChanges.length > 0
    ) {
      const { actor, action, entity_type, entity_id, market } =
        options.activity;
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action,
        entity_type,
        entity_id,
        summary: summarizeActivityChanges(bannerChanges),
        metadata: {
          ...(market ? { market } : {}),
          changes: bannerChanges,
        },
      });
    }
    return { message: successMessage };
  }

  private async resolveHomeBannerWriteOptions(market?: string): Promise<{
    slot: HomeBannerSlot;
    identity: Record<string, unknown>;
  }> {
    const parsed = requireAdminCmsMarket(
      market,
      await this.registeredCmsCodes(),
    );
    if (parsed.kind === 'market') {
      return {
        slot: { by: 'market', market: parsed.code },
        identity: { market: parsed.code },
      };
    }
    const namedTh = await this.banners.homeBanner({
      by: 'market',
      market: 'TH',
    });
    if (namedTh) {
      return { slot: { by: 'id', id: namedTh._id }, identity: {} };
    }
    const untagged = await this.banners.homeBanner({ by: 'untagged' });
    if (untagged) {
      return { slot: { by: 'id', id: untagged._id }, identity: {} };
    }
    return { slot: { by: 'untagged' }, identity: {} };
  }

  async updateBannerHome(
    updateData: UpdateBannerHomeDto,
    access: AdminGeoAccess,
    market?: string,
    actor?: AdminActor,
  ) {
    requireAdminGeoAccess(access);
    assertCanMutateGlobal(access);
    const parsed = requireAdminCmsMarket(
      market,
      await this.registeredCmsCodes(),
    );
    // #6860 (Fronk, 21 Nov 2026: "restrict writes after Part 27, reads stay
    // open"): a region saves only its own markets' banners. The save writes
    // the row of the market it names, and no market, an empty one and TH name
    // Thailand's, so a market outside the region's countries is refused with
    // the out-of-scope 403 before any banner is read. Head office saves any
    // market, and a country team was refused above.
    assertInScope(
      [parsed.kind === 'market' ? parsed.code : 'TH'],
      access.countrySet,
    );
    return this.resolveHomeBannerWriteOptions(market).then(
      ({ slot, identity }) => {
        const marketCode =
          typeof identity.market === 'string' ? identity.market : undefined;
        return this.updateBanner(
          updateData,
          {
            read: () => this.banners.homeBanner(slot),
            write: (fields) => this.banners.writeHomeBanner(slot, fields),
          },
          MEDIA_FOLDER.BANNER_HOME,
          'Update banner home success',
          {
            identity,
            activity: actor?.id
              ? {
                  actor,
                  action: 'banner.home.updated',
                  entity_type: 'banner',
                  entity_id: marketCode ?? 'home',
                  market: marketCode,
                }
              : undefined,
          },
        );
      },
    );
  }

  updateAllBrandBanner(
    updateData: UpdateBannerHomeDto,
    access: AdminGeoAccess,
    actor?: AdminActor,
  ) {
    requireAdminGeoAccess(access);
    return this.updateSpecificPageBanner(
      'all-brands',
      updateData,
      access,
      undefined,
      actor,
    );
  }

  async updateSpecificPageBanner(
    targetValue: string,
    updateData: UpdateSpecificPageBannerDto | UpdateBannerHomeDto,
    access: AdminGeoAccess,
    market?: string,
    actor?: AdminActor,
  ) {
    requireAdminGeoAccess(access);
    assertCanMutateGlobal(access);
    const target = requireSpecificPageBannerTarget(targetValue);
    const parsed = requireAdminCmsMarket(
      market,
      await this.registeredCmsCodes(),
    );
    // #6860: as for the home banner, a region saves only its own markets'
    // page banners, before any banner is read. The all-brands page takes no
    // market (`updateAllBrandBanner`), so it saves Thailand's row and needs
    // TH among the region's countries.
    assertInScope(
      [parsed.kind === 'market' ? parsed.code : 'TH'],
      access.countrySet,
    );
    const { slot, identity } = await this.resolveSpecificPageBannerWriteOptions(
      target,
      parsed,
    );
    const marketCode =
      typeof identity.market === 'string' ? identity.market : 'TH';
    return this.updateBanner(
      updateData,
      {
        read: () => this.banners.pageBanner(slot),
        write: (fields) => this.banners.writePageBanner(slot, fields),
        fallback:
          target === 'all-brands'
            ? () => this.banners.legacyAllBrandBanner()
            : undefined,
      },
      MEDIA_FOLDER.BANNER_SPECIFIC_PAGE,
      `Update ${target} specific page banner success`,
      {
        deferMediaCleanup: true,
        identity,
        slotCount: 3,
        activity: actor?.id
          ? {
              actor,
              action: 'banner.page.updated',
              entity_type: 'specific_page_banner',
              entity_id: `${target}:${marketCode}`,
              market: marketCode,
            }
          : undefined,
      },
    );
  }

  private async resolveSpecificPageBannerWriteOptions(
    target: string,
    parsed: AdminCmsMarket,
  ): Promise<{
    slot: PageBannerSlot;
    identity: Record<string, unknown>;
  }> {
    if (parsed.kind === 'market') {
      return {
        slot: { by: 'market', target, market: parsed.code },
        identity: { target, market: parsed.code },
      };
    }
    const namedTh = await this.banners.pageBanner({
      by: 'market',
      target,
      market: 'TH',
    });
    if (namedTh) {
      return { slot: { by: 'id', id: namedTh._id }, identity: { target } };
    }
    const untagged = await this.banners.pageBanner({ by: 'untagged', target });
    if (untagged) {
      return { slot: { by: 'id', id: untagged._id }, identity: { target } };
    }
    return {
      slot: { by: 'untagged', target },
      identity: { target },
    };
  }

  async getBannerHome(market?: string) {
    const registered = await this.registeredCmsCodes();
    requireAdminCmsMarket(market, registered);
    const parsed = parsePublicCountryQuery(
      market === undefined || market.trim() === '' ? undefined : market,
      registered,
    );
    if (parsed.kind === 'empty') {
      return null;
    }
    if (parsed.kind === 'market') {
      return this.banners.homeBanner({ by: 'market', market: parsed.code });
    }
    const namedTh = await this.banners.homeBanner({
      by: 'market',
      market: 'TH',
    });
    if (namedTh) {
      return namedTh;
    }
    return this.banners.homeBanner({ by: 'untagged' });
  }

  async getAllBrandBanner() {
    return this.getSpecificPageBanner('all-brands');
  }

  async getSpecificPageBanner(targetValue: string, market?: string) {
    const target = requireSpecificPageBannerTarget(targetValue);
    const registered = await this.registeredCmsCodes();
    requireAdminCmsMarket(market, registered);
    const parsed = parsePublicCountryQuery(
      market === undefined || market.trim() === '' ? undefined : market,
      registered,
    );
    if (parsed.kind === 'empty') {
      return null;
    }
    if (parsed.kind === 'market') {
      return this.banners.pageBanner({
        by: 'market',
        target,
        market: parsed.code,
      });
    }
    const namedTh = await this.banners.pageBanner({
      by: 'market',
      target,
      market: 'TH',
    });
    if (namedTh) {
      return namedTh;
    }
    const untagged = await this.banners.pageBanner({ by: 'untagged', target });
    if (untagged || target !== 'all-brands') {
      return untagged;
    }
    return this.banners.legacyAllBrandBanner();
  }

  async streamStoredMedia(stored: string) {
    return this.storedMediaService.getReadableStream(
      stored,
      ADMIN_STORED_MEDIA_READ_SCOPE,
    );
  }

  /**
   * The single-ID re-read: the classic Conversions page's "Sync now" and
   * "Re-sync", and page 20's "Read again from the partner".
   *
   * #5211 (founder, 4 Nov 2026): it is limited to the admin's own markets.
   * Head office may ask for any ID, as before, and reads nothing first. A
   * country team or a region lead may ask only for a stored Involve
   * conversion in one of its markets, by the rule the other single-conversion
   * routes use (`assertInScope` on `marketCodesOf`, where a missing market is
   * head office's). An ID not stored yet has no market, so it is head office
   * only. Both refusals are the usual 403 "This record is outside your
   * assigned markets.", so the answer does not say whether another market
   * holds the ID.
   *
   * Then the switch. Both checks come before Involve is called, and a refused
   * request writes nothing.
   */
  async updateConversionDataByConversionId(id: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    if (!isHqCountrySet(access.countrySet)) {
      const stored = await this.storedInvolveMarket(id);
      assertInScope(stored ? marketCodesOf(stored) : [], access.countrySet);
    }
    // #5211 (founder, 2 Nov 2026): one switch stops every partner re-read,
    // this one too, so it is refused before Involve is called.
    assertInvolveReconciliationEnabled();
    return this.jobService.syncConversionByConversionId(id);
  }

  /**
   * The market of the stored Involve conversion an ID names, and nothing
   * else: no member, amount or status. Null when we hold no such row. The ID
   * is trimmed, as the re-read trims it. `conversion_id` is a Number, so only
   * an ID of digits that is a safe integer can name a stored row (the rule of
   * the IDs box's status read); any other ID is null without a read.
   */
  private async storedInvolveMarket(
    id: string,
  ): Promise<{ market?: unknown } | null> {
    const target = String(id ?? '').trim();
    const numericId = Number(target);
    if (!/^\d+$/.test(target) || !Number.isSafeInteger(numericId)) {
      return null;
    }
    return (await this.conversionModel
      .findOne(
        {
          conversion_id: numericId,
          // Involve rows only, as the re-read stores them; legacy Involve
          // rows have no `source`.
          source: { $in: ['involve', null] },
        } as never,
        { market: 1, _id: 0 },
      )
      .lean()
      .exec()) as { market?: unknown } | null;
  }

  async getDeepLinkList(access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    if (isEmptyCountryAssignment(access.countrySet)) return [];
    const memberScope = marketScopeFilter(access.countrySet);
    return this.deeplinkModel.aggregate([
      {
        // offer_id is unique only WITHIN a source; key the join off the
        // deeplink's own source (defaulted to 'involve') so a same-id offer
        // from another network can't be $unwind-joined. For Involve-only data
        // $$src === 'involve' — byte-identical to the previous behaviour.
        $lookup: {
          from: 'offers',
          let: {
            oid: '$offer_id',
            src: { $ifNull: ['$source', 'involve'] },
          },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                    { $eq: ['$offer_id', '$$oid'] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'offer',
        },
      },
      { $unwind: '$offer' },
      {
        // Same shape as the tracking-links list: in-scope members only, and
        // only their email. The bare join returned the raw users document.
        // The $unwind below drops deeplinks whose member is out of scope.
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          pipeline: [
            ...(memberScope ? [{ $match: memberScope }] : []),
            { $project: { email: 1 } },
          ],
          as: 'user',
        },
      },
      { $unwind: '$user' },
    ]);
  }

  /** Return conversions manually created by admins, including legacy quest rewards. */
  async getCreatedConversions(limit = 10, page = 1, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const skip = (page - 1) * limit;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        data: [],
        pagination: {
          page,
          limit,
          total: 0,
          totalPages: 0,
        },
      };
    }
    const query = mergeMarketScope(
      {
        $or: [
          { 'raw.source': 'admin_manual' },
          { offer_name: 'reward_conversion_quest' },
        ],
      },
      access.countrySet,
    );

    const [data, total] = await Promise.all([
      this.conversionModel
        .find(query)
        // `raw` contains the authoring admin's audit identity. The table only
        // needs conversion facts, so keep privileged provenance server-side.
        .select('-raw')
        .sort({ datetime_conversion: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.conversionModel.countDocuments(query),
    ]);

    return {
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /** Saved homepage top-brand config for the admin editor. */
  async getTopBrands(market: string | undefined, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const resolved = this.resolveMerchandisingMarket(market, access);
    if (resolved.kind === 'empty') {
      return {
        order: [],
        orderDesktop: [],
        orderMobile: [],
        brands: [],
        brandsDesktop: [],
        brandsMobile: [],
        items: [],
        maxBrands: MAX_TOP_BRANDS,
      };
    }
    const config = await this.topBrands.topBrandConfig(
      topBrandScopeOf(resolved),
    );
    const brandsDesktop = resolveDeviceBrandEntries(config, 'desktop');
    const brandsMobile = resolveDeviceBrandEntries(config, 'mobile');
    const orderDesktop = brandsDesktop.map((entry) => entry.offerId);
    const orderMobile = brandsMobile.map((entry) => entry.offerId);
    const order = orderDesktop;
    const unionIds = [...new Set([...orderDesktop, ...orderMobile])];

    if (unionIds.length === 0) {
      return {
        order: [],
        orderDesktop: [],
        orderMobile: [],
        brands: [],
        brandsDesktop: [],
        brandsMobile: [],
        items: [],
        maxBrands: MAX_TOP_BRANDS,
      };
    }

    // Lean rows, not documents: the Brand-presentation projection below
    // spreads each offer, and a spread document keeps only `$__`, `$isNew` and
    // `_doc`, which dropped `_id`, `commission_store` and `product_type`, so
    // every label was '' and `items` was empty (#3129).
    const offers = await this.topBrands.listedOffers(unionIds);
    const brandIds = [
      ...new Set(
        offers
          .map((offer) => offer.brand_id)
          .filter((brandId): brandId is NonNullable<typeof brandId> =>
            Boolean(brandId),
          )
          .map(String),
      ),
    ];
    const brands = brandIds.length
      ? await this.topBrands.listedBrands(brandIds)
      : [];
    const brandById = new Map(
      brands.map((brand) => [String(brand._id), brand]),
    );
    const presentedOffers = offers.map((offer) =>
      projectIntegrationWithBrandPresentation(
        ((offer.brand_id ? brandById.get(String(offer.brand_id)) : undefined) ??
          {}) as unknown as Brand,
        offer as unknown as Offer & { _id: string },
      ),
    );
    const offerById = new Map(
      presentedOffers.map((offer) => [String(offer._id), offer]),
    );

    const withLiveCashback = (
      entries: { offerId: string; cashback: string }[],
    ) =>
      entries.map((entry) => {
        const offer = offerById.get(entry.offerId);
        const brandId = offer?.brand_id ? String(offer.brand_id) : undefined;
        return {
          ...entry,
          ...(brandId ? { brandId } : {}),
          cashback: resolveOfferCashbackLabel(offer),
        };
      });

    const liveDesktop = withLiveCashback(brandsDesktop);
    const liveMobile = withLiveCashback(brandsMobile);

    return {
      order,
      orderDesktop,
      orderMobile,
      brands: liveDesktop,
      brandsDesktop: liveDesktop,
      brandsMobile: liveMobile,
      items: unionIds
        .map((offerId) => offerById.get(offerId))
        .filter((offer) => offer != null),
      maxBrands: MAX_TOP_BRANDS,
    };
  }

  /**
   * Save admin-curated top-brands as ordered compatibility Offer identities.
   * Each persisted entry also carries a server-derived Brand identity once an
   * integration is linked, without changing the existing money-path pointer.
   * Legacy `{ brands }` writes the same list to all three fields.
   * Phase 2 `{ brandsDesktop, brandsMobile }` persists independent orders
   * and mirrors desktop into legacy `brands` for older readers.
   * With an actor, the save also records the lists it stores and replaces, for
   * the Platform activity panel (#3960).
   */
  async saveTopBrands(
    input:
      | { offerId: string; cashback: string }[]
      | SaveTopBrandsDto
      | null
      | undefined,
    market: string | undefined,
    access: AdminGeoAccess,
    actor?: AdminActor,
  ) {
    requireAdminGeoAccess(access);
    const body: Partial<SaveTopBrandsDto> = Array.isArray(input)
      ? { brands: input }
      : (input ?? {});
    const hasDeviceLists =
      body.brandsDesktop !== undefined || body.brandsMobile !== undefined;

    if (hasDeviceLists) {
      if (
        (body.brandsDesktop?.length ?? 0) > MAX_TOP_BRANDS ||
        (body.brandsMobile?.length ?? 0) > MAX_TOP_BRANDS
      ) {
        throw new BadRequestException(
          `Top brands is limited to ${MAX_TOP_BRANDS} offers.`,
        );
      }
      const brandsDesktop = normalizeTopBrandEntries(
        body.brandsDesktop ?? body.brands,
      );
      const brandsMobile = normalizeTopBrandEntries(
        body.brandsMobile ?? body.brands,
      );
      await this.assertTopBrandOffersEligible(
        topBrandMemberIds(brandsDesktop, brandsMobile),
        access,
      );
      const [persistedDesktop, persistedMobile] =
        await this.attachCanonicalTopBrandIds(brandsDesktop, brandsMobile);
      const resolved = this.resolveMerchandisingMarket(market, access);
      if (resolved.kind === 'empty') {
        throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
      }
      // #3960: saved-list names are checked before the write so a failed
      // lookup refuses the save. The previous lists come from the atomic
      // write's before-document (#4176 LOW).
      if (actor?.id) {
        await this.assertTopBrandActivityNames(
          persistedDesktop,
          persistedMobile,
        );
      }
      const previousConfig = await this.topBrands.writeTopBrandLists(
        topBrandScopeOf(resolved),
        persistedDesktop,
        persistedMobile,
      );
      await mirrorTopBrandExtraStoreFlags(
        this.offerModel,
        topBrandMemberIds(brandsDesktop, brandsMobile),
      );
      if (actor?.id) {
        const activityLists = await this.topBrandActivityLists(
          previousConfig,
          persistedDesktop,
          persistedMobile,
        );
        await this.adminActivity.append({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'top_brands.saved',
          entity_type: 'top_brands',
          summary: 'Saved top brands',
          metadata: {
            ...activityGeoMetadata(
              resolved.kind === 'market' ? [resolved.market] : [],
              access,
            ),
            ...activityLists,
          },
        });
      }
      return {
        success: true,
        brands: persistedDesktop,
        brandsDesktop: persistedDesktop,
        brandsMobile: persistedMobile,
      };
    }

    const normalizedBrands = normalizeTopBrandEntries(body.brands);
    if ((body.brands?.length ?? 0) > MAX_TOP_BRANDS) {
      throw new BadRequestException(
        `Top brands is limited to ${MAX_TOP_BRANDS} offers.`,
      );
    }
    await this.assertTopBrandOffersEligible(
      topBrandMemberIds(normalizedBrands, normalizedBrands),
      access,
    );
    const [persistedBrands] =
      await this.attachCanonicalTopBrandIds(normalizedBrands);
    const resolved = this.resolveMerchandisingMarket(market, access);
    if (resolved.kind === 'empty') {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }

    if (actor?.id) {
      await this.assertTopBrandActivityNames(persistedBrands, persistedBrands);
    }
    const previousConfig = await this.topBrands.writeTopBrandLists(
      topBrandScopeOf(resolved),
      persistedBrands,
      persistedBrands,
    );
    await mirrorTopBrandExtraStoreFlags(
      this.offerModel,
      topBrandMemberIds(normalizedBrands, normalizedBrands),
    );
    if (actor?.id) {
      const activityLists = await this.topBrandActivityLists(
        previousConfig,
        persistedBrands,
        persistedBrands,
      );
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'top_brands.saved',
        entity_type: 'top_brands',
        summary: 'Saved top brands',
        metadata: {
          ...activityGeoMetadata(
            resolved.kind === 'market' ? [resolved.market] : [],
            access,
          ),
          ...activityLists,
        },
      });
    }
    return {
      success: true,
      brands: persistedBrands,
      brandsDesktop: persistedBrands,
      brandsMobile: persistedBrands,
    };
  }

  /**
   * Admin read for the curated homepage rails ("Trending Brands", "Travel
   * Deals are Here!", "Makeup Must Have!"). Mirrors {@link getTopBrands}: each
   * rail's device lists are returned with live-recomputed cashback, and a
   * shared `items` offer catalog lets the panel render brand names/logos.
   */
  async getLandingRails(market: string | undefined, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const resolved = this.resolveMerchandisingMarket(market, access);
    if (resolved.kind === 'empty') {
      return {
        rails: [],
        items: [],
        maxRails: MAX_LANDING_RAILS,
        maxBrands: MAX_LANDING_RAIL_BRANDS,
      };
    }
    const rails = sortLandingRails(
      await this.curatedLists.landingRails(railScopeOf(resolved)),
    );

    const unionIds = [
      ...new Set(
        rails.flatMap((rail) => [
          ...resolveDeviceBrandEntries(rail, 'desktop').map((e) => e.offerId),
          ...resolveDeviceBrandEntries(rail, 'mobile').map((e) => e.offerId),
        ]),
      ),
    ];

    const offers =
      unionIds.length === 0 ? [] : await this.curatedLists.railOffers(unionIds);
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer]),
    );

    const withLiveCashback = (
      entries: { offerId: string; cashback: string }[],
    ) =>
      entries.map((entry) => ({
        offerId: entry.offerId,
        cashback: resolveOfferCashbackLabel(offerById.get(entry.offerId)),
      }));

    return {
      rails: rails.map((rail, index) => {
        const meta = normalizeLandingRailMeta(rail, index);
        const brandsDesktop = withLiveCashback(
          resolveDeviceBrandEntries(rail, 'desktop'),
        );
        const brandsMobile = withLiveCashback(
          resolveDeviceBrandEntries(rail, 'mobile'),
        );
        return {
          railId: meta.railId,
          title: meta.title,
          emoji: meta.emoji,
          link: meta.link,
          cardVariant: meta.cardVariant,
          position: meta.position,
          enabled: meta.enabled,
          orderDesktop: brandsDesktop.map((b) => b.offerId),
          orderMobile: brandsMobile.map((b) => b.offerId),
          brandsDesktop,
          brandsMobile,
        };
      }),
      items: unionIds
        .map((offerId) => offerById.get(offerId))
        .filter((offer) => offer != null),
      maxRails: MAX_LANDING_RAILS,
      maxBrands: MAX_LANDING_RAIL_BRANDS,
    };
  }

  /**
   * Save the full set of curated homepage rails. Replace-set semantics: the
   * admin panel always sends the complete list, so rails whose `railId` is no
   * longer present are removed, and the remaining rails are upserted by
   * `railId`. Each rail's curated offers are validated for eligibility exactly
   * like Top brands. Cashback is never trusted from the client.
   */
  async saveLandingRails(
    input: SaveLandingRailsDto | null | undefined,
    market: string | undefined,
    access: AdminGeoAccess,
    actor?: AdminActor,
  ) {
    requireAdminGeoAccess(access);
    const resolved = this.resolveMerchandisingMarket(market, access);
    if (resolved.kind === 'empty') {
      throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
    }
    const rails = normalizeLandingRailsForSave(input?.rails);

    for (const rail of rails) {
      if (
        rail.brandsDesktop.length > MAX_LANDING_RAIL_BRANDS ||
        rail.brandsMobile.length > MAX_LANDING_RAIL_BRANDS
      ) {
        throw new BadRequestException(
          `Each landing rail is limited to ${MAX_LANDING_RAIL_BRANDS} offers.`,
        );
      }
    }

    await this.assertTopBrandOffersEligible(
      landingRailMemberIds(rails),
      access,
    );

    const keepRailIds = rails.map((rail) => rail.railId);
    const scope = railScopeOf(resolved);
    // Remove rails the admin dropped from the list (replace-set semantics).
    // Country / explicit-market writes must not delete HQ rails that share
    // a railId — identity is `{ railId, market }`.
    await this.curatedLists.removeLandingRailsExcept(scope, keepRailIds);

    for (const rail of rails) {
      // A store refusal of a second rail of one id and market is the port's
      // `'duplicate'`; any other failure rejects, as it always did.
      const written = await this.curatedLists.writeLandingRail(scope, rail);
      if (written === 'duplicate') {
        throw new BadRequestException(
          'A landing rail with this id already exists in this market.',
        );
      }
    }

    if (actor?.id) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'landing_rails.saved',
        entity_type: 'landing_rails',
        summary: 'Saved landing rails',
        metadata: activityGeoMetadata(
          resolved.kind === 'market' ? [resolved.market] : [],
          access,
        ),
      });
    }
    return { success: true, rails };
  }

  /**
   * Add or remove one ISO-2 on `countries_iso` without cloning the offer.
   * Tracking links stay on the existing document.
   */
  async patchOfferCountryMembership(
    id: string,
    input: { market: string; op: 'add' | 'remove' },
    access: AdminGeoAccess,
  ): Promise<{ countries_iso: string[] }> {
    requireAdminGeoAccess(access);
    const market = parseIso2(input.market);
    if (!market) {
      throw new BadRequestException(
        'market must be TH or a registered country',
      );
    }
    await this.countries.assertRegistered(market);
    assertInScope([market], access.countrySet);

    // An id that is not one is refused (400) before any read, as before.
    requireObjectId(id);
    const existing = await this.offerReview.offerMarkets(id);
    if (!existing) {
      throw new HttpException('Offer not found', 404);
    }
    assertOfferWritable(tokensFromOffer(existing), access);

    const saved = await this.offerReview.changeOfferMarket(id, {
      op: input.op,
      market,
    });
    const countries_iso = Array.isArray(saved?.countries_iso)
      ? saved.countries_iso.filter(
          (code): code is string => typeof code === 'string',
        )
      : [];
    return { countries_iso };
  }

  /**
   * Approve an offer for display on the customer app. Clears any prior
   * rejection reason so an un-reject / re-approve cycle leaves a clean record.
   *
   * #3112: approval needs "Partner allows cashback" answered, either already
   * on the row or sent with this approval (saved in the same write). A sent
   * answer is saved only while the row is unanswered; a different stored
   * Yes/No answers 409 and nothing is written, because changing it is a brand
   * page (Super Admin) edit, not an approver's (review M1).
   */
  async approveOffer(
    offerId: string,
    adminId: string,
    access: AdminGeoAccess,
    options: { cashbackAllowed?: boolean } = {},
  ) {
    requireAdminGeoAccess(access);
    if (!Types.ObjectId.isValid(offerId)) {
      throw new HttpException('Invalid offer id', 400);
    }
    const existing = await this.offerReview.offerToReview(offerId);
    if (!existing) {
      throw new HttpException('Offer not found', 404);
    }
    assertOfferWritable(tokensFromOffer(existing), access);
    const existingPartnerName =
      typeof (existing as { partner_display_name?: unknown })
        .partner_display_name === 'string'
        ? (
            existing as { partner_display_name: string }
          ).partner_display_name.trim()
        : '';
    const answer = cashbackAllowedAnswerToSave(
      existing.cashback_allowed,
      options.cashbackAllowed,
    );
    assertCashbackAllowedAnswered(answer ?? existing.cashback_allowed);
    // #3112 S4: approving a row that is waiting for review (or rejected) and
    // switched on puts it live, so it needs a member rate. "Approve only" on
    // an Off row does not; its switch-on is checked when it happens. A row
    // that is already live is never blocked.
    const waitingForReview =
      existing.status === 'pending_review' || existing.status === 'rejected';
    if (waitingForReview && existing.disabled !== true) {
      // #3808: an AccessTrade link cannot go live on a non-AccessTrade row.
      assertGoLiveLinkCarriesMemberTag(existing);
      assertMemberRateForGoLive(existing);
      // #3130 slice D: and a rules record that allows cashback.
      await this.programmeRules.assertGoLiveAllowed(offerId);
    }
    // Saving the answer writes only a row that is still unanswered (the port
    // waits on it), so an answer stored meanwhile wins: null, then the 409.
    const updated = await this.offerReview.approveOffer(offerId, {
      reviewed_by: adminId,
      reviewed_at: new Date(),
      ...(existingPartnerName && !existing.offer_name
        ? { offer_name: existingPartnerName }
        : {}),
      ...(existingPartnerName && !existing.offer_name_display
        ? { offer_name_display: existingPartnerName }
        : {}),
      ...(answer !== undefined ? { cashback_allowed: answer } : {}),
    });
    if (!updated) {
      if (answer !== undefined) throw cashbackAllowedAlreadyAnsweredConflict();
      throw new HttpException('Offer not found', 404);
    }
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: adminId,
      actor_label: adminId,
      action: 'offer.approved',
      entity_type: 'offer',
      entity_id: offerId,
      summary: 'Approved offer',
      metadata: {
        ...activityGeoMetadata(tokensFromOffer(existing), access),
        ...(answer !== undefined ? { cashback_allowed: answer } : {}),
      },
    });
    return updated;
  }

  /**
   * #3112 S4: Fee Structure's `system` percent for the member-rate rule (the
   * fee payouts take), with the 30% fallback, so members get 70% by default.
   */
  private async memberRateFeePercent(): Promise<number> {
    const fee = await this.offerReview.feeStructure();
    return resolveMemberRateFeePercent(fee?.system);
  }

  /**
   * #3112 S4: flags a saved member rate above partner x (1 - fee), cut to 2
   * decimals, in the admin activity log with who saved it, the fee, the
   * ceiling and each value above it. It reads the row as saved, and is
   * appended after the write, as offer.approved is; a failed append is not
   * swallowed. It never blocks: a raise is refused earlier, and only while
   * the #4939 switch is `1` (`checkMemberRateCeilingForSave`).
   */
  private async flagMemberRateAbovePartner(
    id: string,
    saved: unknown,
    feePercent: number,
    actor: AdminActor,
    access: AdminGeoAccess,
    /** #4939: the save went through only because the refusal is at `dry-run`. */
    wouldRefuse = false,
  ): Promise<void> {
    const row = (
      saved && typeof (saved as { toObject?: unknown }).toObject === 'function'
        ? (saved as { toObject: () => unknown }).toObject()
        : saved
    ) as MemberRateFlagRow & { _id?: unknown };
    // Copy: the saved document is what updateOffer returns. Attaching shops
    // must not add them to that response or rewrite a stored rate.
    const check = memberRateCheck(
      {
        ...row,
        xtra_shops: await this.xtraShopsForOffer(row._id),
      },
      feePercent,
    );
    if (!check.above_partner) return;
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'offer.member_rate.above_partner',
      entity_type: 'offer',
      entity_id: id,
      summary: `Saved a member rate above partner x ${check.member_share_percent}% (${check.status})`,
      metadata: {
        ...activityGeoMetadata(tokensFromOffer(row), access),
        fee_percent: check.fee_percent,
        status: check.status,
        percent_ceiling: check.percent_ceiling,
        amount_ceilings: check.amount_ceilings,
        findings: check.findings
          .filter((finding) => finding.ceiling !== null)
          .map(({ field, member, ceiling }) => ({ field, member, ceiling })),
        ...(wouldRefuse ? { would_refuse: true } : {}),
      },
    });
  }

  /**
   * #4939: compares the stored rates with the rates this save leaves, by the
   * shared rule (`enforceMemberRateCeiling`), before anything is written.
   * Throws 409 `MEMBER_RATE_ABOVE_PARTNER` at `1`; returns true at `dry-run`
   * when the save would be refused. The after-row is built as the write
   * builds it (updateOfferLegacy / updateOfferWithIntegrity). A missing row
   * is left to the write's not-found answer.
   */
  private async checkMemberRateCeilingForSave(
    id: string,
    updateData: AdminOfferUpdateData,
    feePercent: number,
    mode: MemberRateRefuseMode,
  ): Promise<boolean> {
    const stored = storedOffer(
      await this.offerSave.programmeMemberRates(requireObjectIdHex(id)),
    );
    if (!stored) return false;
    return enforceMemberRateCeiling({
      mode,
      before: stored,
      after: {
        ...stored,
        commission_store:
          updateData.commission_store ?? stored.commission_store,
        ...(updateData.product_type !== undefined
          ? {
              product_type: coerceProductTypeForPersist(
                updateData.product_type,
              ),
            }
          : {}),
        ...(updateData.upsize_special_commission !== undefined
          ? { upsize_special_commission: updateData.upsize_special_commission }
          : {}),
        ...(updateData.upsize_product_types !== undefined
          ? {
              upsize_product_types: coerceProductTypeForPersist(
                updateData.upsize_product_types,
              ),
            }
          : {}),
      },
      feePercent,
      offerId: id,
      path: 'update-offer',
    });
  }

  /**
   * #3112 S4: the member-rate check for one programme, read only: the partner
   * ceiling at Fee Structure's fee, whether it has a member rate, and each
   * value above the ceiling. The brand page shows it as a warning.
   */
  async getOfferMemberRateCheck(
    offerId: string,
    access: AdminGeoAccess,
  ): Promise<MemberRateCheck & { refuses_above: boolean }> {
    requireAdminGeoAccess(access);
    // An id that is not one is refused (400) before any read, as before.
    requireObjectId(offerId);
    const offer = await this.offerReview.memberRateOffer(offerId);
    if (!offer) throw new NotFoundException('Offer not found');
    assertOfferReadable(tokensFromOffer(offer), access.countrySet);
    const check = memberRateCheck(
      {
        ...offer,
        xtra_shops: await this.xtraShopsForOffer(offer._id),
      },
      await this.memberRateFeePercent(),
    );
    return {
      ...check,
      // #4939, #5176: the brand page says new saves above the limit are
      // refused only on a row whose saves the switch refuses.
      refuses_above: refusesAboveLimit(
        memberRateRefuseMode(),
        offer,
        check.findings,
      ),
    };
  }

  /**
   * #3129 item 4. Active Xtra shops linked to this offer. Read only. No id,
   * or a port with no Xtra shop store (an adapter built without the model,
   * as a spec builds it), means no shops to flag. The id is a read row's
   * `_id`, which crosses the port as its text.
   */
  private async xtraShopsForOffer(offerId: unknown): Promise<unknown[]> {
    if (offerId == null || offerId === '') return [];
    return this.offerReview.activeXtraShops(String(offerId));
  }

  /**
   * #3106: one brand's terms history for the brand page, newest first: each
   * save that moved its Max cap or member rate, when it took effect, the
   * values before and after, and who saved it. Country scoped like the
   * member-rate check above; reads only the offer fields the scope check,
   * the join key and the offer's `_id` (the versions' `offer_ref`) need.
   * Read only.
   */
  async getOfferTermsHistory(id: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    // An id that is not one is refused (400) before any read, as before.
    requireObjectId(id);
    const offer = await this.offerReview.termsHistoryOffer(id);
    if (!offer) throw new NotFoundException('Offer not found');
    assertOfferReadable(tokensFromOffer(offer), access.countrySet);
    // `undefined`: a port with no terms history store (an adapter built
    // without the model) read nothing, as the service without it did.
    const history = await listOfferTermsHistory(this.offerReview, offer);
    if (!history) {
      throw new ServiceUnavailableException(
        'The brand terms history is not available.',
      );
    }
    return history;
  }

  /** Reject an offer. Reason is required for audit and is surfaced on the detail view. */
  async rejectOffer(
    offerId: string,
    adminId: string,
    reason: string,
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    if (!Types.ObjectId.isValid(offerId)) {
      throw new HttpException('Invalid offer id', 400);
    }
    const trimmed = reason?.trim();
    if (!trimmed) {
      throw new HttpException('Rejection reason is required', 400);
    }
    const existing = await this.offerReview.offerToReview(offerId);
    if (!existing) {
      throw new HttpException('Offer not found', 404);
    }
    assertOfferWritable(tokensFromOffer(existing), access);
    const updated = await this.offerReview.rejectOffer(offerId, {
      reviewed_by: adminId,
      reviewed_at: new Date(),
      rejection_reason: trimmed,
    });
    if (!updated) {
      throw new HttpException('Offer not found', 404);
    }
    await syncOfferTopBrandMembership(this.topBrandConfigModel, offerId, false);
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: adminId,
      actor_label: adminId,
      action: 'offer.rejected',
      entity_type: 'offer',
      entity_id: offerId,
      summary: 'Rejected offer',
      metadata: activityGeoMetadata(tokensFromOffer(existing), access),
    });
    return updated;
  }

  private buildConversionListFilter(
    search?: string,
    key?: string,
    status?: string,
    market?: string,
  ): Record<string, unknown> {
    const filter: Record<string, unknown> = {};
    // #1890 — launch-market scope on the denormalised `conversions.market`.
    const marketFilter = parseMarketListFilter(market);
    if (marketFilter) {
      filter.market = marketListFilterMatch(marketFilter);
    }
    if (search && key) {
      const searchKey = requireOneOf(
        key,
        [
          'aff_sub1',
          'conversion_id',
          'adv_sub1',
          'adv_sub2',
          'adv_sub3',
          'adv_sub4',
        ] as const,
        'search key',
      );
      if (searchKey === 'conversion_id') {
        // #3053: ids are stored as numbers (legacy rows may hold text), and
        // this filter feeds an uncast aggregation `$match`.
        filter.conversion_id = mongoNumberOrTextIn(
          requireTrimmedString(search, 200, 'conversion id'),
        );
      } else {
        filter.$or = [
          {
            [searchKey]: mongoCaseInsensitiveRegex(search),
          },
        ];
      }
    }
    if (status) {
      // Fold the requested status to canonical, then match every stored
      // spelling of it: asking for "approved" must also return legacy `paid`
      // rows, otherwise an admin cannot find them at all once the `paid`
      // dropdown option goes away.
      //
      // Anchored on purpose — `mongoCaseInsensitiveRegex` is UNANCHORED, so a
      // bare status regex substring-matches (a search for "approved" would
      // also hit a hypothetical "unapproved"). Keep case-insensitivity, drop
      // the substring behaviour.
      const canonical = normalizeConversionStatus(status);
      filter.conversion_status =
        canonical === 'approved'
          ? // Tolerant on purpose: this is a paginated operator filter, not a
            // hot p95 read, and its whole point is that an admin can still find
            // legacy 'Paid' / '  PAID  ' rows before the backfill normalises
            // them. The exact matcher is for unscoped high-volume reads.
            anomalousApprovedConversionStatusMongoMatch()
          : {
              // Same shape for every other status: `\s*` mirrors the `.trim()`
              // in canonicalConversionStatus, so a padded '  pending  ' row is
              // still reachable from the filter that claims to list it.
              $in: [
                new RegExp(`^\\s*${escapeRegexLiteral(canonical)}\\s*$`, 'i'),
              ],
            };
    }
    return mongoFilter(filter);
  }

  private isMulterUploadFile(value: unknown): value is Express.Multer.File {
    if (value == null || typeof value !== 'object') {
      return false;
    }
    return 'buffer' in value || 'path' in value;
  }

  /**
   * Release one reviewable quarantine after operator review (#1874): a
   * missing click record, or a SEC-9 postback-trust hold.
   *
   * AUTHORITY. Gated at `approver`, not `superadmin`, matching the reasoning
   * the manual-conversion route states for itself: minting value from nothing
   * is a strictly larger authority than moving an existing row between states.
   * This moves an existing row, exactly like withdrawal approval, which is
   * also `approver`.
   *
   * The mechanism, its ten refusals, and why a replay cannot work all live in
   * `ConversionIngestService.releaseQuarantinedAttribution`. This method owns
   * only the operator-facing part: who did it, and the audit row that commits
   * with the release.
   *
   * The audit is REQUIRED, not best-effort. `appendRequired` runs inside the
   * lifecycle transaction, so a release that cannot be attributed to a named
   * reviewer does not commit at all. Money moving on operator judgement
   * without a name attached is the failure this prevents.
   *
   * CLICK PROOF (#5185, founder decision 7 Nov 2026). Before it releases, it
   * reads the row's click-proof shop the way the held preview does
   * (`clickProofReadable`). When that read fails for a row that names a
   * member, it refuses as `click_proof_unread`, writes the refusal to
   * Platform activity and releases nothing. The held decide, whose preview
   * already read the proof (and refuses on its own when it could not), says
   * so with `clickProofReadByPreview` and is not read twice.
   */
  async releaseQuarantinedConversion(
    input: { conversion_id: string; note?: string },
    actor: { id: string; label: string },
    access: AdminGeoAccess,
    /**
     * Extra audit fields from the Held-conversions screen (#2889): the
     * operation id and the before/after it previewed. Additive only — the
     * release itself is unchanged.
     */
    auditExtra?: Record<string, unknown>,
    options: { clickProofReadByPreview?: boolean } = {},
  ) {
    requireAdminGeoAccess(access);
    const conversionId = String(input.conversion_id ?? '').trim();
    if (!conversionId) {
      throw new BadRequestException('conversion_id is required.');
    }
    const existing = await this.conversionModel
      .findOne({ conversion_id: conversionId } as never)
      .lean()
      .exec();
    if (existing) {
      assertInScope(marketCodesOf(existing), access.countrySet);
    }
    const note = input.note?.trim();
    // SEC-9: more than one kind of hold is releasable, so the audit names it.
    const storedReason = (existing as { flag_reason?: unknown } | null)
      ?.flag_reason;
    const heldFor =
      typeof storedReason === 'string' && storedReason
        ? storedReason
        : 'unknown';

    const activity = {
      actor_type: 'admin' as const,
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'conversion.quarantine_release',
      entity_type: 'conversion',
      entity_id: conversionId,
      summary: `Released ${heldFor} quarantine on conversion ${conversionId}`,
      metadata: {
        ...(auditExtra ?? {}),
        conversion_id: conversionId,
        flag_reason: heldFor,
        ...(note ? { note } : {}),
      },
    };

    const result = await this.conversionIngest.releaseQuarantinedAttribution(
      conversionId,
      {
        reviewedBy: actor.label || actor.id,
        note,
        afterApplyInTransaction: (session) =>
          this.adminActivity.appendRequired(activity, session),
        ...(options.clickProofReadByPreview === true
          ? {}
          : { clickProofReadable: (row) => this.clickProofReadable(row) }),
      },
    );

    if (result.released === true) {
      return {
        released: true,
        conversion_id: result.conversion_id,
        restored_status: result.restored_status,
      };
    }

    // Refusals are reported, never thrown as 500s: each one is a legitimate
    // answer about this row, and an operator working a backlog needs to know
    // WHICH refusal applies. `original_status_not_releasable` in particular
    // means the network had already rejected the conversion — releasing it
    // would resurrect a rejected row into a payable state.
    if (result.reason === 'not_found') {
      throw new NotFoundException('That conversion does not exist.');
    }
    // #5185: the refusal is in Platform activity, as the held decide's is
    // (`conversion.quarantine_release_refused`). Nothing else was written.
    if (result.reason === 'click_proof_unread') {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'conversion.quarantine_release_refused',
        entity_type: 'conversion',
        entity_id: conversionId,
        summary: `Release refused for held conversion ${conversionId}: click_proof_unread`,
        metadata: {
          ...(auditExtra ?? {}),
          conversion_id: conversionId,
          flag_reason: heldFor,
          refusal: 'click_proof_unread',
          ...(note ? { note } : {}),
        },
      });
    }
    return {
      released: false,
      reason: result.reason,
      ...(result.restored_status
        ? { original_status: result.restored_status }
        : {}),
    };
  }

  /**
   * #5185 (founder decision, 7 Nov 2026): whether the click proof of the row
   * about to be released can be read, read as the held preview reads it: the
   * member the row names (`heldMemberId`) and its shop (`heldShopTarget`,
   * `readHeldShop`). A row that names no member, or no offer, has no proof
   * to read. A failed read logs the preview's line, by conversion id only
   * (the member stays out of the log).
   */
  private async clickProofReadable(
    row: Record<string, unknown>,
  ): Promise<boolean> {
    const memberId = heldMemberId(row);
    const target = memberId === null ? null : heldShopTarget(row, memberId);
    if (target === null) return true;
    try {
      await readHeldShop(this.conversionIngest, target);
      return true;
    } catch (error) {
      this.logger.warn(
        `held_click_proof_read_failed conversion_id=${String(row.conversion_id ?? '')} rows=1 error=${logErrorText(error)}`,
      );
      return false;
    }
  }

  /**
   * Record a manual conversion, authored by an admin.
   *
   * FROZEN (#3114 S1, owner decision 2 Oct 2026): orders come only from
   * partner records. POST /admin/add-conversion now answers 410
   * ADD_CONVERSION_FROZEN without calling this, and nothing else may call it
   * (`add-conversion-frozen.http.spec.ts` sweeps for callers). It is kept,
   * with its tests, so unfreezing is a revert rather than a rewrite.
   *
   * REPLACES A MOCK. The web /conversion/add posted to a Next.js route that
   * fabricated a response and told the operator "Conversion added
   * successfully." while creating nothing. This is the real write.
   *
   * Everything here routes through ConversionIngestService.upsertConversion
   * with `adapter: 'admin'` — the sanctioned admin path, already used by the
   * status-remediation sweep. It must NEVER become a direct conversionModel
   * write: the legacy createConversionReward does that and bypasses the
   * lifecycle journal, quest outbox, dedup fences and money-authoritative
   * analytics entirely.
   *
   * FOUR SAFETY DECISIONS, EACH ANSWERING A REAL FAILURE
   *
   * 1. Status is forced to `pending`. An `approved` conversion is immediately
   *    withdrawable — checkWithdraw computes balance as an aggregation over
   *    approved rows, so writing one IS the credit. This endpoint exposes no
   *    approval action; provider resynchronization is not misrepresented as one.
   * 2. Identity is server-derived and NAMESPACED from the normalized order id:
   *    provider_conversion_id = `admin-order:<sha256>`. The conversion_id index
   *    is non-unique after the provider-identity migration, and
   *    canonicalConversionAddress falls back to conversion_id when
   *    provider_conversion_id is absent — so an un-namespaced admin row could
   *    merge into, or overwrite, a real member's Involve conversion. A stable
   *    identity also makes concurrent admin submissions converge atomically.
   * 3. The order id is REQUIRED and deduped. If Involve later postbacks the
   *    same order, the two rows carry different conversion_ids and nothing
   *    else would catch it: the member gets paid twice, in cashback AND in
   *    legacy points. The pre-check catches rows already present; the stable
   *    admin identity closes the concurrent-admin race. Provider reconciliation
   *    must still surface an existing manual order during later operations.
   * 4. offer_name and merchant_id come from the offers catalogue, never from
   *    the operator. `reward_conversion_quest` is a reserved sentinel that
   *    changes fee maths and excludes the row from the legacy point writer.
   */
  async addManualConversion(
    input: {
      offer_id: number;
      user: string;
      sale_amount: number;
      payout: number;
      currency?: string;
      order_id: string;
      remark?: string;
    },
    actor: { id: string; label: string },
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    if (!isConversionMerchantOrderClaimsReady()) {
      throw new ServiceUnavailableException(
        'Manual conversion intake is disabled until normalized merchant-order claims are audited and backfilled.',
      );
    }
    assertMintingIsHq(access);
    // Unicode-normalise before deriving identity. Two visually identical order
    // ids must not become two payable rows merely because one caller used a
    // compatibility character; case is preserved because merchant ids may be
    // case-sensitive.
    const orderId = input.order_id.normalize('NFKC').trim();
    if (!orderId) {
      throw new BadRequestException('An order id is required.');
    }
    for (const [label, amount] of [
      ['sale amount', input.sale_amount],
      ['payout', input.payout],
    ] as const) {
      if (!isBoundedAdminMoneyAmount(amount, { allowZero: true })) {
        throw new BadRequestException(
          `${label} must be a finite non-negative amount with at most 6 decimal places.`,
        );
      }
    }

    const user = await this.userModel.findById(input.user).lean();
    if (!user) {
      throw new BadRequestException('That member does not exist.');
    }

    // Manual conversion ingestion currently uses the Involve projection and
    // provider account contract. Offer ids are unique only within a source,
    // so never let a same-number Optimise/AccessTrade/manual row be selected
    // nondeterministically and then mislabeled as Involve.
    let offer = await this.offerModel
      .findOne({ source: 'involve', offer_id: input.offer_id })
      .select('offer_name merchant_id currency')
      .lean();
    if (!offer) {
      // The Involve source backfill is not confirmed in every environment.
      // Explicit source wins; a missing-source legacy row is only a fallback,
      // matching the live conversion-ingest catalogue contract.
      offer = await this.offerModel
        .findOne({
          source: { $exists: false },
          offer_id: input.offer_id,
        })
        .select('offer_name merchant_id currency')
        .lean();
    }
    if (!offer) {
      throw new BadRequestException('That offer does not exist.');
    }

    const merchantId = Number(offer.merchant_id);
    if (!Number.isSafeInteger(merchantId) || merchantId <= 0) {
      throw new BadRequestException(
        'That offer has no merchant identity, so its order cannot be deduplicated safely.',
      );
    }
    const offerCurrency = String(offer.currency ?? '')
      .trim()
      .toUpperCase();
    if (!/^[A-Z]{3}$/.test(offerCurrency)) {
      throw new BadRequestException(
        'That offer has no valid catalogue currency, so its payout cannot be recorded safely.',
      );
    }
    const requestedCurrency = input.currency?.trim().toUpperCase();
    if (requestedCurrency && requestedCurrency !== offerCurrency) {
      throw new BadRequestException(
        `Currency must match the offer catalogue (${offerCurrency}).`,
      );
    }

    // A merchant order is scoped by merchant: different merchants commonly
    // reuse short order sequences. The lifecycle's durable order claim closes
    // the concurrent/manual-first race after this legacy-row pre-check.
    const existing = await this.conversionModel
      .findOne({ merchant_id: merchantId, adv_sub2: orderId })
      .select('_id conversion_id conversion_status')
      .lean();
    if (existing) {
      throw new ConflictException({
        message:
          'A conversion already exists for that order id. Recording another ' +
          'would pay the member twice.',
        conversion_id: (existing as { conversion_id?: unknown }).conversion_id,
        conversion_status: (existing as { conversion_status?: unknown })
          .conversion_status,
      });
    }

    // The provider tuple already has a controlled unique index. Deriving its
    // id from the normalised merchant order turns concurrent requests into one
    // atomic upsert instead of relying on the read-before-write check above.
    // Hashing avoids exposing the merchant order in index diagnostics.
    const orderIdentityDigest = createHash('sha256')
      // Order sequences are merchant-local. Including the catalogue merchant
      // keeps the provider tuple aligned with the lifecycle order-claim scope.
      .update(`v1\0${merchantId}\0${orderId}`)
      .digest('hex');
    const providerConversionId = `admin-order:${orderIdentityDigest}`;
    const manualEffectHash = createHash('sha256')
      .update(
        JSON.stringify({
          version: 1,
          merchant_id: merchantId,
          order_id: orderId,
          offer_id: input.offer_id,
          user_id: String(user._id),
          sale_amount: input.sale_amount,
          payout: input.payout,
          currency: offerCurrency,
        }),
      )
      .digest('hex');
    // The legacy lifecycle path still addresses Involve rows by numeric
    // conversion_id. A timestamp can collide with another concurrent manual
    // request (or a provider id), so give admin rows a stable negative numeric
    // namespace as well. Thirteen hex digits stay exactly representable in JS.
    const conversionId = -Math.max(
      1,
      Number.parseInt(orderIdentityDigest.slice(0, 13), 16),
    );
    const payload = {
      conversion_id: conversionId,
      // Namespaced so this row can never share canonical identity with a real
      // Involve conversion.
      provider_conversion_id: providerConversionId,
      provider_account: 'default',
      // `source` stays 'involve': the schema enum has no 'admin' member, and
      // createConversionReward sets it the same way. The admin authorship is
      // recorded in `raw` and in the activity log, not by inventing an enum
      // value the read models do not understand.
      source: 'involve',
      offer_id: input.offer_id,
      offer_name: offer.offer_name,
      merchant_id: merchantId,
      aff_sub1: affSub1ForUserId(String(user._id)),
      adv_sub2: orderId,
      sale_amount: input.sale_amount,
      payout: input.payout,
      base_payout: input.payout,
      bonus_payout: 0,
      currency: offerCurrency,
      // Always pending. See the header.
      conversion_status: 'pending',
      datetime_conversion: new Date(),
      affiliate_remarks: input.remark?.trim() ?? '',
      raw: {
        source: 'admin_manual',
        admin_actor_id: actor.id,
        admin_actor_label: actor.label,
        remark: input.remark?.trim() ?? '',
      },
      admin_manual_effect_hash: manualEffectHash,
    };

    const activity = {
      actor_type: 'admin' as const,
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'conversion.create',
      entity_type: 'conversion',
      entity_id: providerConversionId,
      summary: `Recorded a manual ${payload.currency} ${input.payout} conversion for order ${orderId}`,
      metadata: {
        offer_id: input.offer_id,
        offer_name: offer.offer_name,
        user_id: String(user._id),
        sale_amount: input.sale_amount,
        payout: input.payout,
        order_id: orderId,
      },
    };

    const outcome = await this.conversionIngest.upsertConversion(payload, {
      adapter: 'admin',
      authoritative: true,
      afterApplyInTransaction: (session) =>
        this.adminActivity.appendRequired(activity, session),
    });
    if (!outcome) {
      throw new ServiceUnavailableException(
        'The conversion could not be recorded. Nothing was created.',
      );
    }
    if (
      typeof outcome === 'object' &&
      outcome !== null &&
      (outcome as Record<string, unknown>).conversion_status === 'quarantined'
    ) {
      // A concurrent request won the deterministic provider identity with
      // different immutable money facts. Never report the losing payload as
      // created; the lifecycle journal has quarantined it for review.
      throw new ConflictException(
        'That order was recorded concurrently with different conversion details.',
      );
    }

    return {
      provider_conversion_id: providerConversionId,
      conversion_id: payload.conversion_id,
      conversion_status: payload.conversion_status,
      offer_name: offer.offer_name,
    };
  }
}
