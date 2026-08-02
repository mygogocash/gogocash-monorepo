import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export class ListAdminNotificationsQueryDto {
  @ApiPropertyOptional({
    enum: ['unread', 'all'],
    default: 'unread',
    description:
      'Which items to return. `unread` hides items any admin has marked read.',
  })
  @IsOptional()
  @IsIn(['unread', 'all'])
  filter?: 'unread' | 'all';

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    default: 50,
    description: 'Maximum items to return after merging both buckets.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
