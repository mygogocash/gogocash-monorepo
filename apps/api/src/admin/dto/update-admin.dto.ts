import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
  PickType,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { CreateAdminDto } from './create-admin.dto';
import { AdminGeoScopeDto } from './admin-auth.dto';
import {
  registerDecorator,
  ValidationArguments,
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  BANNER_LINK_KINDS,
  isBannerAppDestination,
} from 'src/offer/banner-destination.contract';
import { MAX_TOP_BRANDS } from 'src/offer/top-brand.contract';
import { MAX_LANDING_RAILS } from 'src/offer/landing-rail.contract';
import { IsNotPartnerTrackingUrl } from 'src/affiliate/partner-tracking-url';
import { NotNegativeMaxCap } from 'src/offer/negative-max-cap';
import {
  ADMIN_V2_PROGRAM_FEE_MODES,
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MAX_LENGTH,
  ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
  type AdminV2ProgramFeeMode,
} from '@gogocash/contracts';
import {
  MAX_CUSTOM_TERMS_LENGTH,
  MAX_NOTE_TO_USER_LENGTH,
} from 'src/offer/offer-text-limits';
import {
  WITHDRAW_ADMIN_STATUSES,
  type WithdrawAdminStatus,
} from '../restore-withdraw-fee-coupon';

export const ADMIN_ASSIGNABLE_ROLES = [
  'viewer',
  'support',
  'approver',
  'superadmin',
  'super_admin',
  'admin',
  'editor',
  // #3113 / #4262: Accountant is inviteable and PATCH-assignable; both paths
  // call assertCanGrantAdminRole so only a Super Admin can grant it.
  'accountant',
] as const;

export type AdminAssignableRole = (typeof ADMIN_ASSIGNABLE_ROLES)[number];

export class UpdateAdminDto extends PartialType(CreateAdminDto) {
  /**
   * Built-in assignable roles, or a custom role id from `admin_roles` (#4262).
   * The service refuses unknown ids and still runs `assertCanGrantAdminRole`
   * (Super Admin only for Accountant / Super Admin / custom).
   */
  @ApiPropertyOptional({
    description:
      'Built-in role or custom role id. Custom ids are Super Admin only.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^[a-z][a-z0-9_]{0,63}$/)
  role?: string;

  @ApiPropertyOptional({ type: AdminGeoScopeDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdminGeoScopeDto)
  scope?: AdminGeoScopeDto;

  /**
   * #5705: the stored role the page read, exactly as `GET /admin` lists it
   * ("" for an admin with no role). When the stored role differs, the save
   * writes nothing and answers 409 `ADMIN_ROLE_CHANGED`
   * (`assertAdminSaveNotStale`). Left out or null, there is no check.
   */
  @ApiPropertyOptional({
    nullable: true,
    description:
      'The role the page read. A different stored role answers 409 ADMIN_ROLE_CHANGED and saves nothing.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  expectedRole?: string | null;

  /**
   * #5705: the countries the page read (`scope` as `GET /admin` lists it).
   * Compared as sets; when the stored countries differ, the save writes
   * nothing and answers 409 `ADMIN_SCOPE_CHANGED`. Left out or null, there
   * is no check.
   */
  @ApiPropertyOptional({ type: AdminGeoScopeDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdminGeoScopeDto)
  expectedScope?: AdminGeoScopeDto | null;
}

export const FEE_MAX_CAP_MODES = ['percent', 'fixed'] as const;

export class FeeWithdrawRegionDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  id: string;

  @ApiProperty()
  @IsString()
  @Length(2, 2)
  @Matches(/^[A-Za-z]{2}$/)
  countryCode: string;

  @ApiProperty()
  @IsString()
  @Matches(/^[A-Za-z]{3,8}$/)
  currency: string;

  @ApiProperty()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  feeWithdraw: number;

  @ApiProperty()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minimumWithdraw: number;

  @ApiPropertyOptional({ enum: FEE_MAX_CAP_MODES })
  @IsOptional()
  @IsIn(FEE_MAX_CAP_MODES)
  max_cap_mode?: (typeof FEE_MAX_CAP_MODES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  max_cap_percent?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  max_cap_amount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3,8}$/)
  max_cap_currency?: string;
}

export class UpdateFeeRateDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  system?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  store?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minimum_withdraw?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minimum_withdraw_thb?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minimum_withdraw_usd?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  fee_withdraw_thb?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  fee_withdraw_usd?: number;

  @ApiPropertyOptional({ type: [FeeWithdrawRegionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(250)
  @ValidateNested({ each: true })
  @Type(() => FeeWithdrawRegionDto)
  withdraw_regions?: FeeWithdrawRegionDto[];

  @ApiPropertyOptional({ enum: FEE_MAX_CAP_MODES })
  @IsOptional()
  @IsIn(FEE_MAX_CAP_MODES)
  global_max_cap_mode?: (typeof FEE_MAX_CAP_MODES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  global_max_cap_percent?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  global_max_cap_amount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3,8}$/)
  global_max_cap_currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  global_withdraw_fee?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  global_minimum_withdraw?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3,8}$/)
  global_withdraw_currency?: string;

  /**
   * Referrer earns this % of a referred friend's approved cashback (MONEY / R0).
   * Single source of truth for the referral bonus engine. Whitelisted here so
   * the global `forbidNonWhitelisted` ValidationPipe accepts it on the existing
   * PATCH /admin/update-fee-rate — no new admin endpoint.
   */
  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  referral_bonus_percent?: number;

  /** Member withdrawal processing time, business days: lower bound (1-30). */
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  withdraw_processing_days_min?: number;

  /** Member withdrawal processing time, business days: upper bound (2-30). */
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2)
  @Max(30)
  withdraw_processing_days_max?: number;
}

export class UpdateRequestWithdrawDto {
  @ApiProperty({ enum: WITHDRAW_ADMIN_STATUSES })
  @IsNotEmpty()
  @IsIn(WITHDRAW_ADMIN_STATUSES)
  status: WithdrawAdminStatus;

  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  id: string;

  /**
   * Why the request was refused. Optional HERE and required in the service,
   * because the requirement is conditional on `status === 'rejected'` — a DTO
   * rule would either demand a reason for every approval or state nothing at
   * all. The service checks it before any write.
   */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  rejection_reason?: string;

  /**
   * Which snapshot fields the member must correct. Optional HERE and required
   * in the service when `status === 'awaiting_payout_details'`, matching
   * `rejection_reason`. Multipart form fields may arrive as a comma-separated
   * string; the service canonicalises.
   */
  @ApiProperty({ required: false, type: [String] })
  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value) ? value : typeof value === 'string' ? value : value,
  )
  payout_correction_fields?: string[] | string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  payout_correction_note?: string;

  /**
   * Why the bank sent a confirmed transfer back (#3113). Admin-only, like
   * `rejection_reason`: optional HERE and required in the service when
   * `status === 'returned'`, together with an evidence file.
   */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  return_reason?: string;
}

export class ProductTypeDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  minimum: string;
}
export class UpdateOfferAdminDto {
  @ApiProperty()
  @IsString()
  @IsOptional()
  logo_desktop: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  logo_mobile: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  banner: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  banner_mobile: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  logo_circle: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  offer_name_display: string;

  @ApiProperty()
  @IsOptional()
  disabled: boolean | string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  lookup_value?: string;

  @ApiProperty({
    required: false,
    description:
      'JSON string of admin merchandising tags (multipart FormData).',
  })
  @IsString()
  @IsOptional()
  offer_display_tags?: string;

  @ApiProperty()
  @IsOptional()
  commission_store: number;

  /**
   * #4969 (BE-26 fee): the program's GoGoCash fee mode, sent with the
   * Cashback save. `manual` means members get exactly `commission_store` as
   * typed; `auto` means it was the partner's rate after Fee Structure's fee.
   * Absent leaves the stored mode alone. Any other value is 400, null too
   * (review round 1, finding 2): `@IsOptional()` would let a JSON null
   * through, and a stored null reads as Auto.
   */
  @ApiProperty({ required: false, enum: ADMIN_V2_PROGRAM_FEE_MODES })
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn([...ADMIN_V2_PROGRAM_FEE_MODES])
  fee_mode?: AdminV2ProgramFeeMode;

  /**
   * Admin GoGoCompare competitor nets (JSON string via multipart FormData).
   * Compare-only; never returned on public GET /offer.
   */
  @ApiProperty({
    required: false,
    description: 'JSON array of { platform, net_rate_percent, as_of, caveat }.',
  })
  @IsString()
  @IsOptional()
  competitor_rates?: string;

  @ApiProperty()
  @IsOptional()
  @NotNegativeMaxCap()
  max_cap: number;

  @ApiProperty()
  @IsOptional()
  extra_store: boolean | string;

  // #503 — platform-brand flag. MUST be whitelisted here or the global
  // forbidNonWhitelisted pipe 400s every update-offer save that sends it.
  @ApiProperty()
  @IsOptional()
  is_platform: boolean | string;

  /**
   * #3112: "Partner allows cashback" Yes/No from the brand page (multipart, so
   * "true"/"false"). Anything else leaves the stored answer unchanged.
   */
  @ApiProperty({ required: false })
  @IsOptional()
  cashback_allowed?: boolean | string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  tracking_link: string;

  /**
   * Comma/newline-separated advertiser hostnames reviewed by an admin. These
   * authorize product-level destinations for networks whose feed exposes only
   * the provider redirect host (notably Accesstrade).
   */
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  @MaxLength(4096)
  merchant_domains?: string;

  /**
   * #3054: the Shop now page. An empty value clears it. The service checks the
   * link (https, reviewed merchant domain, not a partner link), so there is no
   * @IsUrl here: it would refuse the empty value that clears the page. The cap
   * matches the mint's deeplink.
   */
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  @MaxLength(2048)
  shop_now_url?: string | null;

  /**
   * Affiliate network for this brand line (`involve_asia`, `optimise`,
   * `accesstrade`). The admin has always submitted this on partner-info save;
   * until it was whitelisted here, `forbidNonWhitelisted` rejected the entire
   * request with `property affiliate_network_id should not exist`, which is
   * what made "Info from partner" unsaveable for every offer (#516).
   */
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  affiliate_network_id?: string;

  /**
   * Advertiser line within the network, emitted as `store=` on the generated
   * app deeplink. Same history as `affiliate_network_id` above (#516/#518).
   */
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  deeplink_store_id?: string;

  @ApiProperty({ type: [ProductTypeDto] })
  @IsOptional()
  product_type?: ProductTypeDto[] | string;

  /**
   * Admin Cashback Management sends product-type rows under this plural key
   * (JSON string via multipart FormData). Alias of `product_type`.
   */
  @ApiProperty({
    required: false,
    description:
      'JSON string of product-type rows (multipart FormData). Alias of product_type.',
  })
  @IsString()
  @IsOptional()
  product_types?: string;

  /**
   * When true, the offer uses a single all-products cashback rate; when false,
   * per-row product types drive the table (and usually the headline rate).
   */
  @ApiProperty({ required: false })
  @IsOptional()
  all_product_types?: boolean | string;

  /** Upsize event — multipart strings; controller coerces nullables (#471). */
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  upsize_start_date?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  upsize_end_date?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  upsize_start_time?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  upsize_end_time?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  upsize_special_commission?: number | string;

  @ApiProperty({ required: false })
  @IsOptional()
  @NotNegativeMaxCap()
  upsize_max_cap?: number | string;

  /**
   * #4365: ISO-4217 currency of `upsize_max_cap`, e.g. THB. Trimmed, then
   * checked by the service and never stored: required with a positive cap
   * (absent is 400 UPSIZE_MAX_CAP_CURRENCY_REQUIRED, empty is refused), and
   * it must be the currency the payout counts the cap in (THB on a THB
   * program, USD on any other).
   */
  @ApiProperty({ required: false, example: 'THB', nullable: true })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MAX_LENGTH, {
    message: ADMIN_V2_UPSIZE_MAX_CAP_CURRENCY_MESSAGE,
  })
  upsize_max_cap_currency?: string | null;

  @ApiProperty({ required: false })
  @IsOptional()
  upsize_all_product_types?: boolean | string;

  @ApiProperty({
    required: false,
    description:
      'JSON string of upsize product-type rows (multipart FormData).',
  })
  @IsString()
  @IsOptional()
  upsize_product_types?: string;

  @ApiProperty({ required: false, enum: ['auto', 'manual'] })
  @IsIn(['auto', 'manual'])
  @IsOptional()
  tracking_period_mode?: 'auto' | 'manual';

  /**
   * Per-window modes. Absent means "inherit `tracking_period_mode`", so an
   * admin who never touches these keeps the legacy shared behaviour.
   */
  @ApiProperty({ required: false, enum: ['auto', 'manual'] })
  @IsIn(['auto', 'manual'])
  @IsOptional()
  tracking_mode?: 'auto' | 'manual';

  @ApiProperty({ required: false, enum: ['auto', 'manual'] })
  @IsIn(['auto', 'manual'])
  @IsOptional()
  confirm_mode?: 'auto' | 'manual';

  /** Multipart day counts arrive as strings; the controller coerces + bounds-checks. */
  @ApiProperty({ required: false })
  @IsOptional()
  tracking_days?: number | string;

  @ApiProperty({ required: false })
  @IsOptional()
  confirm_days?: number | string;

  @ApiProperty({ required: false, enum: ['three_step', 'two_step'] })
  @IsIn(['three_step', 'two_step'])
  @IsOptional()
  flow_type?: 'three_step' | 'two_step';

  /** Editable step captions; empty string clears back to the default copy. */
  @ApiProperty({ required: false })
  @IsString()
  @MaxLength(200)
  @IsOptional()
  tracking_subtitle?: string;

  @ApiProperty({ required: false })
  @IsString()
  @MaxLength(200)
  @IsOptional()
  confirm_subtitle?: string;

  @ApiProperty({ required: false })
  @IsString()
  @MaxLength(64)
  @IsOptional()
  policy_category_id?: string;

  /** Cap mirrors the policy write path's MAX_TRANSLATION_LENGTH (50k). */
  @ApiProperty({ required: false })
  @IsString()
  @MaxLength(MAX_CUSTOM_TERMS_LENGTH)
  @IsOptional()
  custom_terms?: string;

  @ApiProperty({ required: false })
  @IsString()
  @MaxLength(MAX_NOTE_TO_USER_LENGTH)
  @IsOptional()
  note_to_user?: string;

  @ApiProperty({ required: false })
  @IsString()
  @Matches(/^$|^#[0-9A-Fa-f]{6}$/)
  @IsOptional()
  brand_color?: string;
}

export class UpdateUserDto {
  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  mobile: string;
}

/** Allowed sort keys for POST /admin/list-mycashback-users. */
export const MYCASHBACK_USER_SORTS = ['newest', 'name', 'balance'] as const;
export type MyCashbackUserSort = (typeof MYCASHBACK_USER_SORTS)[number];

/** Allowed status filters for POST /admin/list-mycashback-users. */
/**
 * Derived status filter for the MyCashback user list.
 *
 * `linked`/`unlinked` filter on whether a GoGoCash user explicitly links to the
 * account (`users.mycashback_linked_ids`). `active`/`banned` are retained: they
 * predate the link filter and the endpoint is public API, so removing them would
 * 400 any caller still sending them.
 *
 * A value missing from this list is REJECTED by `@IsIn` below, so the admin UI
 * and this constant have to move together — the mock does not validate, which is
 * exactly how a UI-only status value can look fine locally and 400 in
 * production.
 */
export const MYCASHBACK_USER_STATUSES = [
  'active',
  'banned',
  'linked',
  'unlinked',
] as const;
export type MyCashbackUserStatus = (typeof MYCASHBACK_USER_STATUSES)[number];

/**
 * Ban filter, independent of `status`. Ban state and link state are separate
 * facts, so they are separate parameters and compose with AND.
 */
export const MYCASHBACK_USER_BAN_FILTERS = ['active', 'banned'] as const;
export type MyCashbackUserBanFilter =
  (typeof MYCASHBACK_USER_BAN_FILTERS)[number];

export const MYCASHBACK_USERS_DEFAULT_LIMIT = 12;
export const MYCASHBACK_USERS_MAX_LIMIT = 100;
export const MYCASHBACK_USERS_MAX_PAGE = 10_000;
export const MYCASHBACK_USERS_MAX_SEARCH_LENGTH = 100;

/** Body for POST /admin/list-mycashback-users (admin MyCashBack users table). */
export class ListMyCashbackUsersDto {
  @ApiProperty({ required: false, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MYCASHBACK_USERS_MAX_PAGE)
  page?: number;

  @ApiProperty({ required: false, default: MYCASHBACK_USERS_DEFAULT_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MYCASHBACK_USERS_MAX_LIMIT)
  limit?: number;

  @ApiProperty({
    required: false,
    maxLength: MYCASHBACK_USERS_MAX_SEARCH_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MYCASHBACK_USERS_MAX_SEARCH_LENGTH)
  search?: string;

  @ApiProperty({
    required: false,
    enum: MYCASHBACK_USER_SORTS,
    default: 'newest',
  })
  @IsOptional()
  @IsIn([...MYCASHBACK_USER_SORTS, ''])
  sort?: MyCashbackUserSort | '';

  @ApiProperty({
    required: false,
    enum: [...MYCASHBACK_USER_STATUSES, ''],
    description: 'Derived account status filter',
  })
  @IsOptional()
  @IsIn([...MYCASHBACK_USER_STATUSES, ''])
  status?: MyCashbackUserStatus | '';

  @ApiProperty({
    required: false,
    enum: [...MYCASHBACK_USER_BAN_FILTERS, ''],
    description: 'Ban state filter, applied independently of `status`',
  })
  @IsOptional()
  @IsIn([...MYCASHBACK_USER_BAN_FILTERS, ''])
  banned?: MyCashbackUserBanFilter | '';
}

/*
 * #1412 — a slot may only be marked `app` when its link is a destination the
 * customer app can actually route to.
 *
 * This is what makes the `link_kind_N` discriminator safe on live data. Without
 * it, a slot could claim `app` while `link_N` still held a pasted URL, and the
 * app would try to route to a URL — a banner that dead-ends for real members.
 * Refusing it here puts the failure in front of the admin at save time, which is
 * also what the issue asks for when a destination no longer exists.
 */
function BannerSlotDestination(slot: 1 | 2 | 3 | 4 | 5) {
  return function (target: object, propertyName: string) {
    registerDecorator({
      name: 'bannerSlotDestination',
      target: target.constructor,
      propertyName,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          if (value === undefined || value === null || value === '') {
            return true;
          }
          if (
            !(BANNER_LINK_KINDS as readonly string[]).includes(String(value))
          ) {
            return false;
          }
          if (value !== 'app') {
            return true;
          }
          const link = (args.object as Record<string, unknown>)[`link_${slot}`];
          return isBannerAppDestination(link);
        },
        defaultMessage(args: ValidationArguments) {
          const value = String(args.value);
          return (BANNER_LINK_KINDS as readonly string[]).includes(value)
            ? `link_${slot} must be a known in-app destination when link_kind_${slot} is "app"`
            : `link_kind_${slot} must be one of: ${BANNER_LINK_KINDS.join(', ')}`;
        },
      },
    });
  };
}

export class UpdateBannerHomeBodyDto {
  @ApiPropertyOptional({ enum: BANNER_LINK_KINDS })
  @IsOptional()
  @BannerSlotDestination(1)
  link_kind_1?: string;

  @ApiPropertyOptional({ enum: BANNER_LINK_KINDS })
  @IsOptional()
  @BannerSlotDestination(2)
  link_kind_2?: string;

  @ApiPropertyOptional({ enum: BANNER_LINK_KINDS })
  @IsOptional()
  @BannerSlotDestination(3)
  link_kind_3?: string;

  @ApiPropertyOptional({ enum: BANNER_LINK_KINDS })
  @IsOptional()
  @BannerSlotDestination(4)
  link_kind_4?: string;

  @ApiPropertyOptional({ enum: BANNER_LINK_KINDS })
  @IsOptional()
  @BannerSlotDestination(5)
  link_kind_5?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsNotPartnerTrackingUrl()
  link_1?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsNotPartnerTrackingUrl()
  link_2?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsNotPartnerTrackingUrl()
  link_3?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsNotPartnerTrackingUrl()
  link_4?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsNotPartnerTrackingUrl()
  link_5?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  enabled_1?: boolean | string;

  @ApiProperty({ required: false })
  @IsOptional()
  enabled_2?: boolean | string;

  @ApiProperty({ required: false })
  @IsOptional()
  enabled_3?: boolean | string;

  @ApiProperty({ required: false })
  @IsOptional()
  enabled_4?: boolean | string;

  @ApiProperty({ required: false })
  @IsOptional()
  enabled_5?: boolean | string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  start_date_1?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  start_date_2?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  start_date_3?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  start_date_4?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  start_date_5?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  end_date_1?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  end_date_2?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  end_date_3?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  end_date_4?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  end_date_5?: string;

  @ApiProperty({
    required: false,
    description: 'When true, removes the stored image for slot 1.',
  })
  @IsOptional()
  clear_image_1?: boolean | string;

  @ApiProperty({ required: false })
  @IsOptional()
  clear_image_2?: boolean | string;

  @ApiProperty({ required: false })
  @IsOptional()
  clear_image_3?: boolean | string;

  @ApiProperty({ required: false })
  @IsOptional()
  clear_image_4?: boolean | string;

  @ApiProperty({ required: false })
  @IsOptional()
  clear_image_5?: boolean | string;
}

/** Merged multipart payload (body fields + uploaded files). Not validated on @Body(). */
export type UpdateBannerHomeDto = UpdateBannerHomeBodyDto & {
  image_1?: string | Express.Multer.File | null;
  image_2?: string | Express.Multer.File | null;
  image_3?: string | Express.Multer.File | null;
  image_4?: string | Express.Multer.File | null;
  image_5?: string | Express.Multer.File | null;
};

/** Specific-page carousels intentionally expose only their three visible slots. */
export class UpdateSpecificPageBannerBodyDto extends PickType(
  UpdateBannerHomeBodyDto,
  [
    'link_1',
    'link_2',
    'link_3',
    // Validation runs with `forbidNonWhitelisted`, so a slot's destination
    // discriminator has to be picked through explicitly — otherwise the admin
    // sending `link_kind_N` alongside `link_N` is a 400, not a saved banner.
    'link_kind_1',
    'link_kind_2',
    'link_kind_3',
    'enabled_1',
    'enabled_2',
    'enabled_3',
    'start_date_1',
    'start_date_2',
    'start_date_3',
    'end_date_1',
    'end_date_2',
    'end_date_3',
    'clear_image_1',
    'clear_image_2',
    'clear_image_3',
  ] as const,
) {}

export type UpdateSpecificPageBannerDto = UpdateSpecificPageBannerBodyDto & {
  image_1?: string | Express.Multer.File | null;
  image_2?: string | Express.Multer.File | null;
  image_3?: string | Express.Multer.File | null;
};

/**
 * Payload for approving a pending offer. No body fields are required today;
 * the admin user id and timestamp are derived from the authenticated request.
 * Kept as an explicit class so Swagger docs and future extensions (e.g. audit
 * notes) have a stable surface.
 */
export class ApproveOfferDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  notes?: string;

  /**
   * #3112: the "Partner allows cashback" answer, saved with the approval.
   * Required (here or already on the offer) before an offer can be approved.
   */
  @ApiProperty({ required: false, type: Boolean })
  @IsOptional()
  @IsBoolean()
  cashback_allowed?: boolean;
}

/** Payload for rejecting a pending offer. Reason is required so the admin
 *  decision is auditable and can be surfaced on the offer detail view. */
export class RejectOfferDto {
  @ApiProperty()
  @IsNotEmpty()
  @IsString()
  reason: string;
}

export class TopBrandConfigEntryDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  offerId: string;

  /** Server-derived from the selected Offer; client input is never trusted. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsMongoId()
  brandId?: string;

  @ApiProperty()
  @IsString()
  cashback: string;
}

export class SaveTopBrandsDto {
  /**
   * Legacy single-list payload. When device lists are omitted, this value is
   * written to brands + brandsDesktop + brandsMobile.
   */
  @ApiProperty({ type: [TopBrandConfigEntryDto], required: false })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TOP_BRANDS)
  @ValidateNested({ each: true })
  @Type(() => TopBrandConfigEntryDto)
  brands?: TopBrandConfigEntryDto[];

  /** #378 Phase 2 — desktop homepage order. */
  @ApiProperty({ type: [TopBrandConfigEntryDto], required: false })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TOP_BRANDS)
  @ValidateNested({ each: true })
  @Type(() => TopBrandConfigEntryDto)
  brandsDesktop?: TopBrandConfigEntryDto[];

  /** #378 Phase 2 — mobile homepage order. */
  @ApiProperty({ type: [TopBrandConfigEntryDto], required: false })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TOP_BRANDS)
  @ValidateNested({ each: true })
  @Type(() => TopBrandConfigEntryDto)
  brandsMobile?: TopBrandConfigEntryDto[];
}

/**
 * One curated homepage rail in a {@link SaveLandingRailsDto} payload. Brand
 * lists reuse {@link TopBrandConfigEntryDto} — same offerId/cashback shape as
 * Top brands. `railId` is the stable slug the customer app curates by.
 */
export class LandingRailDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  railId: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  emoji?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @IsNotPartnerTrackingUrl()
  link?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  cardVariant?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsNumber()
  position?: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({ type: [TopBrandConfigEntryDto], required: false })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TOP_BRANDS)
  @ValidateNested({ each: true })
  @Type(() => TopBrandConfigEntryDto)
  brands?: TopBrandConfigEntryDto[];

  @ApiProperty({ type: [TopBrandConfigEntryDto], required: false })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TOP_BRANDS)
  @ValidateNested({ each: true })
  @Type(() => TopBrandConfigEntryDto)
  brandsDesktop?: TopBrandConfigEntryDto[];

  @ApiProperty({ type: [TopBrandConfigEntryDto], required: false })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TOP_BRANDS)
  @ValidateNested({ each: true })
  @Type(() => TopBrandConfigEntryDto)
  brandsMobile?: TopBrandConfigEntryDto[];
}

/** Full-set save for the homepage landing rails (replace-set semantics). */
export class SaveLandingRailsDto {
  @ApiProperty({ type: [LandingRailDto] })
  @IsArray()
  @ArrayMaxSize(MAX_LANDING_RAILS)
  @ValidateNested({ each: true })
  @Type(() => LandingRailDto)
  rails: LandingRailDto[];
}

export class GetConversionInWithdrawDto {
  @ApiProperty({ type: [Number] })
  @IsArray()
  @ArrayNotEmpty()
  @IsNumber({}, { each: true })
  data: number[];
}

export class CreateCategoryNameDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  name?: string;
}

/**
 * Body for POST /admin/create-category. The admin UI's `fetcherPost` tuple
 * quirk nests the JSON payload under `data` (`{ data: { name } }`); a flat
 * `{ name }` body is accepted too.
 */
export class CreateCategoryDto {
  @ApiProperty({ required: false, type: CreateCategoryNameDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreateCategoryNameDto)
  data?: CreateCategoryNameDto;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  name?: string;
}

/** Body fields for PATCH /admin/update-category/:id (JSON or multipart). */
export class UpdateCategoryBodyDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  name?: string;
}

/**
 * #6498: the fields of the upsize-only save (`PATCH /admin/offer/:id/upsize`).
 * Any admin who manages brands sets up an upsize, so this save takes nothing
 * else: the base commission, max cap, tracking link and fee mode stay on
 * `update-offer`, which is superadmin only.
 */
export const OFFER_UPSIZE_FIELDS = [
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_max_cap_currency',
  'upsize_all_product_types',
  'upsize_product_types',
] as const;

export class UpdateOfferUpsizeDto extends PickType(
  UpdateOfferAdminDto,
  OFFER_UPSIZE_FIELDS,
) {}
