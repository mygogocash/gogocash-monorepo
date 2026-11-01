import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min, ValidateBy } from 'class-validator';

import {
  ADMIN_V2_GOGOPASS_DEFAULT_LIMIT,
  ADMIN_V2_GOGOPASS_MAX_LIMIT,
  ADMIN_V2_GOGOPASS_MAX_PAGE,
  ADMIN_V2_GOGOPASS_MEMBER_STATUSES,
  ADMIN_V2_GOGOPASS_QUERY_MAX_LENGTH,
  ADMIN_V2_GOGOPASS_QUERY_MESSAGE,
  ADMIN_V2_GOGOPASS_STATUS_MESSAGE,
  type AdminV2GoGoPassMemberStatus,
  type AdminV2GoGoPassMembersQuery,
} from '@gogocash/contracts';

/**
 * C0 controls, DEL and the C1 range. Mongo refuses a NUL in a pattern with a
 * server error, so a search holding one is a 400 instead. A code-point scan,
 * as in `admin/rewards/reward-history-filters.ts`, because a regex over
 * control characters trips `no-control-regex`.
 */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Text of at most 80 characters with no control character (after trimming). */
function isGoGoPassMemberSearch(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.length <= ADMIN_V2_GOGOPASS_QUERY_MAX_LENGTH &&
    !hasControlCharacter(value)
  );
}

/**
 * #4209 (BE-10): `GET /admin/gogopass/members` query, checked in the order
 * q, status, page, limit, before the read.
 *
 * `q` is trimmed first, as the admin mock does; empty is no search. One rule
 * holds it to 80 characters with no control character, so a long, a
 * control-character or a repeated (`?q=a&q=b`) search answers 400 with
 * `ADMIN_V2_GOGOPASS_QUERY_MESSAGE` once. `status` outside the contract's list
 * answers `ADMIN_V2_GOGOPASS_STATUS_MESSAGE`. `page` and `limit` use the
 * pipe's own words. The global pipe (whitelist + forbidNonWhitelisted)
 * refuses any other key.
 */
export class AdminGoGoPassMembersQueryDto implements AdminV2GoGoPassMembersQuery {
  @ApiPropertyOptional({
    description:
      'A member ID (exact) or part of a username, case ignored. Every character matches itself.',
    maxLength: ADMIN_V2_GOGOPASS_QUERY_MAX_LENGTH,
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @ValidateBy({
    name: 'goGoPassMemberSearch',
    validator: {
      validate: isGoGoPassMemberSearch,
      defaultMessage: () => ADMIN_V2_GOGOPASS_QUERY_MESSAGE,
    },
  })
  q?: string;

  @ApiPropertyOptional({ enum: ADMIN_V2_GOGOPASS_MEMBER_STATUSES })
  @IsOptional()
  @IsIn(ADMIN_V2_GOGOPASS_MEMBER_STATUSES, {
    message: ADMIN_V2_GOGOPASS_STATUS_MESSAGE,
  })
  status?: AdminV2GoGoPassMemberStatus;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: ADMIN_V2_GOGOPASS_MAX_PAGE,
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_V2_GOGOPASS_MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: ADMIN_V2_GOGOPASS_MAX_LIMIT,
    default: ADMIN_V2_GOGOPASS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_V2_GOGOPASS_MAX_LIMIT)
  limit?: number;
}
