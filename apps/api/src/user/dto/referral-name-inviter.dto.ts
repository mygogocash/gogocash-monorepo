import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * "Who invited you?" — the friend's own answer (owner call 2026-09-17).
 *
 * ONE FIELD. Who is answering comes from the bearer, never from the body: a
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
}
