import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

import {
  CHANNEL_USAGE_DEFAULT_MONTHS,
  CHANNEL_USAGE_MAX_MONTHS,
} from '../channel-usage.service';

/**
 * Query for `GET /admin/channel-usage`. Every field is decorated because the
 * global pipe runs `forbidNonWhitelisted`; `@Type(() => Number)` turns the
 * querystring `"6"` into a number before `@IsInt` checks it.
 */
export class ChannelUsageQueryDto {
  @ApiPropertyOptional({
    default: CHANNEL_USAGE_DEFAULT_MONTHS,
    minimum: 1,
    maximum: CHANNEL_USAGE_MAX_MONTHS,
    description: 'Asia/Bangkok months to return, newest first.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CHANNEL_USAGE_MAX_MONTHS)
  months?: number;
}
