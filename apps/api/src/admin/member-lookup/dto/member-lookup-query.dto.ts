import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Length } from 'class-validator';

import {
  ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH,
  type AdminV2MemberLookupQuery,
} from '@gogocash/contracts';

/**
 * #4363 (BE-05): `GET /admin/members/lookup` query. `q` is trimmed first, as
 * the admin mock does, then held to 1 to 254 characters by one rule with one
 * message, so a missing, blank, repeated (`?q=a&q=b`) or over-long `q`
 * answers 400 with `ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE` once. The global
 * pipe refuses any other key.
 */
export class MemberLookupQueryDto implements AdminV2MemberLookupQuery {
  @ApiProperty({
    description: 'A member ID, an email or a phone number. Exact matches only.',
    maxLength: ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Length(1, ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH, {
    message: ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE,
  })
  q!: string;
}
