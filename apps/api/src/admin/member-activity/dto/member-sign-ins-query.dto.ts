import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

import {
  ADMIN_V2_SIGN_INS_DEFAULT_LIMIT,
  ADMIN_V2_SIGN_INS_IP_MESSAGE,
  ADMIN_V2_SIGN_INS_MAX_LIMIT,
  ADMIN_V2_SIGN_INS_MAX_PAGE,
} from '@gogocash/contracts';

/** The activity DTO's day shape; the pipe prints it in its own words. */
const CALENDAR_DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
/** 1 to 45 of 0-9, a-f, A-F, '.' and ':': an IP address or its start. */
const IP_FILTER = /^[0-9A-Fa-f:.]{1,45}$/;

/**
 * #3478: `GET /admin/members/:userId/sign-ins` query, as the contract types it
 * (`AdminV2MemberSignInsQuery`). The global ValidationPipe (whitelist +
 * forbidNonWhitelisted) refuses any other key, and these checks run before
 * the member lookup. The service checks again that `from` and `to` are real
 * days in order, and the reader clamps `page` and `limit` again.
 */
export class MemberSignInsQueryDto {
  @ApiPropertyOptional({
    description: 'First Bangkok calendar day to include, YYYY-MM-DD.',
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
      'An IP address or its start, for example 203.0.113.; compared without case.',
    maxLength: 45,
  })
  @IsOptional()
  @Matches(IP_FILTER, { message: ADMIN_V2_SIGN_INS_IP_MESSAGE })
  ip?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: ADMIN_V2_SIGN_INS_MAX_PAGE,
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_V2_SIGN_INS_MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: ADMIN_V2_SIGN_INS_MAX_LIMIT,
    default: ADMIN_V2_SIGN_INS_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_V2_SIGN_INS_MAX_LIMIT)
  limit?: number;
}
