import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * One row from the Impact brand-link matching CSV
 * (`brand_name,campaign_id,tracking_link,match_confidence[,slug]
 * [,commission_type,default_rate,currency,max_rate]`).
 *
 * `tracking_link` + `campaign_id` attach a hidden Impact offer.
 * Optional `slug` sets/fixes `shop_slug` (kebab-normalized). Visible shops
 * refuse slug overwrite unless `confirm_visible_slug_overwrite` is true.
 * Optional commission columns update Offer.commissions / commission_store
 * (also on already-attached Impact links — no duplicate integrations).
 */
export class BulkAttachTrackingRowDto {
  @ApiProperty({ example: 'TikTok for Business' })
  @IsString()
  @MaxLength(200)
  brand_name!: string;

  @ApiPropertyOptional({ example: 16372 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  campaign_id?: number;

  @ApiPropertyOptional({
    example: 'https://getstartedtiktok.pxf.io/c/6999675/1359578/16372',
  })
  @IsOptional()
  @IsUrl({ require_tld: false })
  tracking_link?: string;

  @ApiPropertyOptional({ example: 'high' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  match_confidence?: string;

  /** Optional shop_slug override (normalized to kebab-case). */
  @ApiPropertyOptional({ example: 'tiktok-for-business' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  slug?: string;

  /**
   * `percent` applies fee → commission_store; `flat` stores raw only.
   * Enum / range checks are per-row in the service so one bad CSV cell cannot
   * 400 the whole batch (see classifyBulkImpactRows).
   */
  @ApiPropertyOptional({ enum: ['percent', 'flat'], example: 'percent' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  commission_type?: 'percent' | 'flat';

  /**
   * Partner default rate. Blank / 0 → no commission change.
   * Bounds (percent 0–100, non-negative flat) are enforced per-row in the
   * service — do not put @Min/@Max here or one bad row rejects the batch.
   */
  @ApiPropertyOptional({ example: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  default_rate?: number;

  /**
   * ISO currency (e.g. USD). Required, as 3 letters, on a `flat` row, which
   * stores `USD 9.10` (#5176); ignored on a `percent` row.
   */
  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  /**
   * Optional percent upper bound kept as preview metadata / note — not written
   * into Offer.commissions (so "load partner rate" still picks default_rate).
   */
  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  max_rate?: number;
}

export class BulkAttachTrackingDto {
  @ApiProperty({ type: [BulkAttachTrackingRowDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => BulkAttachTrackingRowDto)
  rows!: BulkAttachTrackingRowDto[];

  @ApiPropertyOptional({
    type: [String],
    example: ['Thailand'],
    description:
      'Country routes written for each newly attached Impact offer. Defaults to the brand default_country or Thailand.',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  countries?: string[];

  @ApiPropertyOptional({ default: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priority?: number;

  /**
   * Required to overwrite `shop_slug` on brands with `shop_visible=true`.
   * Dry-run still reports `slug_blocked_visible` when this is false/omitted.
   */
  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  confirm_visible_slug_overwrite?: boolean;
}
