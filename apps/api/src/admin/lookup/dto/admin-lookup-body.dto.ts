import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Matches } from 'class-validator';

import {
  ADMIN_V2_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH,
  ADMIN_V2_LOOKUP_MIN_QUERY_LENGTH,
  ADMIN_V2_LOOKUP_QUERY_PATTERN,
  type AdminV2LookupRequest,
} from '@gogocash/contracts';

/**
 * #5796 slice 2: the `POST /admin/lookup` body. `q` is trimmed first, as the
 * admin mock does, then held to 3 to 120 characters with no control
 * character by one rule with one message, so a missing, blank, short, long,
 * array or number `q` answers 400 with `ADMIN_V2_LOOKUP_INVALID_MESSAGE` once
 * (`Matches` refuses anything that is not a string). The global pipe refuses
 * any other key.
 */
export class AdminLookupBodyDto implements AdminV2LookupRequest {
  @ApiProperty({
    description:
      'A name, username, email or phone number (a member), or an order number or ID (a record). Trimmed; 3 to 120 characters.',
    minLength: ADMIN_V2_LOOKUP_MIN_QUERY_LENGTH,
    maxLength: ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Matches(ADMIN_V2_LOOKUP_QUERY_PATTERN, {
    message: ADMIN_V2_LOOKUP_INVALID_MESSAGE,
  })
  q!: string;
}
