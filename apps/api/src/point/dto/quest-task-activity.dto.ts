import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsMongoId,
  IsOptional,
  IsString,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import { QUEST_TASK_TYPES } from './quest-task.dto';

const SAFE_TASK_KEY = /^[A-Za-z0-9._:-]+$/;

export class QuestTaskActivityEventDto {
  @IsIn(['view', 'click'])
  eventType: 'view' | 'click';

  @IsString()
  @Length(1, 64)
  @Matches(SAFE_TASK_KEY)
  taskKey: string;

  @IsOptional()
  @IsIn([...QUEST_TASK_TYPES, 'points_threshold_bonus'])
  taskType?: (typeof QUEST_TASK_TYPES)[number] | 'points_threshold_bonus';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  taskIndex?: number;
}

export class RecordQuestTaskActivityDto {
  @IsMongoId()
  questId: string;

  @IsArray()
  @ArrayMaxSize(25)
  @ValidateNested({ each: true })
  @Type(() => QuestTaskActivityEventDto)
  events: QuestTaskActivityEventDto[];
}

export class QuestTaskInsightsQueryDto {
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}
