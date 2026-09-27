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
}

/** Brand info set once on the brand page, then written into every programme. */
export class UpdateBrandPageInfoDto {
  @ApiPropertyOptional({ description: 'Name shown to users in the app' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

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
