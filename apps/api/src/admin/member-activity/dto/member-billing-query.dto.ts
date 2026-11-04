import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

import {
  GOGOPASS_BILLING_PAGE_DEFAULT,
  GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE,
  GOGOPASS_BILLING_PAGE_MAX,
} from 'src/customer-billing/gogopass-billing-member-data.service';

/**
 * #4069: `GET /admin/members/:userId/billing` query. The global
 * ValidationPipe (whitelist + forbidNonWhitelisted) refuses any other key.
 * The reader clamps both values again.
 */
export class MemberBillingQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE,
    default: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(GOGOPASS_BILLING_PAGE_LIMIT_MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: GOGOPASS_BILLING_PAGE_MAX,
    default: GOGOPASS_BILLING_PAGE_DEFAULT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(GOGOPASS_BILLING_PAGE_MAX)
  limit?: number;
}
