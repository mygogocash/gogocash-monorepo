import {
  IsIn,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ADMIN_V2_INVITE_CODE_MAX_LENGTH,
  ADMIN_V2_REFERRAL_PAYOUT_STATES,
  ADMIN_V2_REFERRAL_UNPAID_REASONS,
  type AdminV2InviteCodeJourneysQuery,
  type AdminV2ReferralPayoutState,
  type AdminV2ReferralPayoutsQuery,
  type AdminV2ReferralUnpaidQuery,
  type AdminV2ReferralUnpaidReason,
} from '@gogocash/contracts';
import {
  FRIEND_CONVERSION_BANDS,
  type FriendConversionBand,
} from '../referral-friend-earnings';

/** A calendar day as typed; the service checks that the day is real (#4067). */
const CALENDAR_DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

export class ReferralQueryDto {
  @ApiPropertyOptional({ description: 'Page number', default: '1' })
  @IsOptional()
  @IsNumberString()
  page?: string;

  @ApiPropertyOptional({ description: 'Items per page', default: '20' })
  @IsOptional()
  @IsNumberString()
  limit?: string;

  @ApiPropertyOptional({
    description: 'Search by email, username or a whole user id',
  })
  @IsOptional()
  @IsString()
  search?: string;

  /*
   * Narrows the list to the friends one member invited — what the Referrals
   * tab on a user's own page reads. Same rows, same joins, same market clause;
   * only the inviter changes, so the two screens cannot report different
   * figures for one friend.
   */
  @ApiPropertyOptional({ description: 'Only friends invited by this user id' })
  @IsOptional()
  @IsString()
  inviter_id?: string;
}

/**
 * One member's Referrals tab (#4067): the list's query plus the two filters
 * board 8A draws above the invited friends.
 *
 * Only `GET /admin/referrals/user/:userId` takes them. The main list keeps
 * `ReferralQueryDto`, so the global pipe still refuses these keys there: a
 * Conversions band is worked out per friend from the payout ledger, and must
 * never run over the whole table.
 */
export class ReferralUserQueryDto extends ReferralQueryDto {
  @ApiPropertyOptional({
    description:
      'Paid conversions against the paying limit: none (0), under_limit (1 or more, under the limit) or at_limit (the limit or more)',
    enum: FRIEND_CONVERSION_BANDS,
  })
  @IsOptional()
  @IsIn(FRIEND_CONVERSION_BANDS)
  conversions?: FriendConversionBand;

  @ApiPropertyOptional({
    description: 'Joined on or after this Bangkok calendar day, YYYY-MM-DD',
  })
  @IsOptional()
  @Matches(CALENDAR_DAY_SHAPE)
  joined_from?: string;

  @ApiPropertyOptional({
    description: 'Joined on or before this Bangkok calendar day, YYYY-MM-DD',
  })
  @IsOptional()
  @Matches(CALENDAR_DAY_SHAPE)
  joined_to?: string;
}

/**
 * The payout ledger's query. One search box takes either an order number or a
 * user id, because support is handed one or the other and should not have to
 * know which field it belongs in.
 */
export class ReferralPayoutQueryDto {
  @ApiPropertyOptional({ description: 'Page number', default: '1' })
  @IsOptional()
  @IsNumberString()
  page?: string;

  @ApiPropertyOptional({ description: 'Items per page (max 1000)' })
  @IsOptional()
  @IsNumberString()
  limit?: string;

  @ApiPropertyOptional({ description: 'A conversion id or a user id' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Paid on or after, YYYY-MM-DD' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: 'Paid on or before, YYYY-MM-DD' })
  @IsOptional()
  @IsString()
  to?: string;
}

/**
 * #4195 BE-30b: the payout ledger's query plus `state`, the split the Paid
 * and "Waiting or voided" frames count, typed in
 * `packages/contracts/src/admin-v2-money-home.ts`. `GET /admin/referral-payouts`
 * takes it (its CSV export is that list), and so does its summary, which
 * takes the list's own filters and ignores `state`: each frame counts its own
 * state, so picking one never zeroes the other. `GET /admin/referral-unpaid`
 * keeps `ReferralUnpaidQueryDto`, so the global pipe refuses `state` there.
 * Another value is 400 in the IsIn words, which are
 * `ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE`. The pipe reports this key before
 * the inherited ones.
 */
export class ReferralPayoutListQueryDto
  extends ReferralPayoutQueryDto
  implements Pick<AdminV2ReferralPayoutsQuery, 'state'>
{
  @ApiPropertyOptional({
    description:
      'Only the paid bonuses (paid), or only the waiting and voided ones (not_paid)',
    enum: ADMIN_V2_REFERRAL_PAYOUT_STATES,
  })
  @IsOptional()
  @IsIn(ADMIN_V2_REFERRAL_PAYOUT_STATES)
  state?: AdminV2ReferralPayoutState;
}

/**
 * #4195 BE-30: the unpaid list's query, the payout ledger's plus `reason`,
 * the "why not paid" filter typed in
 * `packages/contracts/src/admin-v2-money-home.ts`. Only
 * `GET /admin/referral-unpaid` takes it: `GET /admin/referral-payouts` keeps
 * `ReferralPayoutListQueryDto`, which has no `reason`, so the global pipe
 * still refuses `reason` there. This DTO has no `state` (BE-30b).
 * Another value is 400 in the IsIn words, which are
 * `ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE`. The pipe reports this key
 * before the inherited ones.
 */
export class ReferralUnpaidQueryDto
  extends ReferralPayoutQueryDto
  implements Pick<AdminV2ReferralUnpaidQuery, 'reason'>
{
  @ApiPropertyOptional({
    description: 'Why the bonus is not paid: gave_up, rounded_away or stuck',
    enum: ADMIN_V2_REFERRAL_UNPAID_REASONS,
  })
  @IsOptional()
  @IsIn(ADMIN_V2_REFERRAL_UNPAID_REASONS)
  reason?: AdminV2ReferralUnpaidReason;
}

/**
 * The insights panel's only input: which window to measure.
 *
 * The dashboard's range vocabulary verbatim — `7d`, `30d`, `90d`, `all`, or
 * `custom:YYYY-MM-DD:YYYY-MM-DD` — because the panel uses the dashboard's own
 * range control and an unrecognised token falls back to 30d rather than
 * failing. Validated as a string only, for the same reason the dashboard does:
 * the parser is the one authority on what a range means.
 */
export class ReferralInsightsQueryDto {
  @ApiPropertyOptional({
    description: 'Time range: 7d, 30d, 90d, all, or custom:<from>:<to>',
    default: '30d',
  })
  @IsOptional()
  @IsString()
  range?: string;
}

/**
 * #4971 (BE-19): one invite code, as typed into page 46's side panel. The
 * pipe checks only that it is text of a sane length; the service reads it
 * exactly as sign-up reads an invite (`normalizeReferralLinkValue`) and
 * answers the contract's 400 for anything that does not read as one.
 */
export class InviteCodeJourneysQueryDto implements AdminV2InviteCodeJourneysQuery {
  @ApiProperty({
    description:
      "An invite code (e.g. 4PLZ8N), or the inviter's member id from a referral_id link",
    maxLength: ADMIN_V2_INVITE_CODE_MAX_LENGTH,
  })
  @IsString()
  @MaxLength(ADMIN_V2_INVITE_CODE_MAX_LENGTH)
  code: string;
}
