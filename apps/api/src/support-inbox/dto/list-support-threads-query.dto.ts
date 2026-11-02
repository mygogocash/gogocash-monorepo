import {
  ADMIN_V2_INBOX_SEARCH_MAX_LENGTH,
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  SUPPORT_CHANNELS,
  SUPPORT_CHAT_CURSOR_MAX,
  SUPPORT_THREAD_STATUSES,
  type SupportChannel,
  type SupportThreadStatus,
} from '@gogocash/contracts';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

/**
 * `GET /admin/customer-inbox`. Without `paged=1` only the legacy `limit`
 * applies and the response stays the legacy array. With `paged=1` the
 * filters and cursor apply and the response is `{ items, next_cursor }`.
 */
export class ListSupportThreadsQueryDto {
  @IsOptional()
  @IsIn(['1'])
  paged?: '1';

  /**
   * Legacy: any numeric string, clamped to 1..100 (unchanged). With
   * `paged=1` it must be an integer 1..50 (checked in `parseSupportPageLimit`).
   */
  @IsOptional()
  @IsString()
  @MaxLength(8)
  limit?: string;

  @IsOptional()
  @IsIn(SUPPORT_CHANNELS)
  channel?: SupportChannel;

  @IsOptional()
  @IsIn(SUPPORT_THREAD_STATUSES)
  status?: SupportThreadStatus;

  @IsOptional()
  @IsIn(['1'])
  unanswered?: '1';

  @IsOptional()
  @IsString()
  @MaxLength(SUPPORT_CHAT_CURSOR_MAX)
  @Matches(/^[A-Za-z0-9_-]+$/)
  cursor?: string;

  /**
   * #4273 (v2 inbox): trimmed first, as the admin mock does, then 1 to 100
   * characters by one rule with one message, so a blank, repeated or
   * over-long `search` answers 400 with `ADMIN_V2_INBOX_SEARCH_MESSAGE` once.
   * Applies with `paged=1` like the other filters, and to every side-menu
   * count. Never logged: the access log keeps its kind and length only.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Length(1, ADMIN_V2_INBOX_SEARCH_MAX_LENGTH, {
    message: ADMIN_V2_INBOX_SEARCH_MESSAGE,
  })
  search?: string;
}
