import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';

import type { AdminV2PartnerCurrencyAcceptBody } from '@gogocash/contracts';

/**
 * #5438 slice 3: `PATCH /admin/offer/:id/partner-currency`, the program
 * page's one-step accept of a partner currency a sync kept out. Typed here
 * so an array or text for a cap is a 400, not a 500; which caps must be sent
 * again, and that the currency is the one held, is the contract's rule
 * (`checkAdminV2PartnerCurrencyAccept`).
 */
export class AcceptPartnerCurrencyDto implements AdminV2PartnerCurrencyAcceptBody {
  /** The held partner currency as the page shows it; `''` when blank. */
  @ApiProperty({ example: 'VND' })
  @IsString()
  @MaxLength(3)
  currency!: string;

  /** The Max cap typed again in the new cap currency; 0 turns it off. */
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  max_cap?: number | null;

  /** The upsize Max cap typed again in the new cap currency; 0 is none. */
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  upsize_max_cap?: number | null;
}
