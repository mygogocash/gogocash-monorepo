import {
  ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH,
  type AdminV2StrandedAccountsQuery,
} from '@gogocash/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const COHORT = /^\d{4}-(0[1-9]|1[0-2])$/;
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * The confirm step every money-operation write carries (#2889): a reason for
 * the audit, an explicit `confirm: true`, the preview the operator saw, and a
 * client-generated id that makes a retry replay instead of acting twice.
 */
export class MoneyOperationConfirmDto {
  @ApiProperty({
    description: 'What verified this decision. Stored in the audit log.',
    minLength: 10,
    maxLength: 500,
  })
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;

  @ApiProperty({ description: 'Must be exactly true.', example: true })
  @Equals(true)
  confirm: true;

  @ApiProperty({
    description: 'The preview_token returned by the preview call.',
  })
  @IsString()
  @Matches(TOKEN)
  preview_token: string;

  @ApiProperty({
    description:
      'A fresh random id per confirm dialog. Sending it again replays the first answer.',
  })
  @IsString()
  @Matches(TOKEN)
  idempotency_key: string;
}

/**
 * #5185: `include_review` (true in a body, `true` in a query) adds the Review
 * panel's facts: the member in full, their username (D3) and the click proof.
 * Any other value leaves them out.
 */
const includeReview = ({ value }: { value: unknown }) =>
  value === true || value === 'true';

export class HeldConversionPreviewDto {
  @ApiProperty({ description: 'The conversion_id of the held row.' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(/^[A-Za-z0-9_.:-]+$/)
  conversion_id: string;

  @ApiPropertyOptional({
    description: "Add the row's member, username and click proof.",
  })
  @IsOptional()
  @Transform(includeReview)
  @IsBoolean()
  include_review?: boolean;
}

/** #5185: the held list's one parameter (see HeldConversionPreviewDto). */
export class HeldListQueryDto {
  @ApiPropertyOptional({
    description: "Add each row's member, username and click proof.",
  })
  @IsOptional()
  @Transform(includeReview)
  @IsBoolean()
  include_review?: boolean;
}

export class HeldConversionDecisionDto extends MoneyOperationConfirmDto {
  @ApiProperty({ description: 'The conversion_id of the held row.' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(/^[A-Za-z0-9_.:-]+$/)
  conversion_id: string;

  @ApiProperty({ enum: ['release', 'keep'] })
  @IsIn(['release', 'keep'])
  decision: 'release' | 'keep';
}

export class MyCashbackAdjudicationPreviewDto {
  @ApiProperty({ description: 'UserMyCashback _id.' })
  @IsString()
  @Matches(OBJECT_ID)
  account_id: string;

  @ApiProperty({
    required: false,
    description:
      'The user the admin proposes as owner. Omit to only see claimants.',
  })
  @IsOptional()
  @IsString()
  @Matches(OBJECT_ID)
  user_id?: string;
}

export class MyCashbackAdjudicationDto extends MoneyOperationConfirmDto {
  @ApiProperty({ description: 'UserMyCashback _id.' })
  @IsString()
  @Matches(OBJECT_ID)
  account_id: string;

  @ApiProperty({ description: 'The user who owns the account.' })
  @IsString()
  @Matches(OBJECT_ID)
  user_id: string;
}

/**
 * #4195 BE-29: `GET /admin/money-operations/mycashback/stranded` query. The
 * pipe counts `q` before it is trimmed, as the contract says; the service
 * trims it and reads a blank one as no search. Any other key is refused.
 */
export class StrandedListQueryDto implements AdminV2StrandedAccountsQuery {
  @ApiPropertyOptional({
    description:
      'An account id (24 hex), an email, a buyer id or a phone number. Exact matches only.',
    maxLength: ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH)
  q?: string;
}

export class InvolveRefreshPreviewDto {
  @ApiProperty({
    description: 'Month to refresh, YYYY-MM.',
    example: '2026-08',
  })
  @IsString()
  @Matches(COHORT)
  cohort: string;
}

export class InvolveRefreshApplyDto extends MoneyOperationConfirmDto {
  @ApiProperty({
    description: 'Month to refresh, YYYY-MM.',
    example: '2026-08',
  })
  @IsString()
  @Matches(COHORT)
  cohort: string;
}

/** #4955 — partners the generalised refresh accepts. */
export const PARTNER_REFRESH_PARTNERS = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
] as const;
export type PartnerRefreshPartner = (typeof PARTNER_REFRESH_PARTNERS)[number];

/**
 * #4955 — preview a partner refresh for one network. Mode is either a month
 * (`cohort`, optional `offer_id` brand filter on the preview) or an ID batch
 * (`conversion_ids`). Exactly one mode required.
 */
export class PartnerRefreshPreviewDto {
  @ApiProperty({ enum: PARTNER_REFRESH_PARTNERS })
  @IsIn([...PARTNER_REFRESH_PARTNERS])
  partner: PartnerRefreshPartner;

  @ApiPropertyOptional({
    description: 'Month to refresh, YYYY-MM (month mode).',
    example: '2026-08',
  })
  @IsOptional()
  @IsString()
  @Matches(COHORT)
  cohort?: string;

  @ApiPropertyOptional({
    description: 'Optional programme id to filter the preview (one brand).',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  offer_id?: number;

  @ApiPropertyOptional({
    description: 'Conversion ids to refresh (ID-batch mode). Cap 50.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  conversion_ids?: string[];
}

export class PartnerRefreshApplyDto extends MoneyOperationConfirmDto {
  @ApiProperty({ enum: PARTNER_REFRESH_PARTNERS })
  @IsIn([...PARTNER_REFRESH_PARTNERS])
  partner: PartnerRefreshPartner;

  @ApiPropertyOptional({ description: 'Month to refresh, YYYY-MM.' })
  @IsOptional()
  @IsString()
  @Matches(COHORT)
  cohort?: string;

  @ApiPropertyOptional({
    description: 'Optional programme id recorded on the preview.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  offer_id?: number;

  @ApiPropertyOptional({
    description: 'Conversion ids to refresh (ID-batch mode).',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  conversion_ids?: string[];
}

/** `GET /admin/money-operations/unclaimed` (#3108 slice 3): one page of the list. */
export class UnclaimedListQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 1000, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** An Involve conversion_id: digits only, as Involve and claim-attach have them. */
export const INVOLVE_CONVERSION_ID = /^\d{1,20}$/;
/**
 * #3108: the characters the order-number key reader keeps (letters, digits and
 * `._/-`, `looksLikeMerchantOrderId`), plus `:` as before, so every order
 * number the Unclaimed list shows can be attached.
 */
const ORDER_ID = /^[A-Za-z0-9_.:/-]+$/;

/**
 * #3103 — attach the member who filed a missing-order claim to ONE held
 * `unattributed_manual_link` Involve conversion. One conversion and one member
 * per request: each attach is a judgement on one claim's evidence.
 */
export class ClaimAttachPreviewDto {
  @ApiProperty({
    description: 'The Involve conversion_id of the held row.',
    example: '900003516',
  })
  @Transform(trim)
  @IsString()
  @Matches(INVOLVE_CONVERSION_ID)
  conversion_id: string;

  @ApiProperty({ description: 'The member who filed the claim (Mongo id).' })
  @Transform(trim)
  @IsString()
  @Matches(OBJECT_ID)
  user_id: string;

  @ApiProperty({
    description: 'The merchant order number from the member’s claim.',
    example: '9000000000003516',
  })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(ORDER_ID)
  order_id: string;
}

export class ClaimAttachDto extends MoneyOperationConfirmDto {
  @ApiProperty({ description: 'The Involve conversion_id of the held row.' })
  @Transform(trim)
  @IsString()
  @Matches(INVOLVE_CONVERSION_ID)
  conversion_id: string;

  @ApiProperty({ description: 'The member who filed the claim (Mongo id).' })
  @Transform(trim)
  @IsString()
  @Matches(OBJECT_ID)
  user_id: string;

  @ApiProperty({ description: 'The merchant order number from the claim.' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  @Matches(ORDER_ID)
  order_id: string;
}

/**
 * #5211: "Refresh these conversion IDs" on page 22 reads at most this many
 * Involve conversions again in one batch, the limit the page already kept.
 */
export const INVOLVE_REREAD_MAX_IDS = 20;

/**
 * #5211: the IDs one re-read batch names, in the order typed. 1 to 20 Involve
 * conversion IDs, digits only. The service keeps each ID once.
 */
export class InvolveRereadIdsPreviewDto {
  @ApiProperty({
    description:
      'Involve conversion IDs to read again from Involve, 1 to 20, digits only.',
    type: [String],
    example: ['670041412', '671101377'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(INVOLVE_REREAD_MAX_IDS)
  @IsString({ each: true })
  @Matches(INVOLVE_CONVERSION_ID, { each: true })
  conversion_ids: string[];
}

/** #5211: the same IDs with the confirm step (reason, preview, request id). */
export class InvolveRereadIdsApplyDto extends MoneyOperationConfirmDto {
  @ApiProperty({
    description:
      'The Involve conversion IDs the preview named, in the same order.',
    type: [String],
    example: ['670041412', '671101377'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(INVOLVE_REREAD_MAX_IDS)
  @IsString({ each: true })
  @Matches(INVOLVE_CONVERSION_ID, { each: true })
  conversion_ids: string[];
}
