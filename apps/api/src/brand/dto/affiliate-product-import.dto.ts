import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class StageAffiliateProductImportDto {
  @ApiProperty()
  @IsMongoId()
  integration_id!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(180)
  external_product_id!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(300)
  partner_title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  partner_description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_tld: false })
  destination_url?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(16)
  partner_currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  partner_price_amount?: number;

  @ApiPropertyOptional({ enum: ['available', 'unavailable', 'unknown'] })
  @IsOptional()
  @IsEnum(['available', 'unavailable', 'unknown'])
  partner_availability?: 'available' | 'unavailable' | 'unknown';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(128)
  partner_payload_hash?: string;
}

/** GoGo-owned fields required to create a canonical product from a candidate. */
export class ApprovedCatalogProductDto {
  @ApiProperty()
  @IsString()
  @MaxLength(160)
  title!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(160)
  slug!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(80)
  default_sku!: string;

  @ApiProperty()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  price_amount!: number;

  @ApiProperty()
  @IsString()
  @MaxLength(3)
  currency!: string;

  @ApiProperty()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  inventory_quantity!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  publish?: boolean;
}

export class ReviewAffiliateProductImportDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsEnum(['approve', 'reject'])
  action!: 'approve' | 'reject';

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  catalog_product_id?: string;

  @ApiPropertyOptional({ type: ApprovedCatalogProductDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ApprovedCatalogProductDto)
  catalog_product?: ApprovedCatalogProductDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  rejection_reason?: string;
}
