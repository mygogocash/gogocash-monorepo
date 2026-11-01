import {
  IsOptional,
  IsString,
  IsNotEmpty,
  IsNumber,
  IsNumberString,
  IsArray,
  ValidateNested,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import type { AdminV2ScoreHistoryQuery } from '@gogocash/contracts';

/** A real month written YYYY-MM: the admin mock's MONTH rule. */
const SCORE_HISTORY_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/**
 * #3480 (BE-25): the query of `GET /admin/credit-scores/:userId/history`,
 * Asia/Bangkok months written YYYY-MM, both optional.
 *
 * The global pipe only admits these two keys and refuses any other. It does
 * not judge the values: the contract (`AdminV2ScoreHistoryQuery`) checks the
 * user id, the member lookup and the market scope first, then answers a bad
 * value with the MONTH message once. A class-validator rule here would run in
 * the pipe before the lookup and repeat its message per field, so the service
 * applies `scoreHistoryMonthIndex` after the lookup instead.
 */
export class CreditScoreHistoryQueryDto implements AdminV2ScoreHistoryQuery {
  @ApiPropertyOptional({
    description:
      'First Bangkok month (YYYY-MM). Defaults to, and is moved up to, the month the account opened.',
    example: '2026-04',
    pattern: SCORE_HISTORY_MONTH.source,
  })
  @IsOptional()
  from?: string;

  @ApiPropertyOptional({
    description:
      'Last Bangkok month (YYYY-MM). Defaults to, and is moved back to, the current month.',
    example: '2026-09',
    pattern: SCORE_HISTORY_MONTH.source,
  })
  @IsOptional()
  to?: string;
}

/**
 * Months since year 0 for a real YYYY-MM month, or null for anything else. A
 * repeated key reaches the service as an array, so it is null here too.
 */
export function scoreHistoryMonthIndex(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = SCORE_HISTORY_MONTH.exec(value);
  return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : null;
}

export class CreditScoreQueryDto {
  @ApiPropertyOptional({ description: 'Page number', default: '1' })
  @IsOptional()
  @IsNumberString()
  page?: string;

  @ApiPropertyOptional({ description: 'Items per page', default: '20' })
  @IsOptional()
  @IsNumberString()
  limit?: string;

  @ApiPropertyOptional({ description: 'Search by email or username' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by credit tier' })
  @IsOptional()
  @IsString()
  tier?: string;

  @ApiPropertyOptional({ description: 'Minimum credit score' })
  @IsOptional()
  @IsNumberString()
  minScore?: string;

  @ApiPropertyOptional({ description: 'Maximum credit score' })
  @IsOptional()
  @IsNumberString()
  maxScore?: string;
}

class CreditScoreTierDto {
  @ApiProperty({ description: 'Tier name' })
  @IsString()
  name: string;

  @ApiProperty({ description: 'Minimum score for this tier' })
  @IsNumber()
  min_score: number;

  @ApiProperty({ description: 'Maximum score for this tier' })
  @IsNumber()
  max_score: number;

  @ApiProperty({ description: 'Tier color (hex or name)' })
  @IsString()
  color: string;

  @ApiPropertyOptional({
    description:
      'Admin-facing benefit prose (English only, not sent to the app)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  benefits?: string[];

  @ApiPropertyOptional({
    description:
      'Stable benefit identifiers the customer app maps to translated copy, e.g. cashback_every_purchase',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  benefit_keys?: string[];
}

class CreditScoreWeightsDto {
  @ApiPropertyOptional({ description: 'Weight for conversion count' })
  @IsOptional()
  @IsNumber()
  conversion_count?: number;

  @ApiPropertyOptional({ description: 'Weight for total spend' })
  @IsOptional()
  @IsNumber()
  total_spend?: number;

  @ApiPropertyOptional({ description: 'Weight for referral count' })
  @IsOptional()
  @IsNumber()
  referral_count?: number;

  @ApiPropertyOptional({ description: 'Weight for account age in days' })
  @IsOptional()
  @IsNumber()
  account_age_days?: number;
}

export class UpdateCreditScoreConfigDto {
  @ApiPropertyOptional({
    description: 'Credit score tiers',
    type: [CreditScoreTierDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreditScoreTierDto)
  tiers?: CreditScoreTierDto[];

  @ApiPropertyOptional({ description: 'Scoring weights' })
  @IsOptional()
  @ValidateNested()
  @Type(() => CreditScoreWeightsDto)
  weights?: CreditScoreWeightsDto;

  @ApiPropertyOptional({ description: 'Maximum possible score', default: 1000 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  max_score?: number;
}

export class OverrideCreditScoreDto {
  @ApiProperty({ description: 'New credit score value' })
  @IsNumber()
  @Min(0)
  newScore: number;

  /**
   * #4070: a blank or whitespace-only reason is refused with 400 here, before
   * the service reads or writes anything. The accepted reason is trimmed.
   */
  @ApiProperty({ description: 'Reason for the override' })
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  reason: string;
}
