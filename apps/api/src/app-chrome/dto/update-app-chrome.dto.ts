import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  BOTTOM_NAV_4_DESTINATIONS,
  GOLINK_FEATURE_STATES,
  MOBILE_NAV_DENSITIES,
  QUEST_FEATURE_STATES,
  WITHDRAW_MARKETS,
  type BottomNav4Destination,
  type GolinkFeatureState,
  type MobileNavDensity,
  type QuestFeatureState,
  type WithdrawMarket,
} from '@gogocash/contracts';

/**
 * Feature overlay for one market. Absent keys leave the recorded opinion
 * (or the compiled default) alone.
 */
export class AppChromeFeaturesDto {
  @ApiPropertyOptional({ enum: GOLINK_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(GOLINK_FEATURE_STATES as unknown as readonly string[])
  golink?: GolinkFeatureState;

  @ApiPropertyOptional({ enum: QUEST_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(QUEST_FEATURE_STATES as unknown as readonly string[])
  quest?: QuestFeatureState;
}

/**
 * One market's chrome edit. Named fields so `forbidNonWhitelisted` rejects
 * a slot this build does not know. At least one of `bottom_nav_4`,
 * `features`, or `mobile_density` must be present — the service refuses an
 * empty edit.
 */
export class UpdateAppChromeDto {
  @ApiProperty({ enum: WITHDRAW_MARKETS })
  @IsString()
  @IsIn(WITHDRAW_MARKETS as unknown as readonly string[])
  market: WithdrawMarket;

  @ApiPropertyOptional({ enum: BOTTOM_NAV_4_DESTINATIONS })
  @IsOptional()
  @IsString()
  @IsIn(BOTTOM_NAV_4_DESTINATIONS as unknown as readonly string[])
  bottom_nav_4?: BottomNav4Destination;

  @ApiPropertyOptional({ type: AppChromeFeaturesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AppChromeFeaturesDto)
  features?: AppChromeFeaturesDto;

  @ApiPropertyOptional({ enum: MOBILE_NAV_DENSITIES })
  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @IsIn(MOBILE_NAV_DENSITIES as unknown as readonly number[])
  mobile_density?: MobileNavDensity;
}
