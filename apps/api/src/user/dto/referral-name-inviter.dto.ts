import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

import {
  NAME_MY_INVITER_SOURCES,
  type NameMyInviterSource,
} from '../referral-code-entry';

/**
 * "Who invited you?" — the friend's own answer (owner call 2026-09-17).
 *
 * Who is answering comes from the bearer, never from the body: a
 * body that could also carry the friend would let anybody name an inviter for
 * somebody else's account, which is the exact hole this question exists to
 * close.
 *
 * Deliberately not `@IsIn` on any code list and not a format check. Codes are
 * folded and looked up server-side by `normalizeReferralCode`, and a wrong code
 * is a row we WANT — it is the evidence the owner asked us to keep. Rejecting
 * it at the edge would throw away the thing worth having.
 *
 * The length bound guards against a pasted page, nothing more.
 */
export class NameMyInviterDto {
  @ApiProperty({
    description: 'The invite code the friend was given',
    example: 'K7M2QX',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  code: string;

  /**
   * Which screen asked, recorded on the evidence row. Optional so existing
   * callers are unchanged; a value outside the list is refused rather than
   * stored, because it is a label we chose, not something the member types.
   */
  @ApiPropertyOptional({
    description: 'Where the app asked the question',
    enum: NAME_MY_INVITER_SOURCES,
  })
  @IsOptional()
  @IsIn(NAME_MY_INVITER_SOURCES)
  source?: NameMyInviterSource;
}
