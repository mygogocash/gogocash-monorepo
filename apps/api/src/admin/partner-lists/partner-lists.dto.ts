import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  Equals,
  IsISO8601,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * #3112: accept a partner's refused short list as the new normal.
 *
 * The confirm step follows the money-operation confirm (#2889): a reason for
 * the audit, an explicit `confirm: true`, and the exact refused list the
 * preview showed (`refused_at` + `refused_count`). A newer refusal or a good
 * run since the preview makes the accept answer 409, so the operator previews
 * again rather than accepting a list they did not see.
 */
export class AcceptPartnerListDto {
  @ApiProperty({
    description:
      'Why this smaller list is the new normal (what verified it). Stored in the audit log.',
    minLength: 10,
    maxLength: 500,
  })
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason!: string;

  @ApiProperty({ description: 'Must be exactly true.', example: true })
  @Equals(true)
  confirm!: true;

  @ApiProperty({
    description: 'refused_at from the preview: when the refused list was read.',
  })
  @IsString()
  @IsISO8601({ strict: true })
  refused_at!: string;

  @ApiProperty({
    description: 'refused_count from the preview: how many brands it had.',
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  refused_count!: number;
}
