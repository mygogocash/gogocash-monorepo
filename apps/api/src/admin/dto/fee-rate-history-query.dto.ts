import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { ADMIN_ACTIVITY_MAX_PAGE } from '../activity/dto/list-admin-activity-query.dto';
import {
  FEE_RATE_HISTORY_DEFAULT_LIMIT,
  FEE_RATE_HISTORY_MAX_LIMIT,
} from '../fee-rate-history';

/** `GET /admin/fee-rate-history` (#3962): one page of fee changes, newest first. */
export class FeeRateHistoryQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: ADMIN_ACTIVITY_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_ACTIVITY_MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: FEE_RATE_HISTORY_MAX_LIMIT,
    default: FEE_RATE_HISTORY_DEFAULT_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(FEE_RATE_HISTORY_MAX_LIMIT)
  limit?: number;
}
