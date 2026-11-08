import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

import {
  ADMIN_V2_DASHBOARD_DEFAULT_RANGE,
  ADMIN_V2_DASHBOARD_MARKET_MESSAGE,
  ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE,
  ADMIN_V2_DASHBOARD_RANGE_PRESETS,
  type AdminV2DashboardRangePreset,
} from '@gogocash/contracts';

/**
 * #5708 S18 slice 1: `GET /admin/dashboard/numbers`, the read behind the
 * admin agent's `get_dashboard_numbers` tool. Stricter than insights on
 * `range`: only a preset, exactly, so an agent is never answered for a
 * window it did not ask for (insights reads 30 days for an unknown word).
 * `market` is insights' rule. Any other key is 400 (the global pipe).
 */
export class DashboardNumbersQueryDto {
  @ApiPropertyOptional({
    description:
      'The last 7, 30 or 90 Bangkok days, today included, or all time. Anything else is refused.',
    enum: ADMIN_V2_DASHBOARD_RANGE_PRESETS,
    default: ADMIN_V2_DASHBOARD_DEFAULT_RANGE,
  })
  @IsOptional()
  @IsIn([...ADMIN_V2_DASHBOARD_RANGE_PRESETS], {
    message: ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE,
  })
  range?: AdminV2DashboardRangePreset;

  @ApiPropertyOptional({
    description:
      'ISO 3166-1 alpha-2 market to narrow to. Omit for every market in your scope. A market outside your scope is refused.',
    example: 'TH',
  })
  @IsOptional()
  @IsString()
  @Matches(/^([A-Za-z]{2})?$/, { message: ADMIN_V2_DASHBOARD_MARKET_MESSAGE })
  market?: string;
}

export class DashboardInsightsQueryDto {
  @ApiPropertyOptional({
    description: 'Time range: 7d, 30d, 90d',
    default: '30d',
  })
  @IsOptional()
  @IsString()
  range?: string;

  /**
   * #3678: narrow the dashboard to one market. Shape only here; the service
   * holds it to the admin's own countries (`clampRequestedMarket`). Empty means
   * every market the admin may see, the same as leaving it out.
   */
  @ApiPropertyOptional({
    description:
      'ISO 3166-1 alpha-2 market to narrow to. Omit for every market in your scope. A market outside your scope is refused.',
    example: 'VN',
  })
  @IsOptional()
  @IsString()
  @Matches(/^([A-Za-z]{2})?$/, {
    message: 'market must be a two-letter ISO 3166-1 alpha-2 code',
  })
  market?: string;

  /**
   * #4366 (review round 2): `share` asks for GoGoCash's share of partner
   * commission on the period lines. Only the Executive overview (page 10)
   * sends it: the share is one more read that prices every counted order
   * (bounded at 3 s), so a request without it reads exactly what it read
   * before #4366 and its lines carry no share. Anything else is refused.
   */
  @ApiPropertyOptional({
    description:
      "Send 'share' to add memberCashback and gogocashShare to each period line (one more read). Omit it otherwise.",
    enum: ['share'],
  })
  @IsOptional()
  @IsIn(['share'], { message: 'include must be share' })
  include?: 'share';
}
