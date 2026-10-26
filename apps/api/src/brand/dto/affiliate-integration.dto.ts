import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export const AFFILIATE_INTEGRATION_SOURCES = [
  'involve',
  'optimise',
  'accesstrade',
  'impact',
  'manual',
] as const;
export type AffiliateIntegrationSource =
  (typeof AFFILIATE_INTEGRATION_SOURCES)[number];

export class CreateAffiliateIntegrationDto {
  @ApiProperty({ enum: AFFILIATE_INTEGRATION_SOURCES })
  @IsEnum(AFFILIATE_INTEGRATION_SOURCES)
  source!: AffiliateIntegrationSource;

  @ApiProperty({ enum: ['manual', 'managed'] })
  @IsEnum(['manual', 'managed'])
  sync_mode!: 'manual' | 'managed';

  /** Required for managed attachments; must name a discovered local candidate. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  integration_id?: string;

  /** Required for a manual integration; the backend validates its URL safety. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_tld: false })
  tracking_link?: string;

  @ApiPropertyOptional({ type: [String], example: ['Thailand'] })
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

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  route_enabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(16)
  currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  commission_store?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  max_cap?: number;

  /**
   * #3112: the admin's "Partner allows cashback" answer for a managed
   * candidate. Attaching puts the candidate live, so it needs an answer, sent
   * here or already stored. It is saved only while the candidate is
   * unanswered; a different stored answer is changed on the brand page.
   */
  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  cashback_allowed?: boolean;

  /** Display-only provider label for a manual URL; never a provider identity. */
  @ApiPropertyOptional({ example: 'involve_asia' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  affiliate_network_id?: string;
}

export class UpdateAffiliateIntegrationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUrl({ require_tld: false })
  tracking_link?: string;

  /** `null` is validated, not skipped: only an absent field is left out (#3825). */
  @ApiPropertyOptional({ enum: ['available', 'unavailable', 'unknown'] })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(['available', 'unavailable', 'unknown'])
  partner_availability?: 'available' | 'unavailable' | 'unknown';

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  approved?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  commission_store?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  max_cap?: number;
}

export class UpsertBrandRouteDto {
  @ApiProperty()
  @IsMongoId()
  integration_id!: string;

  @ApiProperty({ example: 'Thailand' })
  @IsString()
  @MaxLength(120)
  country!: string;

  @ApiProperty({ minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priority!: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
