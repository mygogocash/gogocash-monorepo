import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength } from 'class-validator';

import { REFERRAL_LINK_SHAPES } from '../referral-link-open';

/**
 * Body of `POST /user/referral-link-open` (#2608, corrected by #2739).
 *
 * Two fields, because only two are the client's to report. Whether the code
 * resolves to a member is decided server-side — it is the bad-link signal, the
 * most load-bearing column in the funnel, and this endpoint is unauthenticated,
 * so accepting it from the body would let anyone assert whichever answer they
 * liked.
 *
 * `link_shape` cannot be derived server-side at all: a LINE arrival has its code
 * unwrapped from `liff.state` on the device, and by the time the value lands
 * here it is indistinguishable from an ordinary `ref`.
 */
export class ReportReferralLinkOpenDto {
  @ApiProperty({
    description:
      'The invite value exactly as the link carried it — a six-character code, or the inviter id from a legacy link.',
    example: 'K7M2QX',
    maxLength: 64,
  })
  @IsString()
  // Bounded well above both real shapes (6 and 24) so junk cannot be streamed
  // at Mongo, while leaving room for percent-encoding slack.
  @MaxLength(64)
  value: string;

  @ApiProperty({
    description: 'How the invite arrived. Only the client can observe this.',
    enum: REFERRAL_LINK_SHAPES,
    example: 'ref',
  })
  @IsIn(REFERRAL_LINK_SHAPES)
  link_shape: string;
}
