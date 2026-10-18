import { SUPPORT_CHAT_CURSOR_MAX, USER_LOCALES } from '@gogocash/contracts';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Loose outer bound only; the exact cursor shape (charset, <= 64 characters,
 * `ms:objectId`) is checked by the service so a bad cursor gets the stable
 * `INVALID_CURSOR` code.
 */
const CURSOR_PARAM_MAX = 256;

/**
 * Query for `GET /support/chat`. Every field is decorated because the global
 * pipe runs `forbidNonWhitelisted`. Omitting `locale` falls back to
 * `User.locale` (the same rule as `/notifications/updates`).
 */
export class SupportChatLocaleQueryDto {
  @ApiPropertyOptional({ enum: USER_LOCALES })
  @IsOptional()
  @IsIn([...USER_LOCALES])
  locale?: string;
}

/**
 * Query for `GET /support/chat/messages`. `before` and `after` are opaque
 * cursors; giving both is a 400 `CURSOR_CONFLICT`, and a cursor or limit of
 * the wrong shape gets its stable code from the service (`INVALID_CURSOR`,
 * `INVALID_LIMIT`) rather than the generic validation body.
 */
export class SupportChatMessagesQueryDto extends SupportChatLocaleQueryDto {
  @ApiPropertyOptional({ maxLength: SUPPORT_CHAT_CURSOR_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(CURSOR_PARAM_MAX)
  before?: string;

  @ApiPropertyOptional({ maxLength: SUPPORT_CHAT_CURSOR_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(CURSOR_PARAM_MAX)
  after?: string;

  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(8)
  limit?: string;
}
