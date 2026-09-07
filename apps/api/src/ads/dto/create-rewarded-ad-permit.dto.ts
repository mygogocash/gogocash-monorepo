import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString } from 'class-validator';

import { AD_REWARD_PLACEMENT_DAILY_BONUS } from '../rewarded-ads-enabled';

export class CreateRewardedAdPermitDto {
  @ApiProperty({ example: AD_REWARD_PLACEMENT_DAILY_BONUS })
  @IsString()
  @IsIn([AD_REWARD_PLACEMENT_DAILY_BONUS])
  placementId!: string;
}
