import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { INVOLVE_SHOP_TYPES } from '../schemas/involve-shop.schema';

// #586 REQ-API-1 — GET /explore/shops query. Global ValidationPipe
// (transform + whitelist + forbidNonWhitelisted) coerces types and 400s on
// unknown/invalid params.
export class ExploreShopsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  country?: string;

  @IsOptional()
  @IsEnum(INVOLVE_SHOP_TYPES)
  shopType?: (typeof INVOLVE_SHOP_TYPES)[number];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  cashbackMin?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  // #503 — scope the rail to one platform brand's shops (brand-detail page).
  @IsOptional()
  @IsMongoId()
  platformOfferId?: string;

  // GoGoLink — exact Involve `shop_id` lookup from a Shopee product URL.
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  shopId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  // lowest_cashback: the app's shop page sorts lowest to highest too (owner, 2026-10-11).
  @IsOptional()
  @IsEnum(['highest_cashback', 'lowest_cashback', 'latest'])
  sort?: 'highest_cashback' | 'lowest_cashback' | 'latest';
}

// #586 REQ-API-2 — GET /explore/deals query.
export class ExploreDealsQueryDto {
  // #1912 — vouchers from every configured market share one collection, so the
  // deal surface is market-scoped exactly like /explore/shops. Accepts either
  // spelling (ISO-2 "VN" from the app, or Involve's "Vietnam"); omitted means
  // the default market.
  //
  // #1919 review — this param is the ONLY market signal the endpoint has (it is
  // public and unauthenticated), so a client that omits it gets Thailand no
  // matter who the member is. A market Involve Xtra does not serve resolves to
  // an EMPTY page, never the default market's rows: an empty non-TH deal rail
  // is correct, a Thai voucher on a VN rail is the bug.
  @IsOptional()
  @IsString()
  @MaxLength(60)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;

  // #503 — scope the rail to one platform brand's deals (brand-detail page).
  @IsOptional()
  @IsMongoId()
  platformOfferId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
