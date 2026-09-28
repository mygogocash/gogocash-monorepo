import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { GOGOPASS_BILLING_EVENT_TYPES } from 'src/customer-billing/gogopass-billing-ledger.contract';

import {
  ADMIN_GOGOPASS_INBOX_FAILURE_KINDS,
  ADMIN_GOGOPASS_MAX_LIMIT,
  ADMIN_GOGOPASS_MAX_PAGE,
  ADMIN_GOGOPASS_MAX_SEARCH_LENGTH,
  ADMIN_GOGOPASS_MEMBER_STATUSES,
} from '../admin-gogopass.contract';

const STORE_KEY = /^[a-z0-9_]{1,32}$/;

export class AdminGoGoPassPageQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: ADMIN_GOGOPASS_MAX_PAGE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_GOGOPASS_MAX_PAGE)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: ADMIN_GOGOPASS_MAX_LIMIT })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_GOGOPASS_MAX_LIMIT)
  limit?: number;
}

export class AdminGoGoPassMembersQueryDto extends AdminGoGoPassPageQueryDto {
  @ApiPropertyOptional({
    description: 'Account id, or part of an email or username.',
    maxLength: ADMIN_GOGOPASS_MAX_SEARCH_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(ADMIN_GOGOPASS_MAX_SEARCH_LENGTH)
  search?: string;

  @ApiPropertyOptional({ enum: ADMIN_GOGOPASS_MEMBER_STATUSES })
  @IsOptional()
  @IsIn(ADMIN_GOGOPASS_MEMBER_STATUSES)
  status?: string;

  @ApiPropertyOptional({ description: 'RevenueCat store key, e.g. app_store.' })
  @IsOptional()
  @Matches(STORE_KEY)
  store?: string;
}

export class AdminGoGoPassLedgerQueryDto extends AdminGoGoPassPageQueryDto {
  @ApiPropertyOptional({ enum: GOGOPASS_BILLING_EVENT_TYPES })
  @IsOptional()
  @IsIn(GOGOPASS_BILLING_EVENT_TYPES)
  eventType?: string;

  @ApiPropertyOptional({ description: 'RevenueCat store key, e.g. app_store.' })
  @IsOptional()
  @Matches(STORE_KEY)
  store?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  userId?: string;
}

export class AdminGoGoPassInboxQueryDto extends AdminGoGoPassPageQueryDto {
  @ApiPropertyOptional({ enum: ADMIN_GOGOPASS_INBOX_FAILURE_KINDS })
  @IsOptional()
  @IsIn(ADMIN_GOGOPASS_INBOX_FAILURE_KINDS)
  kind?: string;
}

export class AdminGoGoPassRedemptionsQueryDto extends AdminGoGoPassPageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  userId?: string;
}
