import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/** Longest PromptPay / bank transfer reference an operator can record. */
export const SPONSOR_PROMPTPAY_REF_MAX_LENGTH = 64;

/**
 * Body for POST /admin/sponsors/campaigns/:id/mark-slot-paid (#2464).
 *
 * The route used an inline `{ promptpay_ref?: string }` type, which the global
 * ValidationPipe cannot see, so a non-string reference reached `.trim()` in the
 * service and answered 500. Trimmed here; an empty reference after trimming is
 * treated as absent by the service.
 */
export class SponsorMarkSlotPaidDto {
  @ApiPropertyOptional({
    description:
      'PromptPay / bank transfer reference for the slot payment. Stored on the slot invoice.',
    maxLength: SPONSOR_PROMPTPAY_REF_MAX_LENGTH,
    example: '20260929123456789',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(SPONSOR_PROMPTPAY_REF_MAX_LENGTH)
  promptpay_ref?: string;
}
