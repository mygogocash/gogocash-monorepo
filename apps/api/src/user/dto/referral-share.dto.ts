import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

import { REFERRAL_SHARE_CHANNELS } from '../referral-share';

/**
 * Body of `POST /user/referral-share`.
 *
 * ONE field, and that is the point. Who is sharing comes from the bearer, and
 * the code comes from their own account — neither is the client's to assert.
 * Accepting a referrer id here would let any signed-in member write sends into
 * somebody else's funnel; accepting a code would let them write into any code
 * at all. Only the channel is genuinely something the server cannot know.
 */
export class ReportReferralShareDto {
  @ApiProperty({
    description: 'How the member sent their link.',
    enum: REFERRAL_SHARE_CHANNELS,
    example: 'facebook',
  })
  @IsIn(REFERRAL_SHARE_CHANNELS)
  channel: string;
}
