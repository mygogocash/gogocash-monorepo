import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Max,
} from 'class-validator';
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
}
