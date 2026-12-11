import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { MEMBER_ACTIVITY_MAX_LIMIT } from '../member-activity.service';
import { MEMBER_ACTIVITY_TYPES } from '../member-activity.types';

// page * limit is how many rows each event type reads, so both are bounded.
const MAX_PAGE = 1_000;
const MAX_SEARCH_LENGTH = 100;
const CALENDAR_DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** `?type=a&type=b` arrives as an array, `?type=a,b` as one string. */
function toTypeList({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === '') return undefined;
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((item) =>
    typeof item === 'string'
      ? item
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
      : [item],
  );
}

/**
 * #3477 — `GET /admin/members/:userId/activity` query. The global
 * ValidationPipe (whitelist + forbidNonWhitelisted) refuses any other key.
 * The service checks again that `from`/`to` are real days and in order.
 */
export class MemberActivityQueryDto {
  @ApiPropertyOptional({
    description:
      'One or more event types (repeat the key or separate with commas). Default: every type.',
    enum: MEMBER_ACTIVITY_TYPES,
    isArray: true,
  })
  @IsOptional()
  @Transform(toTypeList)
  @ArrayMaxSize(MEMBER_ACTIVITY_TYPES.length)
  @IsIn(MEMBER_ACTIVITY_TYPES, { each: true })
  type?: string[];

  @ApiPropertyOptional({
    description:
      'First Bangkok calendar day to include, YYYY-MM-DD. A withdrawal rejection is dated by its last update (no rejection time is stored).',
  })
  @IsOptional()
  @Matches(CALENDAR_DAY_SHAPE)
  from?: string;

  @ApiPropertyOptional({
    description: 'Last Bangkok calendar day to include, YYYY-MM-DD.',
  })
  @IsOptional()
  @Matches(CALENDAR_DAY_SHAPE)
  to?: string;

  @ApiPropertyOptional({
    description:
      'Matches the event title, the related record id, the shop name, the wallet adjustment reason, and GoGoPass billing details.',
    maxLength: MAX_SEARCH_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: MEMBER_ACTIVITY_MAX_LIMIT,
    default: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MEMBER_ACTIVITY_MAX_LIMIT)
  limit?: number;
}
