import { USER_LOCALES } from '@gogocash/contracts';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

import {
  NOTIFICATION_ACTIVITY_DEFAULT_LIMIT,
  NOTIFICATION_ACTIVITY_MAX_LIMIT,
} from '../notification-activity.service';

/**
 * Query for `GET /notifications/activity`.
 *
 * Every field is decorated because the global validation pipe runs
 * `forbidNonWhitelisted`: an undecorated property is not merely ignored, it
 * rejects the whole request. `@Type(() => Number)` is what turns the querystring
 * `"2"` into a number before `@IsInt` looks at it.
 */
export class ListNotificationActivityQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    default: NOTIFICATION_ACTIVITY_DEFAULT_LIMIT,
    minimum: 1,
    maximum: NOTIFICATION_ACTIVITY_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(NOTIFICATION_ACTIVITY_MAX_LIMIT)
  limit?: number;

  /**
   * The language the client is rendering in. Optional: omitting it falls back
   * to the stored `User.locale`, which is what every pre-existing caller does.
   * Whitelisted against the shipped locales so an unknown value is a 400 rather
   * than a silent English page.
   */
  @ApiPropertyOptional({ enum: USER_LOCALES })
  @IsOptional()
  @IsIn([...USER_LOCALES])
  locale?: string;
}
