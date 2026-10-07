import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, MinLength } from 'class-validator';

import { REJECTION_REASON_TYPES } from '../rejection-reason.types';

/**
 * #3131 — HQ map of an unmapped partner note onto one of the six reason types.
 */
export class MapRejectionReasonDto {
  @ApiProperty({
    description: 'Partner affiliate_remarks text to map',
    minLength: 1,
  })
  @IsString()
  @MinLength(1)
  note!: string;

  @ApiProperty({
    description: 'One of the six frozen rejection reason types',
    enum: [...REJECTION_REASON_TYPES],
  })
  @IsIn([...REJECTION_REASON_TYPES])
  reason_type!: (typeof REJECTION_REASON_TYPES)[number];
}
