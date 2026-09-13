import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, Matches } from 'class-validator';

import { ADMIN_NOTIFICATION_KEY_PATTERN } from '../admin-notification-key';

export class MarkAdminNotificationsReadDto {
  @ApiProperty({
    type: [String],
    example: ['w:507f1f77bcf86cd799439011'],
    description:
      'Inbox item keys to mark read. Prefixes: w withdrawal, o offer, s stuck reservation, c on-hold conversion, m missing-order claim. Ids are 24-hex ObjectIds or 64-hex reservation hashes.',
  })
  @IsArray()
  @ArrayNotEmpty()
  // Bounded so one request cannot fan out into an unbounded number of upserts.
  // Matches the inbox `limit` ceiling with headroom for a full "read all".
  @ArrayMaxSize(200)
  // Validated at the boundary, not downstream: an unparsable key would otherwise
  // become a row in the read-state collection that matches no real item.
  // Must stay in lockstep with ADMIN_NOTIFICATION_KEY_PATTERN — the bell now
  // emits s:/c:/m: keys, and a w:/o:-only rule 400s mark-read for those rows.
  @Matches(ADMIN_NOTIFICATION_KEY_PATTERN, {
    each: true,
    message:
      'each key must be w|o|s|c|m:<24-hex or 64-hex> matching ADMIN_NOTIFICATION_KEY_PATTERN',
  })
  keys: string[];
}
