import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, Matches } from 'class-validator';

export class MarkAdminNotificationsReadDto {
  @ApiProperty({
    type: [String],
    example: ['w:507f1f77bcf86cd799439011'],
    description:
      'Inbox item keys to mark read. `w:<24-hex>` for a withdrawal, `o:<24-hex>` for an offer.',
  })
  @IsArray()
  @ArrayNotEmpty()
  // Bounded so one request cannot fan out into an unbounded number of upserts.
  // Matches the inbox `limit` ceiling with headroom for a full "read all".
  @ArrayMaxSize(200)
  // Validated at the boundary, not downstream: an unparsable key would otherwise
  // become a row in the read-state collection that matches no real item.
  @Matches(/^[wo]:[0-9a-f]{24}$/, {
    each: true,
    message:
      'each key must be w:<24-hex> for a withdrawal or o:<24-hex> for an offer',
  })
  keys: string[];
}
