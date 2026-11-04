import { ApiProperty } from '@nestjs/swagger';
import { Allow } from 'class-validator';

/**
 * #5484: `POST /admin/rewards/key-release` body
 * (`AdminV2RewardKeyReleaseRequest` in packages/contracts/src/admin-v2-rewards.ts).
 * `key` and `reason` are allowed here so the global pipe still refuses any
 * other key (a `user` or an asker named by the client is never read: the
 * server takes both from its own record). RewardKeyReleaseService reads them
 * once, after the actor header and head office, so a bad value answers the
 * contract's single message, never a list of class-validator messages.
 * Declared, so swc makes them own properties that are undefined when not
 * sent: read them with `typeof` or `=== undefined`, never `in`.
 */
export class RewardKeyReleaseDto {
  @ApiProperty({
    description:
      "The reward's key: the single give's Idempotency-Key or a list row's key, 1 to 128 of A-Z a-z 0-9 . _ : -",
    type: String,
    maxLength: 128,
  })
  @Allow()
  key?: unknown;

  @ApiProperty({
    description:
      'Why the reward is dropped: 1 to 200 characters after trimming',
    type: String,
    maxLength: 200,
  })
  @Allow()
  reason?: unknown;
}
