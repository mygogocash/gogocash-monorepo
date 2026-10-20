import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { REFERRAL_CLAIM_STATUSES } from 'src/user/referral-claim';

export class ReferralClaimQueueDto {
  /**
   * `pending` (the default) is the Waiting tab: every claim a person still
   * has to decide, whether or not an account matched (`pending` and
   * `unmatched`, #3672). Each row carries its own stored status.
   */
  @ApiPropertyOptional({ enum: REFERRAL_CLAIM_STATUSES, default: 'pending' })
  @IsOptional()
  @IsIn(REFERRAL_CLAIM_STATUSES as unknown as string[])
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  page?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  limit?: string;
}

/**
 * One operator's decision on one claim.
 *
 * `approve` is a boolean rather than a status string on purpose: a body that
 * could name any status would be a body that could set a claim back to pending,
 * or to a state nothing else in the system produces.
 *
 * WHO decided is never in the body. It comes from the operator's own session,
 * because this field is the audit trail for a change to who earns from whom.
 */
export class DecideReferralClaimDto {
  @ApiProperty({ description: 'True to approve, false to reject' })
  @IsBoolean()
  approve: boolean;

  @ApiPropertyOptional({ description: 'Why, in the operator’s own words' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /**
   * The friend's User ID, for approving a report no account matched when it
   * was sent (`unmatched`, #3672): the account the operator found by hand.
   * Ignored for a claim that already names its friend.
   */
  @ApiPropertyOptional({
    description:
      'For a report no account matched: the User ID of the friend found by hand',
  })
  @IsOptional()
  @IsMongoId()
  friend_id?: string;
}
