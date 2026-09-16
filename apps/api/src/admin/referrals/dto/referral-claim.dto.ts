import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { REFERRAL_CLAIM_STATUSES } from 'src/user/referral-claim';

export class ReferralClaimQueueDto {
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
}
