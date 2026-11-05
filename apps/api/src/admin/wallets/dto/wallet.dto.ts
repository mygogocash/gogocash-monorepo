import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsNumber,
  IsIn,
  IsInt,
  IsNumberString,
  IsPositive,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  REWARD_KINDS,
  REWARD_REFERENCE_MAX,
  type RewardKind,
} from '../../rewards/reward-record';
import {
  COMPENSATION_PARTNERS,
  type CompensationPartner,
} from '../../rewards/compensation-order';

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

  /**
   * #3483: a credit with a type is the one reward record. Giveaway, prize or
   * compensation; the service refuses it on a debit.
   */
  @ApiPropertyOptional({
    description: 'Reward type (credits only)',
    enum: REWARD_KINDS,
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsIn([...REWARD_KINDS])
  reward_kind?: RewardKind;

  /**
   * #3483: what the reward refers to. #4179: required on a compensation
   * marked not for an order, where it names the support ticket.
   */
  @ApiPropertyOptional({
    description:
      'Reference, for example a campaign. Required on a compensation not for an order: its support ticket, 3 to 100 characters with a digit',
    maxLength: REWARD_REFERENCE_MAX,
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(REWARD_REFERENCE_MAX)
  reference?: string;

  /** #3114: the partner of the order a compensation pays for (compensation only). */
  @ApiPropertyOptional({
    description: 'Partner of the order (compensation only)',
    enum: COMPENSATION_PARTNERS,
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsIn([...COMPENSATION_PARTNERS])
  order_partner?: CompensationPartner;

  /** #3114: the partner's offer ID for the shop (compensation only). */
  @ApiPropertyOptional({
    description: "The partner's offer ID for the shop (compensation only)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  order_shop_offer_id?: number;

  /** #3114: the order number as the partner shows it (compensation only). */
  @ApiPropertyOptional({
    description: 'Order number (compensation only)',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(64)
  order_number?: string;

  /**
   * #4179: true marks a compensation not for an order. It then names no
   * order field and its reference is the support ticket. A real boolean only:
   * no coercion, so the text "false" can never become a mark.
   */
  @ApiPropertyOptional({
    description:
      'Compensation only: true when it is not for an order; the reference then names the support ticket',
  })
  @IsOptional()
  @IsBoolean()
  not_for_order?: boolean;
}

/** Bounds for the freeze/unfreeze reason (#3479). 500 matches the adjust reason. */
export const WALLET_FREEZE_REASON_MIN = 5;
export const WALLET_FREEZE_REASON_MAX = 500;

/**
 * Body of `PUT /admin/wallets/:userId/freeze` and `/unfreeze` (#3479).
 *
 * A freeze blocks member withdrawals and payout approval, so the admin must
 * say why. The reason is stored only on the admin activity row, never on the
 * user document and never on a customer endpoint. The service re-checks the
 * bounds, so a bypassed pipe cannot write a blank reason.
 */
export class WalletFreezeDto {
  @ApiProperty({
    description: 'Why the wallet is being frozen or unfrozen (admin-only)',
    minLength: WALLET_FREEZE_REASON_MIN,
    maxLength: WALLET_FREEZE_REASON_MAX,
  })
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MinLength(WALLET_FREEZE_REASON_MIN)
  @MaxLength(WALLET_FREEZE_REASON_MAX)
  reason: string;
}

/** Query of `GET /admin/wallets/:userId/freeze-log` (#3479). */
export class WalletFreezeLogQueryDto {
  @ApiPropertyOptional({ description: 'Page number', default: '1' })
  @IsOptional()
  @IsNumberString()
  page?: string;

  @ApiPropertyOptional({
    description: 'Rows per page (max 100)',
    default: '20',
  })
  @IsOptional()
  @IsNumberString()
  limit?: string;
}

/**
 * Approve or reject one pending "Extra cashback" request.
 *
 * Field names mirror `resolveCashbackRequest` in the web admin, so the client
 * rewires with no shape change.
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
