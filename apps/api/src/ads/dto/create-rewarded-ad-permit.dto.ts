import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString } from 'class-validator';

import {
  AD_REWARD_PLACEMENT_DAILY_BONUS,
  REWARDED_AD_PLACEMENTS,
  type RewardedAdPlacementId,
} from '../rewarded-ads-enabled';

export class CreateRewardedAdPermitDto {
  @ApiProperty({
    example: AD_REWARD_PLACEMENT_DAILY_BONUS,
    enum: REWARDED_AD_PLACEMENTS,
  })
  @IsString()
  @IsIn([...REWARDED_AD_PLACEMENTS])
  placementId!: RewardedAdPlacementId;
}
