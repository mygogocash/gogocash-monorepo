import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

import { WITHDRAW_MARKETS, type WithdrawMarket } from '@gogocash/contracts';

/**
 * One market's edit. Deliberately a single market per request, not a matrix:
 * the row-per-market storage exists so two operators editing different markets
 * cannot clobber each other, and a batch body would hand that back.
 *
 * Both flags are optional so an operator can pull the brake without restating
 * the launch state, but the service refuses a body that names neither — an
 * empty edit would write an audit row claiming a change that did not happen.
 */
export class UpdateMarketAvailabilityDto {
  @IsString()
  @IsIn(WITHDRAW_MARKETS as unknown as readonly string[])
  market: WithdrawMarket;

  /** Open or close the market to account placement. */
  @IsOptional()
  @IsBoolean()
  launched?: boolean;

  /** Release or pull this market's withdrawal-intake brake. */
  @IsOptional()
  @IsBoolean()
  withdrawalsEnabled?: boolean;
}
