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
import { WITHDRAW_FAILURE_REASON } from 'src/withdraw/withdraw-analytics';
import { assertWithdrawalSettlementsEnabled } from 'src/withdraw/withdraw-gate';
import { ADMIN_STORED_MEDIA_READ_SCOPE } from './admin-stored-media-read-scope';
import { CreateAdminDto } from './dto/create-admin.dto';
import {
  ProductTypeDto,
  ADMIN_ASSIGNABLE_ROLES,
  UpdateAdminDto,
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
import { ClientSession, Connection, Model, Types } from 'mongoose';
import {
  Withdraw,
  type WithdrawDocument,
} from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawFeeCoupon } from 'src/withdraw/schemas/withdraw-fee-coupon.schema';
import { WithdrawFeeCouponRedemption } from 'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema';
import {
  activeDailyCheckinCouponFilter,
  auditableCouponCode,
  DAILY_CHECKIN_COUPON_SOURCE,
  dailyCheckinCouponRestoreExtension,
  isDailyCheckinCouponCode,
} from 'src/withdraw/daily-checkin-coupon-issuer';
import { GoGoPassBenefitRedemption } from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';
import { releaseGoGoPassTrialWaiver } from 'src/customer-billing/gogopass-trial-benefit.policy';
import {
  isAllowedWithdrawStatusTransition,
  shouldRestoreWithdrawFeeCoupon,
  WITHDRAW_ADMIN_STATUSES,
} from './restore-withdraw-fee-coupon';
import { normalizePayoutCorrectionFields } from 'src/withdraw/payout-detail-correction';
import {
  AWAITING_PAYOUT_DETAILS,
  WITHDRAW_RETURNED,
  canonicalWithdrawStatus,
  isReleasedWithdrawStatus,
} from 'src/withdraw/withdraw-status';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import {
  payoutAccountKey,
  payoutMethodIdsForAccounts,
  withdrawRowAccount,
} from 'src/withdraw/withdraw-returned';
import {
  bankTransferPayoutAmount,
  dualPayoutIncompleteConflict,
  evaluateDualPayoutSettlement,
  liveCompanionMongoFilter,
  type DualPayoutCompanionRow,
} from 'src/withdraw/withdraw-dual-payout';
import { WithdrawTelemetryService } from 'src/withdraw/withdraw-telemetry.service';
import { AdminActivityService } from './activity/admin-activity.service';
import type { AdminActor } from './activity/admin-activity.actor';
import { assertCanGrantAdminRole } from './admin-role-grant';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { affSub1ForUserId } from 'src/withdraw/conversion-user-id.util';
import { isBoundedAdminMoneyAmount } from 'src/common/admin-money-amount';
import { isConversionMerchantOrderClaimsReady } from 'src/quest-task-engine/merchant-order-claim';

import { User } from 'src/user/schemas/user.schema';
import { isDuplicateKeyError } from 'src/user/unique-contact-fields';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from 'src/point/referral-bonus';
import { StoredMediaService } from 'src/media/stored-media.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OfferDisplayTags } from 'src/offer/offer-display-tags.util';
import { Category } from 'src/offer/schemas/category.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import { syncOfferTopBrandMembership } from 'src/offer/top-brand-membership';
import { UserService } from 'src/user/user.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { anomalousApprovedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { parseIso2 } from '@gogocash/contracts';
import { CountriesService } from 'src/countries/countries.service';
import { marketListFilterMatch, parseMarketListFilter } from 'src/utils/market';
import {
  HQ_ACCESS,
  activityGeoMetadata,
  adminRosterScopeFilter,
  assertCanMutateGlobal,
  assertInScope,
  assertMintingIsHq,
  assertOfferWritable,
  clampRequestedMarket,
  isEmptyCountryAssignment,
  isHqCountrySet,
  marketCodesOf,
  mergeMarketScope,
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
  requireOneOf,
  requireTrimmedString,
} from 'src/common/mongo-query';
import { resolveAdminOfferLinkFields } from './admin-offer-link-fields';
import {
  presentAdminGeo,
  requireInviteAdminGeoScope,
  resolveAccessFromUser,
  SEA_ADMIN_REGION,
  type AdminGeoScope,
} from './scope/admin-geo-scope';
import { buildFeeRateUpdate } from './fee-rate-update';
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
import { checkShopNowUrl } from 'src/affiliate/shop-now-url';
import { isOfferCoverMediaRef } from 'src/offer/offer-logo.util';
import {
  assertCashbackAllowedAnswered,
  cashbackAllowedAlreadyAnsweredConflict,
  cashbackAllowedAnswerToSave,
} from 'src/offer/cashback-allowed';
import type { CompetitorRate } from 'src/offer/competitor-rates';
import {
  bestPercentFromPartnerRates,
  buildSuggestedAppDeeplink,
} from './commission-management/commission-partner.util';
import { toPublicMyCashbackRow } from 'src/user/mycashback-public-row';
import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';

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
  competitor_rates?: CompetitorRate[];
  /** Absent = leave unchanged; null, 0 = Max cap switch Off (#2837). */
  max_cap?: number | null;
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
 * #2837 — Max cap is a switch. An absent key leaves the cap as it is, so a
 * save of another section (media, T&C, brand info) can never write a cap.
 * null or 0 means the switch is Off: no shop cap, the global safety limit
 * applies. Only a positive number is a cap.
 */
function maxCapPersistPatch(updateData: AdminOfferUpdateData): {
  max_cap?: number | null;
} {
  if (updateData.max_cap === undefined) return {};
  const cap = updateData.max_cap;
  return { max_cap: typeof cap === 'number' && cap > 0 ? cap : null };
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
    @InjectModel(Category.name) private categoryModel: Model<Category>,
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    @InjectModel(UserMyCashback.name)
    private userMyCashbackModel: Model<UserMyCashback>,
    @InjectModel(TopBrandConfig.name)
    private topBrandConfigModel: Model<TopBrandConfig>,
    @InjectModel(Deeplink.name) private deeplinkModel: Model<Deeplink>,

    private readonly storedMediaService: StoredMediaService,
    private readonly conversionIngest: ConversionIngestService,
    private userService: UserService,
    private readonly jobService: JobService,
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly policyMediaCleanup: PolicyMediaCleanupService,
    private readonly policyMediaWrite: PolicyMediaWriteService,
    private readonly policyMediaRegistry: PolicyMediaAssetRegistryService,
    private readonly adminActivity: AdminActivityService,
    private readonly countries: CountriesService,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly analytics?: AnalyticsService,
    // Member paid/rejected notices for bank transfers (#3113). Optional so a
    // context without NotificationModule still boots; AdminModule provides it.
    @Optional() private readonly telemetry?: WithdrawTelemetryService,
    // Flags a saved payout method when a transfer to it comes back (#3113).
    // Registered in AdminModule; optional only so positional test
    // constructions keep compiling.
    @Optional()
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel?: Model<WithdrawMethod>,
  ) {}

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
    search?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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

  async update(id: string, updateAdminDto: UpdateAdminDto, actor: AdminActor) {
    const adminId = requireObjectId(id, 'admin id');
    const role = requireOneOf(
      requireTrimmedString(updateAdminDto.role, 32, 'admin role'),
      ADMIN_ASSIGNABLE_ROLES,
      'admin role',
    );
    // #3113: the route is superadmin-only; the same ceiling here means a
    // dropped decorator cannot let a lower tier grant Super Admin or Accountant.
    assertCanGrantAdminRole(actor.role, role);
    const actorId = requireTrimmedString(actor.id, 128, 'admin actor id');
    const actorLabel = requireTrimmedString(
      actor.label || actor.id,
      320,
      'admin actor label',
    );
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
            ? requireInviteAdminGeoScope(updateAdminDto.scope)
            : undefined;
        const previousRole = storedAdminRole(previous.role);
        const roleUnchanged = previousRole === role;
        const scopeUnchanged =
          nextScope === undefined ||
          adminGeoScopesEqual(previous.scope, nextScope);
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
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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
    // MyCashback leg of this request, for the member notice amount (#3113).
    let liveCompanionAmountTotal = 0;
    // A returned -> returned replay commits nothing, so its upload is unused.
    let returnEvidenceUnused = false;
    let payoutMethodsFlagged = 0;
    let restoredCoupon:
      | { couponId: string; code?: string | null; dailyCheckin: boolean }
      | undefined;
    let skippedCouponRestore:
      { couponId: string; heldCouponId: string } | undefined;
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
        restoredCoupon = undefined;
        skippedCouponRestore = undefined;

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
          const payoutUser = await this.userModel
            .findOneAndUpdate(
              {
                _id: existing.user_id,
                wallet_frozen: { $ne: true },
              },
              { $inc: { withdraw_lock_seq: 1 } },
              { returnDocument: 'after', session },
            )
            .exec();
          if (!payoutUser) {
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

        let liveCompanions: DualPayoutCompanionRow[] = [];
        if (statusChanged) {
          liveCompanions = (await this.withdrawModel
            .find(liveCompanionMongoFilter(withdrawId))
            .session(session)
            .lean()
            .exec()) as DualPayoutCompanionRow[];
          // A return brings back only the halves that move with the parent;
          // a half already released never reached the bank, so it is not in
          // the amount the member is told came back.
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
            mongoSetUpdate({
              status: nextStatus,
              ...(slipFile ? { slip_file: slipFile } : {}),
              ...(statusChanged && nextStatus === 'approved'
                ? { approved_by: actorId, approved_at: new Date() }
                : {}),
              // Written on the rejection itself so the reason and the status it
              // explains land in the same atomic update — a separate write could
              // leave a rejected request with no reason on it.
              ...(rejectionReason ? { rejection_reason: rejectionReason } : {}),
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
            }),
            { returnDocument: 'after', session },
          )
          .exec();
        if (!nextWithdraw) {
          throw new ConflictException(
            'The withdrawal changed while you were editing. Refresh and try again.',
          );
        }
        updated = nextWithdraw;

        if (statusChanged) {
          const companions = await this.withdrawModel
            .updateMany(
              {
                ...liveCompanionMongoFilter(withdrawId),
                status: existing.status,
              },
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
        // give the fee waiver back.
        const releaseLabel =
          nextStatus === WITHDRAW_RETURNED
            ? 'a returned transfer'
            : 'withdraw reject';
        if (statusChanged && isReleasedWithdrawStatus(nextStatus)) {
          const redemption = await this.goGoPassBenefitRedemptionModel
            .findOneAndDelete({ withdraw_id: withdrawId }, { session })
            .exec();
          if (redemption) {
            // The waiver was never paid out, so its free-trial claim (member
            // and payout account) is freed with the slot, as the chain
            // rollback does: the member keeps their one trial waiver and the
            // bank account is not burned for other accounts.
            const trialClaimsReleased = await releaseGoGoPassTrialWaiver(
              this.connection,
              { session: session!, withdrawId },
            );
            await this.adminActivity.appendRequired(
              {
                actor_type: 'admin',
                actor_id: actorId,
                actor_label: actorLabel,
                action: 'withdraw.gogopass_benefit.released',
                entity_type: 'withdraw',
                entity_id: String(withdrawId),
                summary: `Released GoGoPass benefit slot ${redemption.slot} after ${releaseLabel}`,
                metadata: {
                  redemption_id: String(redemption._id),
                  membership_id: String(redemption.membership_id),
                  benefit_key: redemption.benefit_key,
                  period_start: redemption.period_start,
                  period_end: redemption.period_end,
                  slot: redemption.slot,
                  discount_amount: redemption.discount_amount,
                  previous_status: previousStatus,
                  next_status: nextStatus,
                  ...(trialClaimsReleased > 0
                    ? { trial_claim_released: true }
                    : {}),
                },
              },
              session!,
            );
          }
        }

        if (
          shouldRestoreWithdrawFeeCoupon({
            previousStatus,
            nextStatus,
            couponId: existing.coupon_id,
          })
        ) {
          // findOneAndDelete is the idempotency claim: only the transaction that
          // actually consumes the redemption may restore one inventory unit.
          const redemption = await this.withdrawFeeCouponRedemptionModel
            .findOneAndDelete({ withdraw_id: withdrawId }, { session })
            .exec();
          const restoredAt = new Date();
          const d6 = redemption
            ? await this.dailyCheckinRestoreCheck(
                redemption,
                restoredAt,
                session!,
              )
            : { dailyCheckin: false, heldCoupon: null };
          const heldCoupon = d6.heldCoupon;
          if (redemption && heldCoupon) {
            // D6: at most one unused Daily Rewards coupon per member. The
            // issuer does not count a coupon reserved by a pending withdrawal,
            // so the member earned a newer one while this was pending.
            // Restoring this one too would leave two waivers: the member keeps
            // the one they hold and this one stays spent. The redemption row
            // is still released above.
            skippedCouponRestore = {
              couponId: String(redemption.coupon_id),
              heldCouponId: String(heldCoupon._id),
            };
          } else if (redemption) {
            const inventory = await this.withdrawFeeCouponModel
              .updateOne(
                {
                  _id: redemption.coupon_id,
                  quantity_used: { $gt: 0 },
                },
                { $inc: { quantity_used: -1 } },
                { session },
              )
              .exec();
            if (inventory.modifiedCount !== 1) {
              throw new ConflictException(
                'Coupon inventory could not be restored safely.',
              );
            }
            // D6: a restored Daily Rewards coupon keeps its expiry but gets
            // at least seven Bangkok days. Null (no write) for admin coupons.
            const extension = dailyCheckinCouponRestoreExtension({
              couponId: redemption.coupon_id,
              codeSnapshot: redemption.code_snapshot,
              restoredAt,
            });
            if (extension) {
              await this.withdrawFeeCouponModel
                .updateOne(extension.filter, extension.update, { session })
                .exec();
            }
            restoredCoupon = {
              couponId: String(redemption.coupon_id),
              code: redemption.code_snapshot,
              dailyCheckin: d6.dailyCheckin,
            };
          }
        }

        if (restoredCoupon) {
          // A Daily Rewards code is a live bearer secret again once restored,
          // so its row names the coupon by id only.
          const auditCode = auditableCouponCode(
            restoredCoupon.code,
            restoredCoupon.dailyCheckin ? DAILY_CHECKIN_COUPON_SOURCE : null,
          );
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actorId,
              actor_label: actorLabel,
              action: 'withdraw.fee_coupon.restored',
              entity_type: 'withdraw',
              entity_id: String(withdrawId),
              summary:
                auditCode !== undefined
                  ? `Restored fee coupon ${auditCode} after ${releaseLabel}`
                  : restoredCoupon.dailyCheckin
                    ? `Restored a Daily Rewards fee coupon after ${releaseLabel}`
                    : `Restored fee coupon after ${releaseLabel}`,
              metadata: {
                coupon_id: restoredCoupon.couponId,
                ...(auditCode !== undefined ? { code: auditCode } : {}),
                ...(restoredCoupon.dailyCheckin
                  ? { source: DAILY_CHECKIN_COUPON_SOURCE }
                  : {}),
                previous_status: previousStatus,
                next_status: nextStatus,
              },
            },
            session!,
          );
        }

        if (skippedCouponRestore) {
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actorId,
              actor_label: actorLabel,
              action: 'withdraw.fee_coupon.restore_skipped',
              entity_type: 'withdraw',
              entity_id: String(withdrawId),
              summary: `Did not restore a Daily Rewards fee coupon after ${releaseLabel}: the member already holds another`,
              metadata: {
                coupon_id: skippedCouponRestore.couponId,
                held_coupon_id: skippedCouponRestore.heldCouponId,
                source: DAILY_CHECKIN_COUPON_SOURCE,
                reason: 'already_holding',
                previous_status: previousStatus,
                next_status: nextStatus,
              },
            },
            session!,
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
                coupon_code: auditableCouponCode(updated?.coupon_code),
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

    // Member notice AFTER commit, like the analytics above (#3113).
    await this.notifyBankTransferMember({
      updated,
      statusChanged,
      previousStatus,
      nextStatus,
      companionAmountTotal: liveCompanionAmountTotal,
    });

    return updated;
  }

  /**
   * Tells a bank-transfer member that their withdrawal was paid, could not be
   * completed, or came back from the bank (#3113). The `withdrawal.requested`
   * copy promises this email, and before this nothing on the admin path sent
   * it.
   *
   * Called only after the transaction committed, and only for a real status
   * change on the member's own row: a no-op replay, a legacy `completed` row
   * being normalised, a move to `awaiting_payout_details` (which has its own
   * in-app prompt) and a MyCashback companion row all send nothing. The
   * withdraw id is the occurrence id, so a replayed action cannot email twice.
   *
   * The amount is what reaches the bank account: GGC + MyCashback − the fee
   * charged, the formula the SLA reminder and the admin amount cell use. The
   * admin's `rejection_reason` and `return_reason` are admin-facing only (see
   * the schema), so neither is passed; the copy's generic wording is shown.
   */
  private async notifyBankTransferMember(input: {
    updated: WithdrawDocument | undefined;
    statusChanged: boolean;
    previousStatus: string | undefined;
    nextStatus: string;
    companionAmountTotal: number;
  }): Promise<void> {
    const { updated, previousStatus, nextStatus } = input;
    if (!this.telemetry || !input.statusChanged || !updated) return;
    if (updated.parent_withdraw_id) return;
    if (String(updated.method ?? '') !== 'bank_transfer') return;

    let event:
      | 'withdrawal.paid'
      | 'withdrawal.rejected'
      | 'withdrawal.returned'
      | undefined;
    if (previousStatus === 'pending' && nextStatus === 'approved') {
      event = 'withdrawal.paid';
    } else if (
      previousStatus === 'approved' &&
      nextStatus === WITHDRAW_RETURNED
    ) {
      event = 'withdrawal.returned';
    } else if (
      nextStatus === 'rejected' &&
      (previousStatus === 'pending' ||
        previousStatus === AWAITING_PAYOUT_DETAILS)
    ) {
      event = 'withdrawal.rejected';
    }
    if (!event) return;

    try {
      await this.telemetry.notifyWithdrawTransition(event, {
        _id: updated._id,
        user_id: updated.user_id,
        amount_net: bankTransferPayoutAmount(
          updated.amount_total,
          input.companionAmountTotal,
          updated.withdraw_fee_final,
        ),
        currency: updated.currency,
        method: updated.method,
      });
    } catch {
      // notifyWithdrawTransition already swallows dispatch errors; this guard
      // keeps a committed money transition from ever failing on a notice.
      this.logger.error(
        `Member notice ${event} could not be dispatched; the withdrawal transition is unaffected.`,
      );
    }
  }

  async remove(id: string, actor: AdminActor) {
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

  /**
   * D6 on the restore side of a withdraw reject: whether the released
   * redemption was a Daily Rewards coupon and, if so, the member's OTHER
   * active Daily Rewards coupon, if any. The code shape is only a cheap
   * pre-filter (every system code has it); the coupon's own `source` decides,
   * so an admin coupon that happens to share the shape is never affected.
   */
  private async dailyCheckinRestoreCheck(
    redemption: { coupon_id: Types.ObjectId; code_snapshot?: string | null },
    now: Date,
    session: ClientSession,
  ): Promise<{ dailyCheckin: boolean; heldCoupon: { _id: unknown } | null }> {
    const notDailyCheckin = { dailyCheckin: false, heldCoupon: null };
    if (!isDailyCheckinCouponCode(redemption.code_snapshot)) {
      return notDailyCheckin;
    }
    const redeemed = (await this.withdrawFeeCouponModel
      .findOne({
        _id: redemption.coupon_id,
        source: DAILY_CHECKIN_COUPON_SOURCE,
      })
      .select('_id assigned_user_id')
      .session(session)
      .lean()
      .exec()) as { assigned_user_id?: unknown } | null;
    if (!redeemed) {
      return notDailyCheckin;
    }
    const owner = redeemed.assigned_user_id;
    if (!owner || !Types.ObjectId.isValid(String(owner))) {
      return { dailyCheckin: true, heldCoupon: null };
    }
    const heldCoupon = (await this.withdrawFeeCouponModel
      .findOne({
        ...activeDailyCheckinCouponFilter(
          new Types.ObjectId(String(owner)),
          now,
        ),
        _id: { $ne: redemption.coupon_id },
      })
      .select('_id')
      .session(session)
      .lean()
      .exec()) as { _id: unknown } | null;
    return { dailyCheckin: true, heldCoupon };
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
    page: number = 1,
    limit: number = 10,
    search?: string,
    status?: string,
    method?: string,
    /**
     * #1890 — optional launch-market scope. Matches the DENORMALISED
     * `withdraws.market` stamped at row creation, not a $lookup into users:
     * the value is immutable per row and this is the hot operator list.
     */
    market?: string,
    /**
     * Statuses to leave OUT (comma-separated). Serves the withdraw screen's
     * "already handled" table, which is this list minus `pending` — a shape an
     * exact-match `status` cannot express.
     *
     * Ignored when `status` is set: an exact status is the more specific
     * request, and must not be widened by a stale exclusion riding along in the
     * same query string.
     */
    excludeStatus?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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
    if (method) query.method = String(method);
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

    const [data, total] = await Promise.all([
      this.withdrawModel
        .find(scopedQuery)
        // Admin-only, `select: false` on the schema (#3113): opted in here,
        // where the operator reviews a returned transfer.
        .select('+return_reason +return_evidence_file')
        .populate('user_id', 'username email address _id')
        .skip(skip)
        .limit(limit)
        .sort({ createdAt: -1 })
        .exec(),
      this.withdrawModel.countDocuments(scopedQuery).exec(),
    ]);

    const parentIds = (data ?? []).map((row) => row?._id).filter(Boolean);
    const companions = parentIds.length
      ? await this.withdrawModel
          .find({ parent_withdraw_id: { $in: parentIds } })
          .lean()
          .exec()
      : [];
    const companionByParent = new Map(
      companions.map((row) => [String(row.parent_withdraw_id), row]),
    );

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

  async getConversionAll(
    page: number = 1,
    limit: number = 10,
    search?: string,
    key?: string,
    status?: string,
    /** #1890 — optional launch-market scope; see `getWithdrawAll`. */
    market?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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

    const allConversions = await this.conversionModel
      .aggregate([
        {
          $match: filter,
        },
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
            add_point: 1,
            payoutNew: 1,
            catalog_policy_resolved: 1,
            _id: 1,
          },
        },
        // Sort BEFORE paginating — otherwise each page is sorted internally
        // but pages come back in natural insertion order (global newest-first
        // ordering regressed).
        {
          $sort: { datetime_conversion: -1 },
        },
        { $skip: skip },
        { $limit: limit },
      ])
      .exec();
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

  async getConversionInWithdraw(
    body: number[],
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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

  async updateFeeRate(
    updateFeeRateDto: UpdateFeeRateDto,
    id: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertCanMutateGlobal(access);
    const objectId = requireObjectId(id);
    const update = buildFeeRateUpdate(updateFeeRateDto);
    const feeRate = await this.feeRateModel.findOne({ _id: objectId }).exec();
    if (feeRate) {
      return this.feeRateModel
        .findOneAndUpdate({ _id: objectId }, mongoSetUpdate(update), {
          upsert: true,
          returnDocument: 'after',
        })
        .exec();
    }
    const newFeeRate = new this.feeRateModel(update);
    return newFeeRate.save();
  }

  async updateOffer(
    id: string,
    updateData: AdminOfferUpdateData,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    // Reject an unsafe tracking_link before any side effect (top-brand sync,
    // media upload, persistence) — admins can paste this field directly and
    // it is the fallback openURL target on every mint timeout, so a
    // javascript:/intent:/embedded-credential value must never persist.
    if (
      typeof updateData.tracking_link === 'string' &&
      updateData.tracking_link.trim()
    ) {
      assertSafeTrackingLink(updateData.tracking_link);
    }
    if (typeof updateData.max_cap === 'number' && updateData.max_cap < 0) {
      throw new BadRequestException(
        'Max cap must be a positive amount, or switched Off',
      );
    }
    if (!isHqCountrySet(access.countrySet)) {
      const existingOffer = await this.offerModel.findById(id).lean().exec();
      if (!existingOffer) {
        throw new HttpException('Offer not found', 404);
      }
      assertOfferWritable(tokensFromOffer(existingOffer), access);
    }
    await this.assertSwitchOnHasCashbackAnswer(id, updateData);
    if (updateData.merchant_domains !== undefined) {
      updateData = {
        ...updateData,
        merchant_domains: normalizeReviewedMerchantDomains(
          updateData.merchant_domains,
        ),
      };
    }
    if (
      updateData.shop_now_url !== undefined ||
      updateData.merchant_domains !== undefined
    ) {
      updateData = await this.withCheckedShopNowUrl(id, updateData);
    }
    try {
      // #475 — enable Top Brand only after curated list accepts the offer
      // (throws at max capacity before we persist a divergent extra_store flag).
      if (updateData.extra_store === true) {
        await syncOfferTopBrandMembership(this.topBrandConfigModel, id, true);
      }
      const updated = await this.categoryIntegrity.withNormalWrite({
        legacy: () => this.updateOfferLegacy(id, updateData),
        enforced: () => this.updateOfferWithIntegrity(id, updateData),
      });
      if (updateData.extra_store === false) {
        await syncOfferTopBrandMembership(this.topBrandConfigModel, id, false);
      }
      // #479 — disabling an offer pulls it out of curated Top brands.
      if (updateData.disabled === true) {
        await syncOfferTopBrandMembership(this.topBrandConfigModel, id, false);
      }
      return updated;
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
   * #3112: switching a programme on puts it live, so "Partner allows cashback"
   * must be answered first: already stored, or sent in this same save. A row
   * that is already on can still be saved, so editing a live legacy brand is
   * not blocked by a question it predates.
   */
  private async assertSwitchOnHasCashbackAnswer(
    id: string,
    updateData: AdminOfferUpdateData,
  ): Promise<void> {
    if (updateData.disabled !== false) return;
    if (typeof updateData.cashback_allowed === 'boolean') return;
    const offer = await this.offerModel
      .findById(requireObjectId(id))
      .select('disabled cashback_allowed')
      .lean()
      .exec();
    if (!offer) throw new NotFoundException('Offer not found');
    if (offer.disabled !== true) return;
    assertCashbackAllowedAnswered(offer.cashback_allowed);
  }

  /**
   * #3054: check the Shop now page against the offer as this save leaves it,
   * so a page that saves also mints. A save that only changes merchant_domains
   * re-checks the saved page: dropping its host would leave Shop now refusing
   * every tap for this offer.
   */
  private async withCheckedShopNowUrl(
    id: string,
    updateData: AdminOfferUpdateData,
  ): Promise<AdminOfferUpdateData> {
    const offer = await this.offerModel
      .findById(requireObjectId(id))
      .select(
        'source offer_id merchant_id tracking_link merchant_domains shop_now_url',
      )
      .lean()
      .exec();
    if (!offer) throw new NotFoundException('Offer not found');
    const editing = updateData.shop_now_url !== undefined;
    const page = editing ? updateData.shop_now_url : offer.shop_now_url;
    if (typeof page !== 'string' || !page.trim()) {
      return editing ? { ...updateData, shop_now_url: null } : updateData;
    }
    const checked = checkShopNowUrl(page, {
      source: offer.source,
      offer_id: offer.offer_id,
      merchant_id: offer.merchant_id,
      tracking_link: updateData.tracking_link?.trim() || offer.tracking_link,
      merchant_domains: updateData.merchant_domains ?? offer.merchant_domains,
    });
    if (!checked.ok) {
      throw new BadRequestException(
        editing
          ? checked.reason
          : `The saved Shop now page no longer fits these merchant domains: ${checked.reason} Change or clear the Shop now page in the same save.`,
      );
    }
    return editing ? { ...updateData, shop_now_url: checked.url } : updateData;
  }

  /**
   * #1203 — when Info from partner touches tracking_link / network / store,
   * rewrite `app_deeplink` with the shared generator so the read-only GoGoCash
   * app link cannot stay stuck on a stale saved URL.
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
    const fromPartner = bestPercentFromPartnerRates(commissions);
    const bestRatePercent =
      fromPartner > 0
        ? Math.round(fromPartner * 100) / 100
        : Number(commissionStore) || 0;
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
        bestRatePercent,
        deeplinkStoreId,
      }),
    };
  }

  private async updateOfferLegacy(
    id: string,
    updateData: AdminOfferUpdateData,
  ) {
    const offer = await this.offerModel.findById(requireObjectId(id)).exec();
    if (!offer) throw new NotFoundException('Offer not found');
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
    return this.offerModel
      .findByIdAndUpdate(
        requireObjectId(id),
        mongoSetUpdate({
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
          ...(updateData.competitor_rates !== undefined
            ? { competitor_rates: updateData.competitor_rates }
            : {}),
          ...maxCapPersistPatch(updateData),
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
        }),
        { returnDocument: 'after' },
      )
      .exec();
  }

  private async updateOfferWithIntegrity(
    id: string,
    updateData: AdminOfferUpdateData,
  ) {
    const offer = await this.offerModel.findById(requireObjectId(id)).exec();
    if (!offer) {
      throw new NotFoundException('Offer not found');
    }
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
        ...(updateData.competitor_rates !== undefined
          ? { competitor_rates: updateData.competitor_rates }
          : {}),
        ...maxCapPersistPatch(updateData),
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
      });
    };
    const cleanupRequestKey =
      logoUpload || bannerUpload
        ? `offer-media:${requireObjectId(id)}:${randomUUID()}`
        : undefined;
    const cleanupAttemptToken = cleanupRequestKey ? randomUUID() : undefined;
    const save = async (
      assignment: Record<string, unknown>,
      session?: import('mongoose').ClientSession,
    ) => {
      let currentForCleanup = offer;
      if (cleanupRequestKey) {
        if (!session) {
          throw new ServiceUnavailableException(
            'Brand media could not be saved: the integrity-write transaction ' +
              'was unavailable (a database session is required for media ' +
              'replacement). Please retry; if it persists the durable ' +
              'integrity/transaction backend needs attention.',
          );
        }
        const current = await this.offerModel
          .findById(requireObjectId(id))
          .session(session)
          .lean();
        if (!current) throw new NotFoundException('Offer not found');
        currentForCleanup = current as typeof offer;
      }
      const { unset_policy_category_id, ...assignmentSet } = assignment;
      const updateDocument = buildUpdateDocument();
      if (cleanupRequestKey && session) {
        for (const url of new Set(
          [logoAsset, bannerAsset].filter((value): value is string =>
            Boolean(value),
          ),
        )) {
          await this.policyMediaRegistry.touchAttachInSession(url, session);
        }
      }
      const mutation = mongoSetUpdate({
        ...updateDocument.$set,
        ...assignmentSet,
      }) as Record<string, unknown>;
      if (unset_policy_category_id === true) {
        mutation.$unset = { policy_category_id: 1 };
      }
      const saved = await this.offerModel
        .findByIdAndUpdate(requireObjectId(id), mutation, {
          returnDocument: 'after',
          ...(session ? { session } : {}),
        })
        .exec();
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
          session,
        );
      }
      return saved;
    };
    let saved: unknown;
    if (cleanupRequestKey) {
      const ownerId = requireObjectId(id);
      saved = await this.policyMediaWrite.execute({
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
        commit: async (assets, session) => {
          logoAssetProof = assets.logo;
          bannerAssetProof = assets.banner;
          logoAsset = logoAssetProof?.url;
          bannerAsset = bannerAssetProof?.url;
          let assignment: Record<string, unknown> = {};
          if (updateData.policy_category_id !== undefined) {
            const current = await this.offerModel
              .findById(ownerId)
              .session(session)
              .select('categories')
              .lean();
            if (!current) throw new NotFoundException('Offer not found');
            assignment =
              await this.categoryIntegrity.policyCategoryAssignmentInSession(
                updateData.policy_category_id,
                current.categories,
                session,
              );
          }
          return save(assignment, session);
        },
        readCommittedOwner: () =>
          this.offerModel.findById(ownerId).read('primary').exec(),
      });
    } else {
      saved =
        updateData.policy_category_id !== undefined
          ? await this.categoryIntegrity.withPolicyCategoryAssignment(
              updateData.policy_category_id,
              async (session) => {
                const current = await this.offerModel
                  .findById(requireObjectId(id))
                  .session(session)
                  .select('categories')
                  .lean();
                if (!current) throw new NotFoundException('Offer not found');
                return current.categories;
              },
              save,
            )
          : await this.categoryIntegrity.withIntegrityMutation((session) =>
              save({}, session),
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
    actor?: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    assertCanMutateGlobal(access);
    return this.categoryIntegrity.withNormalWrite({
      legacy: () => this.updateCategoryLegacy(id, updateData),
      enforced: () => this.updateCategoryWithIntegrity(id, updateData),
    });
  }

  private async updateCategoryLegacy(
    id: string,
    updateData: AdminCategoryUpdateData,
  ) {
    const data = await this.categoryModel.findById(id).exec();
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
    try {
      return await this.categoryModel
        .findByIdAndUpdate(
          requireObjectId(id),
          {
            ...(updateData.name !== undefined ? { name: updateData.name } : {}),
            image: image ?? data.image,
            banner: banner ?? data.banner,
          },
          { returnDocument: 'after' },
        )
        .exec();
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 11000 &&
        updateData.name !== undefined
      ) {
        throw new BadRequestException(
          `A category named "${updateData.name}" already exists.`,
        );
      }
      throw error;
    }
  }

  private async updateCategoryWithIntegrity(
    id: string,
    updateData: AdminCategoryUpdateData,
  ) {
    const data = await this.categoryModel.findById(id).exec();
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
      commit: async (assets, session) => {
        const current = await this.categoryModel
          .findOne({ _id: ownerId, lifecycle_status: 'active' })
          .session(session)
          .lean();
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
        const updated = await this.categoryModel
          .findOneAndUpdate(
            {
              _id: ownerId,
              lifecycle_status: 'active',
              revision: current.revision,
            },
            { $set: set, $inc: { revision: 1 } },
            { returnDocument: 'after', session },
          )
          .lean();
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
          session,
        );
        return updated;
      },
      readCommittedOwner: () =>
        this.categoryModel.findById(ownerId).read('primary').lean(),
    });
    return this.surfaceMediaCleanup(
      saved,
      requestKey,
      'CATEGORY_MEDIA_CLEANUP_PENDING',
    );
  }

  async updateUser(id: string, mobile: string) {
    const userId = requireObjectId(id);
    const normalizedMobile = String(mobile ?? '').trim();
    if (!normalizedMobile) {
      // #2812 — a blank mobile is a clear, and a clear removes the field.
      // Production's UNIQUE sparse `mobile_1` indexes '' as a real key, so
      // writing it would collide with the first account already holding ''.
      // No ownership lookup either: `findOne({ mobile: '' })` would match that
      // legacy holder and report "already in use".
      return this.userModel
        .findByIdAndUpdate(
          userId,
          { $unset: { mobile: '' } },
          { returnDocument: 'after' },
        )
        .exec();
    }
    const userMobile = await this.userModel
      .findOne({ mobile: normalizedMobile })
      .lean();
    if (userMobile?._id && String(userMobile._id) !== String(userId)) {
      throw new HttpException({ message: 'Mobile number already in use' }, 400);
    }
    try {
      return await this.userModel
        .findByIdAndUpdate(
          userId,
          { mobile: normalizedMobile },
          { returnDocument: 'after' },
        )
        .exec();
    } catch (error) {
      // Lost a race with another write between the lookup and this update.
      if (isDuplicateKeyError(error)) {
        throw new HttpException(
          { message: 'Mobile number already in use' },
          400,
        );
      }
      throw error;
    }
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
  async getMyCashBackUser(id: string, access: AdminGeoAccess = HQ_ACCESS) {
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
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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
    const search = String(params.search ?? '')
      .trim()
      .slice(0, MYCASHBACK_USERS_MAX_SEARCH_LENGTH);
    const status = String(params.status ?? '').trim();
    const bannedFilter = String(params.banned ?? '').trim();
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
   * the linked/unlinked list filter.
   */
  private async allLinkedMyCashbackIds(): Promise<Types.ObjectId[]> {
    const raw = await this.userModel.distinct('mycashback_linked_ids').exec();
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

  async streamStoredMedia(stored: string) {
    return this.storedMediaService.getReadableStream(
      stored,
      ADMIN_STORED_MEDIA_READ_SCOPE,
    );
  }

  async updateConversionDataByConversionId(id: string) {
    return this.jobService.syncConversionByConversionId(id);
  }

  async getDeepLinkList() {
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
        $lookup: {
          from: 'users',
          localField: 'user_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      { $unwind: '$user' },
    ]);
  }

  /** Return conversions manually created by admins, including legacy quest rewards. */
  async getCreatedConversions(
    limit = 10,
    page = 1,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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

  /**
   * Add or remove one ISO-2 on `countries_iso` without cloning the offer.
   * Tracking links stay on the existing document.
   */
  async patchOfferCountryMembership(
    id: string,
    input: { market: string; op: 'add' | 'remove' },
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<{ countries_iso: string[] }> {
    const market = parseIso2(input.market);
    if (!market) {
      throw new BadRequestException(
        'market must be TH or a registered country',
      );
    }
    await this.countries.assertRegistered(market);
    assertInScope([market], access.countrySet);

    const existing = await this.offerModel
      .findById(requireObjectId(id))
      .select('countries_iso countries')
      .lean()
      .exec();
    if (!existing) {
      throw new HttpException('Offer not found', 404);
    }
    assertOfferWritable(tokensFromOffer(existing), access);

    const update =
      input.op === 'add'
        ? { $addToSet: { countries_iso: market } }
        : { $pull: { countries_iso: market } };
    const saved = await this.offerModel
      .findByIdAndUpdate(id, update, { returnDocument: 'after' })
      .select('countries_iso')
      .lean()
      .exec();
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
    access: AdminGeoAccess = HQ_ACCESS,
    options: { cashbackAllowed?: boolean } = {},
  ) {
    if (!Types.ObjectId.isValid(offerId)) {
      throw new HttpException('Invalid offer id', 400);
    }
    const existing = await this.offerModel.findById(offerId).lean().exec();
    if (!existing) {
      throw new HttpException('Offer not found', 404);
    }
    assertOfferWritable(tokensFromOffer(existing), access);
    const answer = cashbackAllowedAnswerToSave(
      existing.cashback_allowed,
      options.cashbackAllowed,
    );
    assertCashbackAllowedAnswered(answer ?? existing.cashback_allowed);
    const update = {
      $set: {
        status: 'approved',
        reviewed_by: adminId,
        reviewed_at: new Date(),
        ...(answer !== undefined ? { cashback_allowed: answer } : {}),
      },
      $unset: { rejection_reason: '' },
    };
    // Saving the answer matches only a row that is still unanswered (`null`
    // also matches a missing field), so an answer stored meanwhile wins.
    const updated =
      answer !== undefined
        ? await this.offerModel
            .findOneAndUpdate(
              { _id: offerId, cashback_allowed: null },
              update,
              {
                returnDocument: 'after',
              },
            )
            .exec()
        : await this.offerModel
            .findByIdAndUpdate(offerId, update, { returnDocument: 'after' })
            .exec();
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

  /** Reject an offer. Reason is required for audit and is surfaced on the detail view. */
  async rejectOffer(
    offerId: string,
    adminId: string,
    reason: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!Types.ObjectId.isValid(offerId)) {
      throw new HttpException('Invalid offer id', 400);
    }
    const trimmed = reason?.trim();
    if (!trimmed) {
      throw new HttpException('Rejection reason is required', 400);
    }
    const existing = await this.offerModel.findById(offerId).lean().exec();
    if (!existing) {
      throw new HttpException('Offer not found', 404);
    }
    assertOfferWritable(tokensFromOffer(existing), access);
    const updated = await this.offerModel
      .findByIdAndUpdate(
        offerId,
        {
          $set: {
            status: 'rejected',
            reviewed_by: adminId,
            reviewed_at: new Date(),
            rejection_reason: trimmed,
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
    if (!updated) {
      throw new HttpException('Offer not found', 404);
    }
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

  /**
   * Release one `unmatched_attribution` quarantine after operator review
   * (#1874).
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
   */
  async releaseQuarantinedConversion(
    input: { conversion_id: string; note?: string },
    actor: { id: string; label: string },
    access: AdminGeoAccess = HQ_ACCESS,
    /**
     * Extra audit fields from the Held-conversions screen (#2889): the
     * operation id and the before/after it previewed. Additive only — the
     * release itself is unchanged.
     */
    auditExtra?: Record<string, unknown>,
  ) {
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

    const activity = {
      actor_type: 'admin' as const,
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'conversion.quarantine_release',
      entity_type: 'conversion',
      entity_id: conversionId,
      summary: `Released unmatched_attribution quarantine on conversion ${conversionId}`,
      metadata: {
        ...(auditExtra ?? {}),
        conversion_id: conversionId,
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
    return {
      released: false,
      reason: result.reason,
      ...(result.restored_status
        ? { original_status: result.restored_status }
        : {}),
    };
  }

  /**
   * Attach a member to a held `unattributed_manual_link` conversion via the
   * missing-order claim path (#3103 / #3108).
   *
   * AUTHORITY. Same `approver` + `conversion:manage` gate as quarantine
   * release: this moves an existing partner row onto a named member, it does
   * not mint value from nothing.
   *
   * The audit is REQUIRED. `appendRequired` runs inside the lifecycle
   * transaction (or immediately after on pre-task-v2), so a claim-attach that
   * cannot be attributed to a named reviewer does not commit.
   */
  async claimAttachUnattributedConversion(
    input: {
      conversion_id: string;
      user_id: string;
      order_id?: string;
      note?: string;
    },
    actor: { id: string; label: string },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const conversionId = String(input.conversion_id ?? '').trim();
    if (!conversionId) {
      throw new BadRequestException('conversion_id is required.');
    }
    const userId = String(input.user_id ?? '').trim();
    if (!userId) {
      throw new BadRequestException('user_id is required.');
    }
    const existing = await this.conversionModel
      .findOne({ conversion_id: conversionId } as never)
      .lean()
      .exec();
    if (existing) {
      assertInScope(marketCodesOf(existing), access.countrySet);
    }
    const note = input.note?.trim();
    const orderId = input.order_id?.trim();

    const activity = {
      actor_type: 'admin' as const,
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'conversion.claim_attach',
      entity_type: 'conversion',
      entity_id: conversionId,
      summary: `Claim-attached user ${userId} to unattributed conversion ${conversionId}`,
      metadata: {
        conversion_id: conversionId,
        user_id: userId,
        ...(orderId ? { order_id: orderId } : {}),
        ...(note ? { note } : {}),
      },
    };

    const result =
      await this.conversionIngest.attachClaimMemberToUnattributedConversion(
        conversionId,
        {
          userId,
          reviewedBy: actor.label || actor.id,
          note,
          orderId,
          afterApplyInTransaction: (session) =>
            this.adminActivity.appendRequired(activity, session),
        },
      );

    if (result.attached === true) {
      return {
        attached: true,
        conversion_id: result.conversion_id,
        user_id: result.user_id,
        restored_status: result.restored_status,
      };
    }

    if (result.reason === 'not_found') {
      throw new NotFoundException('That conversion does not exist.');
    }
    if (result.reason === 'user_not_found') {
      throw new NotFoundException('That user does not exist.');
    }
    return {
      attached: false,
      reason: result.reason,
      ...(result.restored_status
        ? { original_status: result.restored_status }
        : {}),
      ...(result.user_id ? { user_id: result.user_id } : {}),
    };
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
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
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
