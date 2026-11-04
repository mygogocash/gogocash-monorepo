import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  ADMIN_V2_BRAND_SHOP_SLUG_MAX_LENGTH,
  type AdminV2BrandCountriesRequest,
  type AdminV2BrandShopSlugCheckQuery,
} from '@gogocash/contracts';

/**
 * `PUT /brand/:id/countries` (#4365). Each entry is checked by the service
 * against the country registry, so a bad entry answers the contract's
 * "Pick a country as an ISO-2 code, e.g. TH." rather than a type message.
 */
export class BrandCountriesDto implements AdminV2BrandCountriesRequest {
  @ApiProperty({
    type: [String],
    description: 'ISO-2 codes in order; empty = worldwide.',
    example: ['TH', 'VN'],
  })
  @IsArray()
  @ArrayMaxSize(250)
  countries!: string[];
}

/** `GET /brand/shop-slug-check?slug=&brand_id=` (#4365). */
export class BrandShopSlugCheckQueryDto implements AdminV2BrandShopSlugCheckQuery {
  @ApiProperty({ maxLength: ADMIN_V2_BRAND_SHOP_SLUG_MAX_LENGTH })
  @IsString()
  @MaxLength(ADMIN_V2_BRAND_SHOP_SLUG_MAX_LENGTH)
  slug!: string;

  @ApiPropertyOptional({
    description: 'The brand being edited, so its own slug reads as free.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  brand_id?: string;
}
