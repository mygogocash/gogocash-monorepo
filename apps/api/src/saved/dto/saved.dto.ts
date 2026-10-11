import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Saved shops / saved products request shapes. The global ValidationPipe
 * (transform + whitelist + forbidNonWhitelisted) coerces types and answers 400
 * on anything invalid or unknown, before the service is reached.
 */

/** Product refs are the app's product ids for now (e.g. `earbuds`). */
export const SAVED_PRODUCT_REF_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Page size cap, same as `/explore/shops`; the service default is 100. */
const MAX_LIMIT = 100;
/** A member keeps at most 500 of each kind, so no page past 500 can hold anything. */
const MAX_PAGE = 500;

export class SavedShopParamsDto {
  // Involve `shopId`, the same id `/explore/shops` rows carry. Bounded to a
  // safe integer so its string ref is always plain digits.
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  shopId!: number;
}

export class SavedProductParamsDto {
  @IsString()
  @Matches(SAVED_PRODUCT_REF_PATTERN)
  ref!: string;
}

export class SavedProductsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT)
  limit?: number;
}

export class SavedShopsQueryDto extends SavedProductsQueryDto {
  // Market scope for the joined shop rows, either spelling ("TH" or
  // "Thailand"); omitted means Thailand, as on `/explore/shops`.
  @IsOptional()
  @IsString()
  @MaxLength(60)
  country?: string;
}
