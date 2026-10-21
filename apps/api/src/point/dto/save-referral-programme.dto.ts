import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * The eight boxes on the admin Referral programme page.
 *
 * Every field is optional and every field may be an empty string: the page
 * sends all eight on every save, and an emptied pair is how an operator asks
 * for the app's own words back.
 *
 * Shape only. What the sentences may SAY is decided by
 * `validateReferralProgrammeCopy`, which the service runs against the record
 * the save would leave behind — not against these boxes — so a partial write
 * cannot slip a half-translated card past a per-field check.
 */
export class SaveReferralProgrammeDto {
  @ApiPropertyOptional({ example: 'Always earning' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cash_tag_en?: string;

  @ApiPropertyOptional({ example: 'ได้ตลอด' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cash_tag_th?: string;

  @ApiPropertyOptional({
    example: "of your friend's cashback, every time they shop",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cash_lead_en?: string;

  @ApiPropertyOptional({
    example: 'ของเงินคืนที่เพื่อนได้รับ ทุกครั้งที่เพื่อนช้อป',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cash_lead_th?: string;

  @ApiPropertyOptional({
    description: 'Must keep its {percent} slot — the number is never typed.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(600)
  cash_body_en?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(600)
  cash_body_th?: string;

  @ApiPropertyOptional({
    description: 'Must keep its {limit} slot — the number is never typed.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  cash_fine_en?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  cash_fine_th?: string;

  /*
   * The three numbers. Shape only — what they may BE is decided by
   * `validateInviterRewardSettings`, which the service runs against the record
   * the save would leave behind rather than against these fields.
   */

  @ApiPropertyOptional({
    example: 15,
    description: "Share of the friend's cashback.",
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  inviter_reward_percent?: number;

  @ApiPropertyOptional({ example: 0, description: '0 means no ceiling.' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  inviter_max_cap?: number;

  @ApiPropertyOptional({ example: 10 })
  @IsOptional()
  @IsNumber()
  @Min(1)
  inviter_max_conversions?: number;

  @ApiPropertyOptional({
    example: 90,
    description:
      'Days a NEWLY referred friend gets to make a counting purchase. Stamped at signup, so a change never shortens a window an existing friend already has.',
  })
  @IsOptional()
  @IsNumber()
  @Min(1)
  friend_purchase_window_days?: number;

  @ApiPropertyOptional({
    example: false,
    description:
      'Referral bonus switch: whether friends who sign up from now on earn their inviter a bonus. ' +
      'Saved on each new account; friends who already signed up keep the value they joined under.',
  })
  @IsOptional()
  @IsBoolean()
  referral_bonus_enabled?: boolean;

  @ApiPropertyOptional({
    example: false,
    description:
      'Emergency hold ("pay later"). Holds every referral bonus payment without settling it; held bonuses are paid once the hold is released. Does not change who qualifies.',
  })
  @IsOptional()
  @IsBoolean()
  referral_bonus_paused?: boolean;
}
