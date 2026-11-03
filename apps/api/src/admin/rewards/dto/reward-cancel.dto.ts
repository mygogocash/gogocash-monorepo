import { ApiProperty } from '@nestjs/swagger';
import { Allow } from 'class-validator';

/**
 * #3504 S2b: `POST /admin/rewards/scheduled/:id/cancel` body
 * (`AdminV2RewardCancelRequest` in packages/contracts/src/admin-v2-rewards.ts).
 * `reason` is allowed here so the global pipe still refuses any other key;
 * ScheduledRewardCancelService reads it once, after the actor header, head
 * office and the id, so a bad reason answers the contract's single message,
 * never a list of class-validator messages. Declared, so swc makes it an own
 * property that is undefined when not sent: read it with `typeof` or
 * `=== undefined`, never `in`.
 */
export class RewardCancelDto {
  @ApiProperty({
    description: 'Why it is cancelled: 1 to 200 characters after trimming',
    type: String,
    maxLength: 200,
  })
  @Allow()
  reason?: unknown;
}
