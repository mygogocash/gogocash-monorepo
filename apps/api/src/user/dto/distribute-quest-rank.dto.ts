import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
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
import {
  HasAtMostDecimalPlaces,
  MAX_ADMIN_MONEY_AMOUNT,
  MAX_ADMIN_MONEY_DECIMAL_PLACES,
} from 'src/common/admin-money-amount';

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
}
