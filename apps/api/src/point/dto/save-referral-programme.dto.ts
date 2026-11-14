import {
  ADMIN_V2_REFERRAL_HOLD_REASON_MAX_LENGTH,
  adminV2ReferralHoldReasonProblem,
} from '@gogocash/contracts';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsISO8601,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Matches,
  MaxLength,
  Min,
  ValidateBy,
  isISO8601,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

import {
  HasAtMostDecimalPlaces,
  MAX_ADMIN_MONEY_AMOUNT,
} from 'src/common/admin-money-amount';

/**
 * #5239: the most earned conversions a special bonus period may set per
 * friend. A typo guard only: 0 already means no limit, and the shipped numbers
 * are 10 every day and 25 on the admin's period form.
 */
const BONUS_PERIOD_MAX_CONVERSIONS_CEILING = 1000;

const BONUS_PERIOD_STARTS_WORDS =
  'bonus_period_starts_at must be a date like 2026-11-01, or null to clear it';
const BONUS_PERIOD_ENDS_WORDS =
  'bonus_period_ends_at must be a date like 2026-11-30, or null to clear it';
const BONUS_PERIOD_CONVERSIONS_WORDS =
  'bonus_period_max_conversions must be a whole number of 0 or more (0 means no limit), or null';

/**
 * A calendar day (2026-11-01, what the classic admin sends) or an instant with
 * its zone (2026-11-30T23:59:59.999+07:00). A time without a zone is refused:
 * the server would read it in its own timezone.
 */
const BONUS_PERIOD_DATE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

/**
 * The strict ISO 8601 check refuses a day that does not exist (2026-02-30),
 * which `new Date` would quietly roll into March.
 */
function isBonusPeriodDate(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    BONUS_PERIOD_DATE.test(value) &&
    isISO8601(value, { strict: true, strictSeparator: true }) &&
    !Number.isNaN(new Date(value).getTime())
  );
}

/**
 * #3960 item 3 (review F3 to F5): the payouts hold reason's rules, one answer
 * each, in the contract's words (`adminV2ReferralHoldReasonProblem`): text,
 * at most 500 code points before the trim, no control characters and no text
 * direction marks. One decorator, so a non-string answers only "must be a
 * string" rather than every rule it also fails.
 */
function IsHoldReason() {
  return ValidateBy({
    name: 'isHoldReason',
    validator: {
      validate: (value: unknown) =>
        adminV2ReferralHoldReasonProblem(value) === null,
      defaultMessage: (args?: ValidationArguments) =>
        adminV2ReferralHoldReasonProblem(args?.value) ??
        'hold_reason is not a valid reason',
    },
  });
}

function IsBonusPeriodDate(validationOptions: ValidationOptions) {
  return ValidateBy(
    {
      name: 'isBonusPeriodDate',
      validator: { validate: (value: unknown) => isBonusPeriodDate(value) },
    },
    validationOptions,
  );
}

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
      'Emergency hold ("pay later"). Holds every referral bonus payment without settling it; held bonuses are paid once the hold is released. Does not change who qualifies. Saved on its own: a save that also carries any other field is refused (#5239).',
  })
  @IsOptional()
  @IsBoolean()
  referral_bonus_paused?: boolean;

  /*
   * #3960 item 3: why payouts are paused or resumed (page 44). Mirrors page
   * 71's `holdReason` (UpdateMarketAvailabilityDto): text, at most 500
   * characters before the trim, here counted as code points, with no control
   * characters or text direction marks (review F3, F4). Optional, so a page
   * that sends the hold alone saves as before. The service trims it, counts
   * a blank one as none, refuses one without a boolean hold, and puts it on
   * the hold's Platform activity event only, never on the programme.
   */
  @ApiPropertyOptional({
    example: 'Partner payout file is late',
    maxLength: ADMIN_V2_REFERRAL_HOLD_REASON_MAX_LENGTH,
    description:
      'Optional reason for Pause or Resume payouts, saved to Platform activity on the same event as the hold (field `hold_reason`). Allowed only beside `referral_bonus_paused`. One line, at most 500 characters (Unicode code points, counted before the trim), no control characters or text direction marks. Trimmed; blank means no reason. Not stored on the programme.',
  })
  @IsOptional()
  @IsHoldReason()
  hold_reason?: string | null;

  /*
   * #5239: the special bonus period. Shape only, like the numbers above:
   * whether the four make a period (both dates or neither, the end not before
   * the start) is decided by `validateBonusPeriodPatch`, which the service runs
   * against the record the save would leave behind, so a body that carries one
   * field is judged with the stored other three. A null clears the stored
   * value; an empty string is refused.
   */

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-11-01',
    description:
      'First day of the special bonus period. A date (2026-11-01) starts at 00:00 Bangkok time that day; a date and time with its zone (2026-11-01T09:30:00+07:00) is kept as that instant. Null clears it.',
  })
  @IsOptional()
  @IsBonusPeriodDate({ message: BONUS_PERIOD_STARTS_WORDS })
  bonus_period_starts_at?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-11-30',
    description:
      'Last day of the special bonus period. A date (2026-11-30) includes that whole day, to 23:59:59.999 Bangkok time; a date and time with its zone is kept as that instant. Null clears it.',
  })
  @IsOptional()
  @IsBonusPeriodDate({ message: BONUS_PERIOD_ENDS_WORDS })
  bonus_period_ends_at?: string | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 25,
    description:
      'Earned conversions per friend while the period runs. 0 means no limit; null uses the everyday number.',
  })
  @IsOptional()
  @IsInt({ message: BONUS_PERIOD_CONVERSIONS_WORDS })
  @Min(0, { message: BONUS_PERIOD_CONVERSIONS_WORDS })
  @Max(BONUS_PERIOD_MAX_CONVERSIONS_CEILING, {
    message: `bonus_period_max_conversions cannot be more than ${BONUS_PERIOD_MAX_CONVERSIONS_CEILING}`,
  })
  bonus_period_max_conversions?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 200,
    description:
      'Ceiling on one payout while the period runs, at most 2 decimals. 0 means no ceiling; null uses the everyday ceiling.',
  })
  @IsOptional()
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    {
      message:
        'bonus_period_max_cap must be an amount of 0 or more (0 means no ceiling), or null',
    },
  )
  @HasAtMostDecimalPlaces(2, {
    message: 'bonus_period_max_cap can have at most 2 decimal places',
  })
  @Min(0, {
    message: 'bonus_period_max_cap cannot be negative. Use 0 for no ceiling.',
  })
  @Max(MAX_ADMIN_MONEY_AMOUNT, {
    message: `bonus_period_max_cap cannot be more than ${MAX_ADMIN_MONEY_AMOUNT}`,
  })
  bonus_period_max_cap?: number | null;

  /*
   * #5263: the version this save was made against, not a setting. It is the
   * `updated_at` the admin read, in the form the read sends (an instant in
   * UTC with milliseconds). When sent, the save lands only while the
   * programme is still at that version; otherwise nothing is written and the
   * answer is 409 REFERRAL_PROGRAMME_CHANGED. Pause and Resume may carry it.
   * Left out, or null, the save is last-write-wins, as it was, so an admin
   * build that does not send it keeps working.
   */
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '2026-11-10T12:00:00.000Z',
    description:
      'The updated_at the admin read. The save is refused (409 REFERRAL_PROGRAMME_CHANGED) and nothing is written if the programme has changed since. Left out or null, the save is not checked.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, {
    message: 'expected_updated_at must be a valid ISO 8601 date string',
  })
  expected_updated_at?: string | null;
}
