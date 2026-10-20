import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { SHOP_MARKETPLACES, type ShopMarketplace } from '../shop-link.rules';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

const COUNTRY = /^[A-Z]{2}$/;
const COUNTRY_MESSAGE = 'country must be a 2-letter code, e.g. TH';

export class ListShopLinksQueryDto {
  @ApiPropertyOptional({ enum: SHOP_MARKETPLACES })
  @IsOptional()
  @IsIn(SHOP_MARKETPLACES)
  marketplace?: ShopMarketplace;

  @ApiPropertyOptional({ description: 'ISO-2 country, e.g. TH' })
  @IsOptional()
  @Transform(upper)
  @Matches(COUNTRY, { message: COUNTRY_MESSAGE })
  country?: string;

  @ApiPropertyOptional({ description: 'Shop name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsOptional()
  @IsIn(['true', 'false'])
  enabled?: 'true' | 'false';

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

export class ShopLinkProgrammesQueryDto {
  @ApiProperty({ enum: SHOP_MARKETPLACES })
  @IsIn(SHOP_MARKETPLACES)
  marketplace!: ShopMarketplace;

  @ApiProperty({ description: 'ISO-2 country, e.g. TH' })
  @Transform(upper)
  @Matches(COUNTRY, { message: COUNTRY_MESSAGE })
  country!: string;
}

export class CreateShopLinkDto {
  @ApiProperty({ description: 'Shop name shown to admins and customers' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Enter the shop name.' })
  @MaxLength(120)
  shop_name!: string;

  @ApiProperty({ enum: SHOP_MARKETPLACES })
  @IsIn(SHOP_MARKETPLACES, { message: 'Pick Shopee or Lazada.' })
  marketplace!: ShopMarketplace;

  @ApiProperty({ description: 'ISO-2 country, e.g. TH' })
  @Transform(upper)
  @Matches(COUNTRY, { message: COUNTRY_MESSAGE })
  country!: string;

  @ApiProperty({ description: "The shop's own page on the marketplace" })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Paste the shop link.' })
  @MaxLength(500)
  shop_url!: string;

  @ApiProperty({ description: 'Customer cashback in percent, e.g. 2.5' })
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false },
    { message: 'Cashback rate must be a number with at most 2 decimals.' },
  )
  @Min(0, { message: 'Cashback rate cannot be below 0%.' })
  @Max(100, { message: 'Cashback rate cannot be above 100%.' })
  cashback_rate!: number;

  @ApiProperty({ description: 'The programme (offer) the link goes through' })
  @IsMongoId({ message: 'Pick the programme this shop goes through.' })
  offer_id!: string;

  @ApiPropertyOptional({ description: 'https image URL; null clears it' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  logo_url?: string | null;

  @ApiPropertyOptional({ description: 'Xtra start date; null clears it' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString({}, { message: 'Xtra start must be a date.' })
  xtra_valid_from?: string | null;

  @ApiPropertyOptional({ description: 'Xtra end date; null clears it' })
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString({}, { message: 'Xtra end must be a date.' })
  xtra_valid_until?: string | null;

  @ApiPropertyOptional({ description: 'Defaults to off' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** Every field optional; the saved result is checked as a whole again. */
export class UpdateShopLinkDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Enter the shop name.' })
  @MaxLength(120)
  shop_name?: string;

  @ApiPropertyOptional({ enum: SHOP_MARKETPLACES })
  @IsOptional()
  @IsIn(SHOP_MARKETPLACES, { message: 'Pick Shopee or Lazada.' })
  marketplace?: ShopMarketplace;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(upper)
  @Matches(COUNTRY, { message: COUNTRY_MESSAGE })
  country?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Paste the shop link.' })
  @MaxLength(500)
  shop_url?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false },
    { message: 'Cashback rate must be a number with at most 2 decimals.' },
  )
  @Min(0, { message: 'Cashback rate cannot be below 0%.' })
  @Max(100, { message: 'Cashback rate cannot be above 100%.' })
  cashback_rate?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId({ message: 'Pick the programme this shop goes through.' })
  offer_id?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  logo_url?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString({}, { message: 'Xtra start must be a date.' })
  xtra_valid_from?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString({}, { message: 'Xtra end must be a date.' })
  xtra_valid_until?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** #2835 — Xtra import: Commissions Xtra shops for one country. */
export class PreviewXtraImportDto {
  @ApiProperty({ description: 'ISO-2 country, e.g. TH' })
  @Transform(upper)
  @Matches(COUNTRY, { message: COUNTRY_MESSAGE })
  country!: string;
}

export class ApplyXtraImportDto extends PreviewXtraImportDto {
  @ApiProperty({
    description:
      'plan_hash of the preview the admin approved; the import is refused if the plan changed since',
  })
  @IsString()
  @Matches(/^[a-f0-9]{64}$/, { message: 'plan_hash must come from a preview.' })
  plan_hash!: string;

  @ApiProperty({ description: 'Must be true: the admin confirmed the preview' })
  @Equals(true, { message: 'Confirm the import to apply it.' })
  confirm!: boolean;
}
