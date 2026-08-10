import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsPositive,
  IsString,
  Max,
  MaxLength,
} from 'class-validator';

import {
  MAX_ADMIN_POINT_GRANT,
  MAX_ADMIN_POINT_NAME_LENGTH,
  MAX_ADMIN_POINT_RECIPIENT_LENGTH,
} from '../admin-point-grant';

export class CreatePointDto {}

/**
 * Admin points grant. Field names mirror the Next.js mock this replaces
 * (apps/admin mockApiCore point/admin-create-point), so the web form and the
 * native screen rewire with no shape change.
 *
 * Deliberately NARROWER than the mock:
 *   - `point_amount` must be a WHOLE number. A point has no minor unit and the
 *     balance is an unrounded `sum(add) - sum(remove)` aggregation, so a
 *     fractional grant would accumulate binary-float error.
 *   - no `type` field: a grant is always `add`. A client-selectable `remove`
 *     would be a clawback, which is a different authority with different
 *     reversal semantics (see `removePointsFromUser`).
 *   - no `action` field: the ledger action is derived from `point_name` and
 *     namespaced, so an operator cannot write a reserved action that referral
 *     accounting or the quest projection would treat as its own payout.
 *
 * The service re-validates every field, so a bypassed pipe cannot widen the
 * grant.
 */
export class AdminCreatePointDto {
  @ApiProperty({ description: 'Operator label for the grant' })
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @MaxLength(MAX_ADMIN_POINT_NAME_LENGTH)
  point_name: string;

  @ApiProperty({
    description: 'Whole number of points to credit',
    maximum: MAX_ADMIN_POINT_GRANT,
  })
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  @Max(MAX_ADMIN_POINT_GRANT)
  point_amount: number;

  @ApiProperty({
    description: 'Recipient: member id, email address, or Thai mobile number',
  })
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @MaxLength(MAX_ADMIN_POINT_RECIPIENT_LENGTH)
  user: string;
}
