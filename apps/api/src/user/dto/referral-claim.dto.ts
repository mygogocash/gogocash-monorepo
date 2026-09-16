import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * "Somebody invited me" — the invite the member is naming.
 *
 * ONE FIELD, on purpose. Who is claiming comes from the bearer, and the
 * decision comes from an operator. A body that could also carry the claimant,
 * a status, or an inviter id would be a body that lets a member file approved
 * claims for other people.
 *
 * The length bound is a guard against a pasted page, not a format check: the
 * real shape is decided by the funnel's own normaliser, which accepts both a
 * six-character code and a full invite id because both reach us in the wild.
 */
export class FileReferralClaimDto {
  @ApiProperty({
    description: 'The invite code or link id the member was given',
    example: 'K7M2QX',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  value: string;
}
