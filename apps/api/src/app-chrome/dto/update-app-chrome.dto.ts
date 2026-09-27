import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  APP_CHROME_FEATURE_BADGES,
  BOTTOM_NAV_4_DESTINATIONS,
  CUSTOMER_SHELLS,
  GOLINK_FEATURE_STATES,
  HIDDEN_LIVE_FEATURE_STATES,
  MOBILE_NAV_DENSITIES,
  QUEST_FEATURE_STATES,
  type AppChromeFeatureBadge,
  type BottomNav4Destination,
  type CustomerShell,
  type GolinkFeatureState,
  type HiddenLiveFeatureState,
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

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  gogopass?: HiddenLiveFeatureState;

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  gototrack?: HiddenLiveFeatureState;

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  referral?: HiddenLiveFeatureState;

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  credit_score?: HiddenLiveFeatureState;

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  missing_order?: HiddenLiveFeatureState;

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  spend?: HiddenLiveFeatureState;

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  compare?: HiddenLiveFeatureState;

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  onboarding?: HiddenLiveFeatureState;

  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  welcome_v2?: HiddenLiveFeatureState;

  /** Activity tab Messages segment ("GoGoCash updates"). Absent means Off. */
  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  chat?: HiddenLiveFeatureState;

  /** In-app support thread row and entries. Absent means Off. */
  @ApiPropertyOptional({ enum: HIDDEN_LIVE_FEATURE_STATES })
  @IsOptional()
  @IsString()
  @IsIn(HIDDEN_LIVE_FEATURE_STATES as unknown as readonly string[])
  support_chat?: HiddenLiveFeatureState;
}

/**
 * Profile-row Beta pills. Absent keys leave the recorded opinion alone.
 * Server coerces to none when the matching feature is not live.
 */
export class AppChromeFeatureBadgesDto {
  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  golink?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  quest?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  gogopass?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  gototrack?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  referral?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  credit_score?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  missing_order?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  spend?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  compare?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  onboarding?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  welcome_v2?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  chat?: AppChromeFeatureBadge;

  @ApiPropertyOptional({ enum: APP_CHROME_FEATURE_BADGES })
  @IsOptional()
  @IsString()
  @IsIn(APP_CHROME_FEATURE_BADGES as unknown as readonly string[])
  support_chat?: AppChromeFeatureBadge;
}

/**
 * One market's chrome edit. Named fields so `forbidNonWhitelisted` rejects
 * a slot this build does not know. At least one of `bottom_nav_4`,
 * `features`, `feature_badges`, `mobile_density`, or `customer_shell` must be
 * present — the service refuses an empty edit.
 */
export class UpdateAppChromeDto {
  @ApiProperty({ example: 'VN' })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @Matches(/^[A-Z]{2}$/)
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

  @ApiPropertyOptional({ type: AppChromeFeatureBadgesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AppChromeFeatureBadgesDto)
  feature_badges?: AppChromeFeatureBadgesDto;

  @ApiPropertyOptional({ enum: MOBILE_NAV_DENSITIES })
  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @IsIn(MOBILE_NAV_DENSITIES as unknown as readonly number[])
  mobile_density?: MobileNavDensity;

  /** Which customer app design the market opens on (`customer.shell`). */
  @ApiPropertyOptional({ enum: CUSTOMER_SHELLS })
  @IsOptional()
  @IsString()
  @IsIn(CUSTOMER_SHELLS as unknown as readonly string[])
  customer_shell?: CustomerShell;
}
