import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength } from 'class-validator';

import { CLIENT_REPORTABLE_REFERRAL_STEPS } from '../referral-visit';

/**
 * Body of `POST /user/referral-step`.
 *
 * The invite the friend is walking through, and how far they just got. Both are
 * things only the browser can observe — the server sees one request at a time
 * and cannot tell a banner being shown from a button being tapped.
 *
 * `step` is restricted to `CLIENT_REPORTABLE_REFERRAL_STEPS` rather than the
 * full vocabulary. That list is the security boundary of this endpoint: it is
 * public, and a caller able to claim `signup_completed` could manufacture
 * members in the funnel who never created an account.
 */
export class ReportReferralStepDto {
  @ApiProperty({
    description:
      'The invite value exactly as the link carried it — the same value the landing beacon reported.',
    example: 'K7M2QX',
    maxLength: 64,
  })
  @IsString()
  // Bounded well above both real shapes (6 and 24), matching the landing
  // beacon, so junk cannot be streamed at Mongo.
  @MaxLength(64)
  value: string;

  @ApiProperty({
    description: 'How far the friend just got.',
    enum: CLIENT_REPORTABLE_REFERRAL_STEPS,
    example: 'consent_accepted',
  })
  @IsIn(CLIENT_REPORTABLE_REFERRAL_STEPS)
  step: string;
}
