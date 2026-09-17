import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';

import {
  REFERRAL_CLAIM_METHODS,
  type ReferralClaimMethod,
} from '../referral-claim';

/**
 * "I invited this friend" — the friend the inviter is naming.
 *
 * TWO FIELDS, on purpose. Who is filing comes from the bearer, and the decision
 * comes from an operator. A body that could also carry the inviter, a status,
 * or a decision would be a body that lets a member file approved claims on
 * other people's accounts.
 *
 * `method` is what the inviter said the value IS, not a guess we make from its
 * shape. Sniffing would mean a mistyped email silently becoming a failed User
 * ID lookup, and the member reading a refusal about the wrong thing.
 *
 * The length bound is a guard against a pasted page, not a format check — the
 * real shape is decided by `referralFriendQuery`.
 */
export class FileReferralClaimDto {
  @ApiProperty({
    description: 'Which detail of their friend the inviter is giving',
    enum: REFERRAL_CLAIM_METHODS,
    example: 'email',
  })
  @IsIn(REFERRAL_CLAIM_METHODS as readonly string[])
  method: ReferralClaimMethod;

  @ApiProperty({
    description: 'The friend’s email, phone number, or User ID',
    example: 'friend@example.com',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  value: string;
}
