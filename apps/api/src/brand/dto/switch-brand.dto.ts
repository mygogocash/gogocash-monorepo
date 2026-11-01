import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH,
  ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE,
} from '@gogocash/contracts';

/**
 * `PATCH /brand/:id/switch` (#3981). Switching a brand off needs a reason,
 * trimmed first so a reason of only spaces is no reason; switching it on may
 * carry one. The words and the limit come from the admin contract
 * (`AdminV2BrandSwitchRequest`).
 */
export class SwitchBrandDto {
  @ApiProperty({
    description: '`false` switches the brand off; `true` switches it on again.',
  })
  @IsBoolean()
  on!: boolean;

  @ApiPropertyOptional({
    description:
      'Why. Required to switch off; optional to switch on. Saved to Platform activity.',
    maxLength: ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  // Checked whenever the brand is not being switched on, and on a switch-on
  // only when there is something to check: a blank reason there is no reason.
  @ValidateIf(
    (dto: SwitchBrandDto, value: unknown) =>
      dto.on !== true || (value !== undefined && value !== ''),
  )
  @IsString()
  @IsNotEmpty({ message: ADMIN_V2_BRAND_SWITCH_REASON_REQUIRED_MESSAGE })
  @MaxLength(ADMIN_V2_BRAND_SWITCH_REASON_MAX_LENGTH)
  reason?: string;
}
