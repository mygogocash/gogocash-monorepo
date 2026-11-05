import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
} from 'class-validator';
import {
  REWARD_KINDS,
  REWARD_REASON_MAX,
  REWARD_REFERENCE_MAX,
  type RewardKind,
} from 'src/admin/rewards/reward-record';
import {
  HasAtMostDecimalPlaces,
  MAX_ADMIN_MONEY_AMOUNT,
  MAX_ADMIN_MONEY_DECIMAL_PLACES,
} from 'src/common/admin-money-amount';

export class RequestCreateConversionReward {
  @ApiProperty({ example: 'quest' })
  @IsString()
  @IsNotEmpty()
  reward_type: string;

  /**
   * Carried `@IsString()` while being declared `number` and documented
   * `example: 100`, so Admin -> Create Reward — the only supported way to pay a
   * quest winner by hand — rejected every submission with "reward_amount must
   * be a string" and had never once succeeded.
   *
   * `@Type` coerces a numeric string so an older client or a curl still works,
   * and `@IsPositive` closes the other half: `withdraw.service` computes
   * `payout: Number(reward_amount) || 0`, which would turn unparseable input
   * into a silent zero-baht reward that reads as delivered.
   */
  @ApiProperty({ example: 100 })
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  @Max(MAX_ADMIN_MONEY_AMOUNT)
  @HasAtMostDecimalPlaces(MAX_ADMIN_MONEY_DECIMAL_PLACES)
  @IsNotEmpty()
  reward_amount: number;

  @ApiProperty({ example: 'THB|USD' })
  @IsString()
  @IsNotEmpty()
  @IsIn(['THB', 'USD'])
  reward_currency: string;

  @ApiProperty({ example: '507f1f77bcf86cd799439011' })
  @IsString()
  @IsNotEmpty()
  @IsMongoId()
  user: string;

  /**
   * #3483: the one reward record. Read only while
   * REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED=1; with the switch off the grant
   * is today's conversion and these three fields are ignored. #3114: a new
   * compensation is refused on this route in both states, because it cannot
   * name its order; use Add extra cashback on the member's page. #4179: a
   * compensation marked not for an order (`not_for_order`) is given here
   * while the switch is on.
   */
  @ApiPropertyOptional({ enum: REWARD_KINDS })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsIn([...REWARD_KINDS])
  reward_kind?: RewardKind;

  @ApiPropertyOptional({ maxLength: REWARD_REASON_MAX })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(REWARD_REASON_MAX)
  reason?: string;

  @ApiPropertyOptional({
    maxLength: REWARD_REFERENCE_MAX,
    description:
      'For example a campaign. Required on a compensation not for an order: its support ticket, 3 to 100 characters with a digit',
  })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(REWARD_REFERENCE_MAX)
  reference?: string;

  /**
   * #4179: true marks a compensation not for an order, given as the reward
   * record (switch on only) with its support ticket in `reference`. A real
   * boolean only: no coercion, so the text "false" can never become a mark.
   */
  @ApiPropertyOptional({
    description:
      'Compensation only: true when it is not for an order; the reference then names the support ticket',
  })
  @IsOptional()
  @IsBoolean()
  not_for_order?: boolean;
}
