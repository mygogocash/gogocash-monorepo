import {
  ADMIN_V2_INBOX_BLOCK_REASON_MAX_LENGTH,
  ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE,
  type AdminV2InboxAlertsRequest,
  type AdminV2InboxBlockRequest,
  type AdminV2InboxFollowingRequest,
} from '@gogocash/contracts';
import { Transform } from 'class-transformer';
import { IsBoolean, Length } from 'class-validator';

/**
 * #4273 (BE-08, page 12): the bodies of the v2 inbox's chat-state writes.
 * The route pipe refuses any other key.
 */

/** `POST /admin/customer-inbox/:threadId/following`. */
export class FollowSupportThreadDto implements AdminV2InboxFollowingRequest {
  @IsBoolean()
  following!: boolean;
}

/** `POST /admin/customer-inbox/:threadId/alerts`: `muted` true turns alerts off. */
export class SupportThreadAlertsDto implements AdminV2InboxAlertsRequest {
  @IsBoolean()
  muted!: boolean;
}

/**
 * `POST /admin/customer-inbox/:threadId/block`. `reason` is trimmed first,
 * then held to 1 to 500 characters by one rule with one message, so a
 * missing, blank, non-text or over-long reason answers 400 with
 * `ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE` once.
 */
export class BlockSupportThreadDto implements AdminV2InboxBlockRequest {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Length(1, ADMIN_V2_INBOX_BLOCK_REASON_MAX_LENGTH, {
    message: ADMIN_V2_INBOX_BLOCK_REASON_MESSAGE,
  })
  reason!: string;
}
