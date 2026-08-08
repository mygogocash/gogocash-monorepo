import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
} from 'class-validator';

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
  @IsNotEmpty()
  reward_amount: number;

  @ApiProperty({ example: 'THB|USD' })
  @IsString()
  @IsNotEmpty()
  @IsIn(['THB', 'USD'])
  reward_currency: string;

  @ApiProperty({ example: 'email|mobile' })
  @IsString()
  @IsNotEmpty()
  user: string; // Optional: specify user ID for targeted reward, if needed
}
