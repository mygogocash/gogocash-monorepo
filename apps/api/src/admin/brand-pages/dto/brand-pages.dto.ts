import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ADMIN_V2_BRAND_LIST_SORTS,
  ADMIN_V2_BRAND_PARTNERS,
  ADMIN_V2_BRAND_PROGRAM_ORDER_MAX_PLACE,
  ADMIN_V2_PROGRAM_STATES,
  type AdminV2BrandListSort,
  type AdminV2BrandPartner,
  type AdminV2BrandProgramOrderRequest,
  type AdminV2ProgramState,
} from '@gogocash/contracts';

export class ListBrandPagesQueryDto {
  @ApiProperty({ description: 'Country code (TH, SG…) or GLOBAL' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  country!: string;

  @ApiPropertyOptional({ description: 'Brand, programme or partner name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description: 'Only brands with more than one programme',
  })
  @IsOptional()
  @IsIn(['true', 'false'])
  multi?: string;

  @ApiPropertyOptional({ description: 'live = at least one live programme' })
  @IsOptional()
  @IsIn(['live', 'inactive'])
  status?: 'live' | 'inactive';

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  page?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  /** #3971: Waiting for review / Paused / other programme-state frames. */
  @ApiPropertyOptional({ enum: ADMIN_V2_PROGRAM_STATES })
  @IsOptional()
  @IsIn([...ADMIN_V2_PROGRAM_STATES])
  state?: AdminV2ProgramState;

  /** #3971: keep rows that have a programme from this partner. */
  @ApiPropertyOptional({ enum: ADMIN_V2_BRAND_PARTNERS })
  @IsOptional()
  @IsIn([...ADMIN_V2_BRAND_PARTNERS])
  partner?: AdminV2BrandPartner;

  /** #3971: `name` (default) or live rows then highest rate. */
  @ApiPropertyOptional({ enum: ADMIN_V2_BRAND_LIST_SORTS })
  @IsOptional()
  @IsIn([...ADMIN_V2_BRAND_LIST_SORTS])
  sort?: AdminV2BrandListSort;
}

/**
 * #3971: `GET /admin/brand-pages/summary`. Country only; the global pipe
 * refuses any other key.
 */
export class BrandListSummaryQueryDto {
  @ApiProperty({ description: 'Country code (TH, SG…) or GLOBAL' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  country!: string;
}

/** Brand info set once on the brand page, then written into every programme. */
export class UpdateBrandPageInfoDto {
  @ApiPropertyOptional({ description: 'Name shown to users in the app' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  /**
   * #3980 — brand URL slug. Lowercase letters, numbers and hyphens after
   * normalize; refused when another brand (or its former slug) holds it.
   */
  @ApiPropertyOptional({
    description: 'Brand URL slug (lowercase letters, numbers, hyphens)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  slug?: string;

  @ApiPropertyOptional({ description: 'Show the brand in Top Brands' })
  @IsOptional()
  @IsBoolean()
  top_brands?: boolean;

  @ApiPropertyOptional({ description: 'Marketplace brand (Shopee, Lazada…)' })
  @IsOptional()
  @IsBoolean()
  platform?: boolean;

  @ApiPropertyOptional({ description: 'Brand category and merchandising tags' })
  @IsOptional()
  @IsObject()
  offer_display_tags?: Record<string, unknown>;
}

export class SetBrandMainLinkDto {
  @ApiProperty({ description: 'The programme (offer) the app should open' })
  @IsMongoId()
  offer_id!: string;
}

/** #4537: move one program to a place in a country's order. */
export class SetBrandProgramOrderDto implements AdminV2BrandProgramOrderRequest {
  @ApiProperty({ description: 'The programme (offer) to move' })
  @IsMongoId()
  offer_id!: string;

  @ApiProperty({
    description: 'Its place: 0 = Primary, 1 = 2nd, and so on',
    minimum: 0,
    maximum: ADMIN_V2_BRAND_PROGRAM_ORDER_MAX_PLACE,
  })
  @IsInt()
  @Min(0)
  @Max(ADMIN_V2_BRAND_PROGRAM_ORDER_MAX_PLACE)
  place!: number;
}
