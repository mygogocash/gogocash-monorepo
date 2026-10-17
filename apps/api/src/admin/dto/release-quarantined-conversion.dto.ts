import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * Release one reviewable quarantine after operator review (#1874): a missing
 * click record, or a SEC-9 postback-trust hold.
 *
 * Deliberately ONE conversion per request. The backlog splits into evidence
 * classes that warrant different decisions — 3 rows have a click for the
 * converting offer, 45 clicked other brands only, 12 have no recorded
 * click-out at all — and a bulk endpoint invites releasing them as one batch.
 * Four rows in that backlog were rejected BY THE NETWORK before the guard
 * quarantined them; the service refuses those, but the shape of the API should
 * not encourage the sweep in the first place.
 */
export class ReleaseQuarantinedConversionDto {
  @ApiProperty({
    description:
      'The `conversion_id` of the quarantined row. Not the Mongo _id.',
    example: '4242',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  conversion_id: string;

  @ApiProperty({
    required: false,
    description:
      'Why this row was judged legitimate. Stored on the conversion and the admin activity row — the release is a judgement, not a proof, so the reasoning is the record.',
    example: 'Pre-#711 Xtra purchase; no mint record was written at the time.',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
