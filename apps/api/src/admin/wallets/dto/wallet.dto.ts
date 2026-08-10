import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsNumber,
  IsIn,
  IsNumberString,
  IsPositive,
  Max,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';

export class WalletQueryDto {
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
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(100)
  search?: string;
}

export class WalletAdjustDto {
  @ApiProperty({
    description: 'Adjustment type',
    enum: ['credit', 'debit'],
  })
  @IsIn(['credit', 'debit'])
  type: string;

  @ApiProperty({ description: 'Amount to adjust' })
  @Type(() => Number)
  @IsNumber({ allowInfinity: false, allowNaN: false })
  @IsPositive()
  @Max(100_000_000)
  amount: number;

  @ApiPropertyOptional({
    description: 'Currency',
    default: 'USD',
    enum: ['THB', 'USD'],
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsIn(['THB', 'USD'])
  currency?: 'THB' | 'USD';

  @ApiProperty({ description: 'Reason for adjustment' })
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

/**
 * Approve or reject one pending "Extra cashback" request.
 *
 * Field names mirror `resolveCashbackRequest` in the web admin and
 * admin-native, so both clients rewire with no shape change.
 *
 * Deliberately NARROWER than a general status edit: there is no target-status
 * field. Approve means exactly `pending -> approved` on an Extra cashback row,
 * which is the credit; nothing here can name another status, another offer, or
 * another amount. The service re-checks both fields, so a bypassed pipe cannot
 * widen the decision.
 */
export class ResolveCashbackRequestDto {
  @ApiProperty({
    description: 'Approve credits the wallet; reject closes the request',
    enum: ['approve', 'reject'],
  })
  // No trim/lowercase transform: both clients send an exact typed literal, so
  // tolerance here would only admit a mistyped value the service then refuses.
  @IsIn(['approve', 'reject'])
  action: 'approve' | 'reject';

  @ApiPropertyOptional({
    description: 'Operator note, recorded on the decision. Optional.',
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(500)
  reason?: string;
}
