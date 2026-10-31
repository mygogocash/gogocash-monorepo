import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import {
  TRACKING_TEST_ORDER_PLATFORMS,
  TRACKING_TEST_ORDER_RESULTS,
  type TrackingTestOrderPlatform,
  type TrackingTestOrderResult,
} from '../schemas/tracking-test-order.schema';

/** For example `1.0.12 (49)` or `1.0.13-preview`: starts with a letter or digit. */
export const APP_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z .()+_-]{0,31}$/;
/** A partner record id as the admin shows it (#3110: up to 16 digits). */
export const CONVERSION_ID_PATTERN = /^\d{1,16}$/;

/** Body of POST /admin/tracking-test-orders (#3133 B4). */
export class CreateTrackingTestOrderDto {
  @IsISO8601()
  tested_at: string;

  @IsIn([...TRACKING_TEST_ORDER_PLATFORMS])
  platform: TrackingTestOrderPlatform;

  @IsString()
  @Matches(APP_VERSION_PATTERN)
  app_version: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  device?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  shop_name: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  offer_id?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  order_number?: string;

  @IsOptional()
  @IsIn([...TRACKING_TEST_ORDER_RESULTS])
  result?: TrackingTestOrderResult;

  @IsOptional()
  @IsString()
  @Matches(CONVERSION_ID_PATTERN)
  conversion_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Body of PATCH /admin/tracking-test-orders/:id/result (#3133 B4). */
export class UpdateTrackingTestOrderResultDto {
  @IsIn([...TRACKING_TEST_ORDER_RESULTS])
  result: TrackingTestOrderResult;

  /** A partner record id to link, or `null` to clear the link (#3133). */
  @IsOptional()
  @IsString()
  @Matches(CONVERSION_ID_PATTERN)
  conversion_id?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
