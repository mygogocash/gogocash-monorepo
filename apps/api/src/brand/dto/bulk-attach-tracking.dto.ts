import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * One row from the Impact brand-link matching CSV
 * (`brand_name,campaign_id,tracking_link,match_confidence[,slug]`).
 *
 * `tracking_link` + `campaign_id` attach a hidden Impact offer.
 * Optional `slug` sets/fixes `shop_slug` (kebab-normalized). Visible shops
 * refuse slug overwrite unless `confirm_visible_slug_overwrite` is true.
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
