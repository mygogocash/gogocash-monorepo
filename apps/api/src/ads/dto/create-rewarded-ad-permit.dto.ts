import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  AD_REWARD_PLACEMENT_DOUBLE_REWARD,
  DOUBLE_REWARD_SOURCES,
  QUEST_TASK_KEY_PATTERN,
} from '../rewarded-ads-double';
import { AD_REWARD_PLACEMENT_DAILY_BONUS } from '../rewarded-ads-enabled';

/**
 * The grant a double permit names. The member is always the session's: a
 * reference only says WHICH of the member's own grants (today's check-in, or
 * one quest task's reward), never whose, and never an amount.
 */
export class RewardedAdGrantRefDto {
  @ApiProperty({ enum: DOUBLE_REWARD_SOURCES, example: 'quest_task' })
  @IsIn([...DOUBLE_REWARD_SOURCES])
  source!: string;

  @ApiPropertyOptional({ description: 'Quest id, for source quest_task.' })
  @ValidateIf((ref: RewardedAdGrantRefDto) => ref.source === 'quest_task')
  @IsMongoId()
  questId?: string;

  @ApiPropertyOptional({ description: 'Task key, for source quest_task.' })
  @ValidateIf((ref: RewardedAdGrantRefDto) => ref.source === 'quest_task')
  @IsString()
  @Matches(QUEST_TASK_KEY_PATTERN)
  taskKey?: string;
}

export class CreateRewardedAdPermitDto {
  @ApiProperty({ example: AD_REWARD_PLACEMENT_DAILY_BONUS })
  @IsString()
  @IsIn([
    AD_REWARD_PLACEMENT_DAILY_BONUS,
    AD_REWARD_PLACEMENT_DOUBLE_REWARD,
    AD_REWARD_PLACEMENT_DAILY_CHECKIN_BOOST,
  ])
  placementId!: string;

  @ApiPropertyOptional({
    type: RewardedAdGrantRefDto,
    description: 'Required for double_reward: the reward to double.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RewardedAdGrantRefDto)
  grant?: RewardedAdGrantRefDto;
}
