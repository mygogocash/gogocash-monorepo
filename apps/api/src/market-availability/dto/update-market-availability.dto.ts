import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

import { type WithdrawMarket } from '@gogocash/contracts';

/**
 * One market's edit. Deliberately a single market per request, not a matrix:
 * the row-per-market storage exists so two operators editing different markets
 * cannot clobber each other, and a batch body would hand that back.
 *
 * Launch/brake flags are optional so an operator can pull the brake without
 * restating the launch state. `holdReason` may be written alone (or cleared
 * with an empty string) without flipping brakes. The service still refuses a
 * body that names none of the mutable fields.
 */
export class UpdateMarketAvailabilityDto {
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[A-Z]{2}$/)
  market: WithdrawMarket;

  /** Open or close the market to account placement. */
  @IsOptional()
  @IsBoolean()
  launched?: boolean;

  /** Release or pull this market's withdrawal-intake brake. */
  @IsOptional()
  @IsBoolean()
  withdrawalsEnabled?: boolean;

  /** Why the market is held. Empty string clears a previously recorded reason. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  holdReason?: string;
}
