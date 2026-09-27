import { SUPPORT_CHAT_CURSOR_MAX } from '@gogocash/contracts';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/**
 * `GET /admin/customer-inbox/:threadId`. Without `paged=1` the full legacy
 * message list is returned; with it, the newest `limit` messages older than
 * `before`, plus `next_before`.
 */
export class GetSupportThreadQueryDto {
  @IsOptional()
  @IsIn(['1'])
  paged?: '1';

  @IsOptional()
  @IsString()
  @MaxLength(SUPPORT_CHAT_CURSOR_MAX)
  @Matches(/^[A-Za-z0-9_-]+$/)
  before?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  limit?: string;
}
