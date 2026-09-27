import {
  SUPPORT_CHANNELS,
  SUPPORT_CHAT_CURSOR_MAX,
  SUPPORT_THREAD_STATUSES,
  type SupportChannel,
  type SupportThreadStatus,
} from '@gogocash/contracts';
import {
  IsIn,
  IsOptional,
  IsString,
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
}
