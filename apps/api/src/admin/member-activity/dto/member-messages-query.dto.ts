import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

import {
  ADMIN_V2_MEMBER_MESSAGE_CHANNELS,
  ADMIN_V2_MEMBER_MESSAGES_DEFAULT_LIMIT,
  ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT,
  ADMIN_V2_MEMBER_MESSAGES_MAX_PAGE,
  type AdminV2MemberMessageChannel,
} from '@gogocash/contracts';

/**
 * #5723 slice 2.4: `GET /admin/members/:userId/messages` query, as the
 * contract types it (`AdminV2MemberMessagesQuery`). The global ValidationPipe
 * (whitelist + forbidNonWhitelisted) refuses any other key, and these checks
 * run before the member lookup. The reader clamps `page` and `limit` again
 * and reads a channel outside the list as no filter.
 */
export class MemberMessagesQueryDto {
  @ApiPropertyOptional({
    description: 'Only the rows on this channel.',
    enum: ADMIN_V2_MEMBER_MESSAGE_CHANNELS,
  })
  @IsOptional()
  @IsString()
  @IsIn(ADMIN_V2_MEMBER_MESSAGE_CHANNELS)
  channel?: AdminV2MemberMessageChannel;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: ADMIN_V2_MEMBER_MESSAGES_MAX_PAGE,
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_V2_MEMBER_MESSAGES_MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT,
    default: ADMIN_V2_MEMBER_MESSAGES_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_V2_MEMBER_MESSAGES_MAX_LIMIT)
  limit?: number;
}
