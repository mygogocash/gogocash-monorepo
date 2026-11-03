import { ApiProperty } from '@nestjs/swagger';
import { Allow } from 'class-validator';

/**
 * #3504 S1: `POST /admin/rewards/give` body (`AdminV2RewardGiveRequest` in
 * packages/contracts/src/admin-v2-rewards.ts). `rows` is allowed here so the
 * global pipe still refuses any other key; the rows are read once, by the
 * contract's `adminV2RewardListProblem` in RewardListService, after the
 * switch, the idempotency index and head office, so a bad row answers the
 * contract's single "Row N: ..." 400, never a list of class-validator
 * messages. No `@Type` or `@ValidateNested`: the rows stay plain objects, so
 * the contract's unknown-field check sees exactly the keys that were sent.
 */
export class RewardGiveDto {
  @ApiProperty({
    description:
      '1 to 50 rewards, each { key, user, reward_kind, reason, reference?, amount, currency, pay_at? }',
    type: Object,
    isArray: true,
  })
  @Allow()
  rows?: unknown;
}
