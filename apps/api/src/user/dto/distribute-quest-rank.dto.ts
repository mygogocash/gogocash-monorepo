import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { REWARD_REASON_MAX } from 'src/admin/rewards/reward-record';
import {
  HasAtMostDecimalPlaces,
  MAX_ADMIN_MONEY_AMOUNT,
  MAX_ADMIN_MONEY_DECIMAL_PLACES,
} from 'src/common/admin-money-amount';
import { MaxCodeUnits } from 'src/common/max-code-units';

export class RequestDistributeQuestRank {
  @ApiProperty({ example: '507f1f77bcf86cd799439011' })
  @IsString()
  @IsNotEmpty()
  @IsMongoId()
  quest_id: string;

  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  rank: number;

  @ApiProperty({ example: '507f1f77bcf86cd799439012' })
  @IsString()
  @IsNotEmpty()
  @IsMongoId()
  user: string;

  @ApiProperty({ example: 1200 })
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  @Max(MAX_ADMIN_MONEY_AMOUNT)
  @HasAtMostDecimalPlaces(MAX_ADMIN_MONEY_DECIMAL_PLACES)
  expected_amount: number;

  @ApiProperty({ example: 'THB' })
  @IsString()
  @IsNotEmpty()
  @IsIn(['THB', 'USD'])
  expected_currency: string;

  /**
   * #4368: why the prize is paid by hand. Trimmed, then 1 to
   * REWARD_REASON_MAX characters in UTF-16 code units (an emoji is 2), the
   * count `requireTrimmedString` and the admin's text boxes use, so the pipe
   * never passes a reason the service refuses. Kept only on the Platform
   * activity event (`conversion.reward_granted`), never on the conversion and
   * never in a log. Not part of the money effect: a retry answers the first
   * credit and keeps the first reason.
   */
  @ApiProperty({
    maxLength: REWARD_REASON_MAX,
    example: 'Rank 1 prize, paid by hand after the board fix',
  })
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @MaxCodeUnits(REWARD_REASON_MAX)
  reason: string;
}
