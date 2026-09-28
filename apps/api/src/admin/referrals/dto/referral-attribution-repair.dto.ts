import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

import {
  REPAIR_REASON_MAX,
  REPAIR_REASON_MIN,
} from '../referral-attribution-repair';

/**
 * Who the friend's inviter should be: a member id or their invite code.
 * The operator is never in the body — it comes from their own session.
 */
export class PreviewAttributionRepairDto {
  @ApiProperty({ description: 'Inviter member id or referral code' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  inviter!: string;
}

export class ApplyAttributionRepairDto extends PreviewAttributionRepairDto {
  @ApiProperty({ description: 'Why, in the operator’s own words (required)' })
  @IsString()
  @MinLength(REPAIR_REASON_MIN)
  @MaxLength(REPAIR_REASON_MAX)
  reason!: string;
}

export class UndoAttributionRepairDto {
  @ApiProperty({ description: 'Why the repair is being undone (required)' })
  @IsString()
  @MinLength(REPAIR_REASON_MIN)
  @MaxLength(REPAIR_REASON_MAX)
  reason!: string;
}
