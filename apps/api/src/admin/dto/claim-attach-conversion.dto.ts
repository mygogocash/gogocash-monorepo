import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Attach a member to one held `unattributed_manual_link` conversion via the
 * missing-order claim path (#3103 / #3108).
 *
 * One conversion per request — same shape as release-quarantined-conversion.
 * Reassigning an untagged Involve row is a judgement call and must not be
 * swept in bulk.
 */
export class ClaimAttachConversionDto {
  @ApiProperty({
    description:
      'The `conversion_id` of the quarantined untagged row. Not the Mongo _id.',
    example: '787184292',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  conversion_id: string;

  @ApiProperty({
    description:
      'Member Mongo ObjectId (24 hex) who filed the missing-order claim.',
    example: '69633368bff67c7fc8e5c7c2',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(24)
  @MaxLength(24)
  user_id: string;

  @ApiProperty({
    required: false,
    description:
      'Merchant order number from the claim, stored on the conversion forensics.',
    example: '1118418530280252',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(120)
  order_id?: string;

  @ApiProperty({
    required: false,
    description:
      'Why this member was attached. Stored on the conversion and admin activity.',
    example:
      'Owner decision 2 Oct 2026 (#3103): credit via member missing-order claim',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
