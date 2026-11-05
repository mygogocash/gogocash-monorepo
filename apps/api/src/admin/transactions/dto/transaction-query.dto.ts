import {
  IsOptional,
  IsString,
  IsBoolean,
  IsIn,
  IsNumberString,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ADMIN_V2_TRANSACTION_RANGES,
  type AdminV2TransactionRange,
  type AdminV2TransactionsQuery,
} from '@gogocash/contracts';

/**
 * `GET /admin/transactions` and its export. #4195 BE-31 adds `range` and
 * `flagged` (typed in `packages/contracts/src/admin-v2-money-home.ts`),
 * declared after `status` on this class, not on a subclass, so the pipe
 * reports a refused query in the contract's order: page, limit, search, type,
 * status, range, flagged.
 */
export class TransactionQueryDto implements Pick<
  AdminV2TransactionsQuery,
  'range' | 'flagged'
> {
  @ApiPropertyOptional({ description: 'Page number', default: '1' })
  @IsOptional()
  @IsNumberString()
  page?: string;

  @ApiPropertyOptional({ description: 'Items per page', default: '20' })
  @IsOptional()
  @IsNumberString()
  limit?: string;

  @ApiPropertyOptional({
    // #4195 BE-31b: what the service reads; email and username never were.
    // #5303 review: an affiliate sub that names a member is found only by
    // that member's whole User ID.
    description:
      'Part of a shop name, or of an affiliate sub that names no member (conversions), or of an account or bank name (withdrawals), case ignored; or a whole User ID, bare or as user_id:<id>, exactly',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter by transaction type',
    enum: ['conversion', 'withdrawal'],
  })
  @IsOptional()
  @IsIn(['conversion', 'withdrawal'])
  type?: string;

  @ApiPropertyOptional({
    description:
      'Filter by status. Withdrawals: pending, awaiting_payout_details, approved, paid, rejected, returned. ' +
      'Conversions: pending, approved, rejected. ' +
      '"completed" was documented here but no withdrawal path has ever ' +
      'produced it, so filtering on it silently returned nothing (#1351).',
  })
  @IsOptional()
  @IsString()
  status?: string;

  /**
   * #4195 BE-31: the drawn chips 7D, 30D and 90D. Only rows dated inside the
   * window of the dashboard preset with the same name: from 00:00 Bangkok on
   * the first of that many Bangkok days, today included, up to now, both
   * included (#5540). Absent means all time. Another value is 400 in the IsIn
   * words, which are `ADMIN_V2_TRANSACTION_RANGE_MESSAGE`.
   */
  @ApiPropertyOptional({
    description:
      'Only rows dated in the last 7, 30 or 90 Bangkok days, today included: from 00:00 Bangkok on the first day up to now. Absent: all time.',
    enum: ADMIN_V2_TRANSACTION_RANGES,
  })
  @IsOptional()
  @IsIn(ADMIN_V2_TRANSACTION_RANGES)
  range?: AdminV2TransactionRange;

  /**
   * #4195 BE-31: "true" keeps the flagged rows only; absent means every row.
   * Another value, "false" included, is 400 with
   * `ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE`.
   */
  @ApiPropertyOptional({
    description: 'Only flagged rows: "true". Absent: every row.',
    enum: ['true'],
  })
  @IsOptional()
  @IsIn(['true'])
  flagged?: 'true';
}

export class FlagTransactionDto {
  @ApiProperty({
    description: 'Transaction type',
    enum: ['conversion', 'withdrawal'],
  })
  @IsIn(['conversion', 'withdrawal'])
  type: string;

  @ApiProperty({ description: 'Whether the transaction is flagged' })
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  flagged: boolean;

  @ApiProperty({ description: 'Reason for flagging or unflagging' })
  @IsString()
  reason: string;
}
