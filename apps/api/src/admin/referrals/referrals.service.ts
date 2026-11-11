import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
  ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX,
  ADMIN_V2_REFERRAL_PAYOUT_STATES,
  ADMIN_V2_REFERRAL_UNPAID_REASONS,
  type AdminV2ReferralPayoutState,
  type AdminV2ReferralPayoutsCounts,
  type AdminV2ReferralPayoutsSummary,
  type AdminV2ReferralUnpaidMeta,
  type AdminV2ReferralUnpaidReason,
  type AdminV2ReferralUnpaidResponse,
  type AdminV2SummaryResponse,
} from '@gogocash/contracts';
import {
  mongoCaseInsensitiveRegex,
  requireObjectId,
  requireOneOf,
  trustMongoOperators,
} from 'src/common/mongo-query';
import { bangkokDayRange, isCalendarDay } from 'src/common/bangkok-calendar';
import { User } from 'src/user/schemas/user.schema';
import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import {
  referralBonusPaidAt,
  referralBonusStateOf,
  referralBonusTakenBackOf,
  type ReferralBonusState,
  type ReferralBonusTakenBack,
} from 'src/point/referral-bonus-state';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { dashboardRange } from '../dashboard/dashboard-range';
import { bangkokDayKey } from 'src/ads/rewarded-ads-day';
import { ReferralFunnelDay } from 'src/user/schemas/referral-funnel-day.schema';
import { ReferralVisit } from 'src/user/schemas/referral-visit.schema';
import {
  INVITE_CODE_JOURNEY_VISIT_SORT,
  REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
  inviteCodeJourneyVisitFilter,
  referralVisitConvertedIndexReady,
} from 'src/user/referral-visit-converted-index.migration';
import {
  bonusDebtRowFrom,
  bonusOwedSatang,
  classifyBonusDebt,
} from 'src/point/referral-bonus-watch';
import { resolveReferralBonusPercent } from 'src/point/referral-bonus-hook';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  CONVERSION_CAP_IDENTITY_FIELDS,
  loadOfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import { PURCHASE_TERMS_NET_FIELDS } from 'src/withdraw/withdraw-conversion-cap';
import { cutMoneyToMinor, sumMoneyLines } from 'src/withdraw/cut-money';
import { ReferralClaim } from 'src/user/schemas/referral-claim.schema';
import {
  QuestOutbox,
  type QuestOutboxDocument,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import {
  REFERRAL_CLAIM_STATUSES,
  REFERRAL_CLAIM_WAITING,
} from 'src/user/referral-claim';
import {
  settleReferralClaim,
  type ReferralClaimSettleDeps,
} from 'src/user/referral-claim-settle';
import {
  buildReferralJourney,
  serializeReferralJourney,
  type ReferralJourneyVisit,
} from './referral-journey';
import { ReferralLinkOpen } from 'src/user/schemas/referral-link-open.schema';
import { normalizeReferralLinkValue } from 'src/user/referral-link-open';
import {
  INVITE_CODE_JOURNEY_FIELDS,
  inviteCodeJourneysSince,
  memberIdOf,
  shapeInviteCodeJourneys,
  type InviteCodeJourneysSearch,
  type InviteCodeJourneyVisit,
} from './referral-invite-code-journeys';
import {
  type ReferralFunnelDeadLinkRow,
  type ReferralFunnelTallyRow,
  serializeReferralFunnel,
  shapeReferralFunnel,
} from './referral-funnel';

/**
 * A single miss on a busy code is noise, not a dead link — and one noisy row at
 * the top of the panel is enough to stop anyone reading the real ones.
 */
const REFERRAL_DEAD_LINK_MIN_OPENS = 5;

/** The panel is a worklist, not a report. Beyond this nobody acts on it. */
const REFERRAL_DEAD_LINK_LIMIT = 20;
import {
  FRIEND_CONVERSION_BANDS,
  friendConversionBand,
  summariseFriendEarnings,
  type FriendConversionBand,
} from './referral-friend-earnings';
import { buildReferralReceipt } from './referral-receipt';
import {
  assertInScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  marketScopeFilter,
  mergeMarketScope,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  thbSummaryTotal,
} from '../summary/admin-v2-summary';

/**
 * The one market the Referrals table reads. Tied to the THB label the table
 * prints beside every Earn figure: widen this and that label starts lying.
 */
const REFERRAL_LIST_MARKET = 'TH';

/**
 * The currency every figure on the panel is printed in. True only while the
 * panel is pinned to Thailand — the same coupling `REFERRAL_LIST_MARKET`
 * carries, named separately so widening one without the other is visible.
 */
const REFERRAL_CURRENCY = 'THB';

/** A whole user id as typed into the search box (#4067). */
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** What the invite code search says until its index is built (#5359). */
const INVITE_CODE_JOURNEYS_INDEX_NOT_READY_MESSAGE =
  'Invite code search is not set up yet: the converted-visit index has not been built. Ask an engineer to run npm run migrate:referral-visit-converted-index.';

/**
 * The Conversions filter as asked (#4067), or null for every friend.
 *
 * A band is worked out per friend from the payout ledger, over every
 * candidate, so it is offered on one member's friends only: the main list's
 * DTO has no such key, and this refusal stops an internal caller from turning
 * it into a read of the whole table.
 */
function conversionBandOf(query: {
  conversions?: string;
  inviter_id?: string;
}): FriendConversionBand | null {
  if (query.conversions === undefined || query.conversions === '') return null;
  const band = requireOneOf(
    query.conversions,
    FRIEND_CONVERSION_BANDS,
    'conversions filter',
  );
  if (!query.inviter_id) {
    throw new BadRequestException(
      'The conversions filter reads one member at a time.',
    );
  }
  return band;
}

/**
 * The Joined window as Bangkok calendar days (#4067), read the way the member
 * Activity read reads its Date filter: from 00:00 on `from` up to, and not
 * including, 00:00 on the day after `to`. Either end may be left open.
 */
function joinedWindowOf(
  from: string | undefined,
  to: string | undefined,
): { start?: Date; endExclusive?: Date } {
  for (const day of [from, to]) {
    if (day && !isCalendarDay(day)) {
      throw new BadRequestException(
        'Dates must be real calendar days written YYYY-MM-DD.',
      );
    }
  }
  if (from && to && from > to) {
    throw new BadRequestException('The start date is after the end date.');
  }
  const bounds = bangkokDayRange(from || '1970-01-01', to || '9999-12-31');
  return {
    start: from ? bounds.start : undefined,
    endExclusive: to ? bounds.endExclusive : undefined,
  };
}

/**
 * What counts as the friend having shopped.
 *
 * The dashboard's own definition of a real purchase (`approved | pending |
 * paid`), deliberately reused: `rejected` and `cancelled` are purchases that
 * unwound, and `quarantined` is the sentinel for a conversion we could not
 * attribute — counting any of them would inflate the one number that says
 * whether the offer works.
 */
const REFERRAL_PURCHASE_STATUSES = ['approved', 'pending', 'paid'] as const;

/** The panel's five figures, plus the window and currency they are true for. */
export type ReferralInsights = {
  range: string;
  currency: string;
  inviters: number;
  friends_joined: number;
  friends_shopped: number;
  /** `null`, never 0, when nobody joined: a rate with no denominator. */
  join_to_shop_percent: number | null;
  /** #4361: THB only. */
  bonus_paid: number;
  /**
   * #4361: paid bonuses credited in another currency, A to Z, each with its
   * count and its amount cut to 2 decimals, never added to `bonus_paid` and
   * never converted. Sent only when there is one.
   */
  bonus_paid_other_currencies?: {
    currency: string;
    count: number;
    amount: number;
    /** 18B (#4812): how many of them were taken back; sent only when one was. */
    taken_back_count?: number;
  }[];
  /**
   * #4361: paid bonuses whose currency cannot be read (no bonus row, or a
   * code that is not three letters), in no total. Sent only when there is one.
   */
  bonus_paid_currency_unknown?: number;
  /**
   * 18B (#4812): of the THB bonuses in `bonus_paid`, how many the clawback took
   * back. They stay in `bonus_paid`, which is gross. Sent only when there is one.
   */
  bonus_paid_taken_back?: number;
};

type ReferralInsightPeopleRow = {
  friends_joined?: number;
  friends_shopped?: number;
  inviters?: number;
};

function emptyReferralInsights(range: string): ReferralInsights {
  return {
    range,
    currency: REFERRAL_CURRENCY,
    inviters: 0,
    friends_joined: 0,
    friends_shopped: 0,
    join_to_shop_percent: null,
    bonus_paid: 0,
  };
}

function countOf(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * One decimal place, and `null` rather than 0 when there is nothing to divide
 * by. "0%" under an empty window reads as a measured failure of the offer,
 * which is the opposite of what an empty window means.
 */
function percentOf(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

/**
 * #3484 S2b (M1): the date window a payout is filtered by. A paid bonus is dated by
 * when it was paid (`paid_at`). A waiting or voided one, and a pre-cut-over paid one
 * that has no stamp, are dated by when they were minted (`createdAt`).
 */
function paidOrMintedWithin(
  range: Record<string, unknown>,
): Record<string, unknown> {
  const window = trustMongoOperators(range);
  return {
    $or: [{ paid_at: window }, { paid_at: null, createdAt: window }],
  };
}

/**
 * #4195 BE-30: the "why not paid" filter as asked, or null for every owed
 * bonus. The pipe already refuses any other value (`ReferralUnpaidQueryDto`);
 * this stops an internal caller from reading a misspelt reason as "nothing
 * owed".
 */
function unpaidReasonOf(
  reason: string | undefined,
): AdminV2ReferralUnpaidReason | null {
  if (reason === undefined) return null;
  return requireOneOf(
    reason,
    ADMIN_V2_REFERRAL_UNPAID_REASONS,
    'reason filter',
  );
}

/**
 * #4195 BE-30b: the payout ledger's state filter as asked, or null for every
 * row. The pipe already refuses any other value
 * (`ReferralPayoutListQueryDto`); this stops an internal caller's misspelt
 * state, or a row state such as `pending`, from reading as every row.
 */
function payoutFrameOf(
  state: string | undefined,
): AdminV2ReferralPayoutState | null {
  if (state === undefined) return null;
  return requireOneOf(state, ADMIN_V2_REFERRAL_PAYOUT_STATES, 'state filter');
}

/**
 * #4195 BE-30b: whether a payout in this state belongs to the asked frame,
 * by the split the summary counts: `paid`, or `not_paid` (waiting for the
 * partner, or voided).
 */
function inPayoutFrame(
  state: ReferralBonusState,
  frame: AdminV2ReferralPayoutState,
): boolean {
  return frame === 'paid' ? state === 'paid' : state !== 'paid';
}

/** The payout fields the ledger reads for its rows and their states. */
const PAYOUT_LEDGER_FIELDS =
  'referrer_id referee_id source_conversion_id bonus_amount idempotency_key voided_at createdAt';

/** A payout row as the ledger reads it, lean. */
type LedgerPayoutRow = Record<string, unknown> & {
  _id?: { toString(): string };
  voided_at?: unknown;
  createdAt?: unknown;
};

/** The key a payout shares with its bonus row; '' when it has none. */
function payoutKeyOf(row: Record<string, unknown>): string {
  return String(row.idempotency_key ?? '');
}

/**
 * #4195 BE-30: what is owed split by why, over every owed bonus whatever the
 * filter asks for. Each reason adds whole satang and divides by 100 once, as
 * `owedTotal` does, so the split and the total agree to the satang (adding
 * satang / 100 per bonus left binary dust such as 1.3900000000000001). An
 * unvalued bonus is counted and adds 0.
 */
function unpaidByReason(
  owed: readonly {
    reason: AdminV2ReferralUnpaidReason;
    satang: number | null;
  }[],
): AdminV2ReferralUnpaidMeta['byReason'] {
  const totals = new Map<
    AdminV2ReferralUnpaidReason,
    { satang: number; count: number }
  >();
  for (const o of owed) {
    const at = totals.get(o.reason) ?? { satang: 0, count: 0 };
    at.satang += o.satang ?? 0;
    at.count += 1;
    totals.set(o.reason, at);
  }
  const byReason: AdminV2ReferralUnpaidMeta['byReason'] = {};
  for (const [reason, at] of totals) {
    byReason[reason] = { owed: at.satang / 100, count: at.count };
  }
  return byReason;
}

/**
 * #3484 S2b (M3): the paid bonuses among payouts read with their states, in
 * whole satang. Each bonus is cut before it is added, and only a bonus that
 * reads as paid counts. The insights' Bonus paid and the #4361 Paid frame
 * total through this one rule.
 */
function paidSatangOf(
  rows: readonly { state: ReferralBonusState; bonus_amount?: unknown }[],
): number {
  let total = 0;
  for (const row of rows) {
    if (row.state !== 'paid') continue;
    total +=
      typeof row.bonus_amount === 'number'
        ? cutMoneyToMinor(row.bonus_amount)
        : 0;
  }
  return total;
}

/**
 * #4361: the currency a bonus row was credited in, read as the payout writer
 * reads a purchase's (`legacy-purchase-writer.ts`), because the writer
 * decided what was paid. Blank (`''`, null or missing) is THB, as the
 * writer's `|| 'THB'` reads it; a string is upper-cased, never trimmed. Null
 * when it cannot be read: any other non-string, or a string that is not then
 * three letters A to Z (the ISO 4217 shape, not checked against the list),
 * such as 764, 'BAHT' or ' USD'. A payout with no bonus row never reaches
 * this: `payoutBonusCurrencyOf` reads it as unknown.
 */
function bonusCurrencyCodeOf(value: unknown): string | null {
  if ((value ?? '') === '') return 'THB';
  if (typeof value !== 'string') return null;
  const code = value.toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

/**
 * #4361: the currency a payout's bonus was credited in, from its bonus row;
 * the payout row stores none. Null, never THB, when there is no bonus row (a
 * Point-era payout or damaged data): that currency cannot be known.
 */
function payoutBonusCurrencyOf(
  bonus: Record<string, unknown> | undefined,
): string | null {
  return bonus ? bonusCurrencyCodeOf(bonus.currency) : null;
}

/** #4361: a payout row with the state and the currency of its bonus row. */
type PayoutWithState = Record<string, unknown> & {
  state: ReferralBonusState;
  bonus_currency: string | null;
  /** 18B (#4812): a paid bonus taken back; it stays paid and in every total. */
  taken_back?: ReferralBonusTakenBack;
};

/**
 * #4361: the paid bonuses among payouts read with their states, split by the
 * currency each was credited in. One rule for the insights' Bonus paid and
 * the summary's paid total: THB in whole satang; each other currency, A to
 * Z, with its count and minor units, never added to THB and never converted;
 * and how many cannot be read, which join no total. Each bonus is cut to the
 * cent before it is added (`paidSatangOf`).
 */
function paidByCurrencyOf(rows: readonly PayoutWithState[]): {
  thbSatang: number;
  others: { currency: string; count: number; minor: number }[];
  unknown: number;
} {
  const byCurrency = new Map<string, PayoutWithState[]>();
  let unknown = 0;
  for (const row of rows) {
    if (row.state !== 'paid') continue;
    if (row.bonus_currency === null) {
      unknown += 1;
      continue;
    }
    const bonuses = byCurrency.get(row.bonus_currency) ?? [];
    bonuses.push(row);
    byCurrency.set(row.bonus_currency, bonuses);
  }
  const others = [...byCurrency.keys()]
    .sort()
    .filter((code) => code !== REFERRAL_CURRENCY)
    .map((code) => {
      const bonuses = byCurrency.get(code);
      return {
        currency: code,
        count: bonuses.length,
        minor: paidSatangOf(bonuses),
      };
    });
  return {
    thbSatang: paidSatangOf(byCurrency.get(REFERRAL_CURRENCY) ?? []),
    others,
    unknown,
  };
}

/**
 * 18B (#4812): how many paid bonuses the clawback took back, per currency, for
 * the insights to show beside Bonus paid. It follows `paidByCurrencyOf`: a
 * bonus whose currency cannot be read joins no count, as it joins no total.
 */
function takenBackByCurrencyOf(
  rows: readonly PayoutWithState[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.state !== 'paid' || row.taken_back === undefined) continue;
    if (row.bonus_currency === null) continue;
    counts.set(row.bonus_currency, (counts.get(row.bonus_currency) ?? 0) + 1);
  }
  return counts;
}

@Injectable()
export class ReferralsService {
  private readonly logger = new Logger(ReferralsService.name);

  /**
   * True only after the converted-visit index has been seen, and then it
   * stays: the migration never drops one. A refusal is not cached, so
   * building the index takes effect without a restart.
   */
  private inviteCodeJourneysIndexReady = false;

  /*
   * Three dependencies left with the dead endpoints (#2604): the `ReferralConfig`
   * singleton nothing read, the Point ledger the broken approve/reject wrote to,
   * and the activity log those two appended to. Everything here now is a read,
   * and a read writes no audit trail.
   */
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(ReferralPayout.name)
    private readonly referralPayoutModel: Model<ReferralPayout>,
    private readonly referralProgramme: ReferralProgrammeService,
    /*
     * The invite funnel (B4), read-only. Optional so every existing
     * construction of this service keeps working: a missing model means the
     * funnel screen shows nothing, never that the Referral page breaks.
     */
    @Optional()
    @InjectModel(ReferralFunnelDay.name)
    private readonly referralFunnelDayModel?: Model<ReferralFunnelDay>,
    @Optional()
    @InjectModel(ReferralVisit.name)
    private readonly referralVisitModel?: Model<ReferralVisit>,
    @Optional()
    @InjectModel(ReferralLinkOpen.name)
    private readonly referralLinkOpenModel?: Model<ReferralLinkOpen>,
    /* The missing-inviter queue (A3). Optional like the rest: without it the
     * queue is empty, never that the Referral page breaks. */
    @Optional()
    @InjectModel(ReferralClaim.name)
    private readonly referralClaimModel?: Model<ReferralClaim>,
    /*
     * The unpaid side of the payout ledger. Optional like the rest: without
     * these the unpaid list is empty, never that the Referral page breaks.
     */
    @Optional()
    @InjectModel(Conversion.name)
    private readonly conversionModel?: Model<Conversion>,
    @Optional()
    @InjectModel(FeeRate.name)
    private readonly feeRateModel?: Model<FeeRate>,
    /*
     * Where an approved claim queues the inviter's JOIN POINTS (#2819): an
     * operator's approval is evidence (owner decision D1). Optional like the
     * rest: without it a claim still settles, and simply queues nothing.
     */
    @Optional()
    @InjectModel(QuestOutbox.name)
    private readonly questOutboxModel?: Model<QuestOutboxDocument>,
    /*
     * The partner shops' live Max cap, so an unpaid bonus is valued the way it
     * would be paid (#2847). Optional like the rest: without it the unpaid
     * list is empty, never that the Referral page breaks.
     */
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
  ) {}

  /**
   * Every inviter bonus that is owed and has not been paid.
   *
   * The mirror of `listPayouts`, and the reason it exists: that ledger only
   * ever lists money that WAS paid, so an inviter who was never paid appears
   * nowhere on it and support cannot tell a correct zero from a payment that
   * broke.
   *
   * Owed is decided by the same functions the nightly report uses, so this
   * screen and the 6am note can never disagree about what a purchase owes.
   *
   * #4195 BE-30: `reason` keeps only that reason's bonuses in `data`,
   * `total`, `totalPages` and `owedTotal`, before the page is cut;
   * `byReason` still splits every owed bonus. Both add whole satang and
   * divide by 100 once.
   */
  async listUnpaid(
    query: { page?: string; limit?: string; reason?: string } = {},
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<AdminV2ReferralUnpaidResponse> {
    requireAdminGeoAccess(access);
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);
    const reason = unpaidReasonOf(query.reason);

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(1000, Math.max(1, Number(query.limit) || 20));

    if (!this.conversionModel || !this.feeRateModel || !this.offerModel) {
      return {
        data: [],
        meta: {
          total: 0,
          page,
          limit,
          totalPages: 1,
          owedTotal: 0,
          byReason: {},
        },
      };
    }

    const [fee, livePercent, docs] = await Promise.all([
      this.feeRateModel.findOne().lean().exec(),
      resolveReferralBonusPercent(this.feeRateModel),
      /*
       * Only rows the payout writer has marked. A small and slowly growing
       * slice of the conversions collection, and the only slice that can carry
       * a referral debt at all.
       */
      this.conversionModel
        .find({
          referral_bonus_dispatch_status: mongoose.trusted({ $exists: true }),
        })
        .select(
          'conversion_id user_id payout datetime_conversion ' +
            'referral_bonus_dispatch_status referral_bonus_dispatch_outcome ' +
            'referral_bonus_dispatch_next_attempt_at ' +
            'referral_bonus_dispatch_percent createdAt updatedAt ' +
            // A purchase reversed after its bonus was marked is no debt.
            'conversion_status ' +
            // Which catalogue row owns the friend's Max cap (#2847).
            CONVERSION_CAP_IDENTITY_FIELDS.join(' ') +
            ' ' +
            // #3106: the saved brand terms the purchase is paid on, when set.
            PURCHASE_TERMS_NET_FIELDS.join(' '),
        )
        .lean()
        .exec(),
    ]);

    const owed: {
      doc: Record<string, unknown>;
      reason: AdminV2ReferralUnpaidReason;
      satang: number | null;
      /** The friend's cashback the bonus was valued on. */
      netCashback: number | undefined;
    }[] = [];

    const markedDocs = (docs ?? []) as unknown as Record<string, unknown>[];
    // One offers read for every marked row, never one per row.
    const offerMaxCaps = await loadOfferMaxCapIndex(
      this.offerModel as never,
      markedDocs,
    );
    for (const doc of markedDocs) {
      const row = bonusDebtRowFrom(fee as never, doc as never, offerMaxCaps);
      const verdict = classifyBonusDebt(row, now);
      if (verdict.verdict !== 'owed') continue;
      const pinned = Number(row.referral_bonus_dispatch_percent);
      const percent = Number.isFinite(pinned) ? pinned : livePercent;
      let satang: number | null = null;
      try {
        satang = bonusOwedSatang(Number(row.netCashback), percent);
      } catch {
        // Owed but unvaluable. It still belongs on the screen — a row somebody
        // has to look at is exactly what support is here for.
        satang = null;
      }
      owed.push({
        doc,
        // `classifyBonusDebt` owes for gave_up, rounded_away or stuck only.
        reason: verdict.reason as AdminV2ReferralUnpaidReason,
        satang,
        netCashback: row.netCashback,
      });
    }

    // Largest first: the row that decides whether anybody acts goes on top.
    owed.sort((a, b) => (b.satang ?? 0) - (a.satang ?? 0));

    // #4195 BE-30: the filter keeps one reason's bonuses before the total
    // and the page are taken. `byReason` below still reads `owed`.
    const listed = reason ? owed.filter((o) => o.reason === reason) : owed;
    const owedTotalSatang = listed.reduce((sum, o) => sum + (o.satang ?? 0), 0);
    const pageRows = listed.slice(
      (page - 1) * limit,
      (page - 1) * limit + limit,
    );

    const friendIds = [
      ...new Set(
        pageRows
          .map((o) => (o.doc as { user_id?: unknown }).user_id?.toString())
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const friends = friendIds.length
      ? await this.userModel
          .find({ _id: mongoose.trusted({ $in: friendIds }) })
          .select('username referred_by')
          .lean()
          .exec()
      : [];
    const friendById = new Map(
      friends.map((f) => [
        f._id?.toString(),
        f as unknown as Record<string, unknown>,
      ]),
    );
    const inviterIds = [
      ...new Set(
        friends
          .map((f) => (f as { referred_by?: unknown }).referred_by?.toString())
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const inviters = inviterIds.length
      ? await this.userModel
          .find({ _id: mongoose.trusted({ $in: inviterIds }) })
          .select('username')
          .lean()
          .exec()
      : [];
    const inviterName = new Map(
      inviters.map((p) => [
        p._id?.toString(),
        (p as { username?: string }).username ?? '',
      ]),
    );

    return {
      data: pageRows.map((o) => {
        const friendId =
          (o.doc as { user_id?: unknown }).user_id?.toString() ?? '';
        const friend = friendById.get(friendId);
        const inviterId =
          (
            friend as { referred_by?: unknown } | undefined
          )?.referred_by?.toString() ?? '';
        return {
          _id: (o.doc as { _id?: unknown })._id?.toString(),
          conversion_id: (o.doc as { conversion_id?: number }).conversion_id,
          inviter: {
            _id: inviterId,
            username: inviterName.get(inviterId) ?? '',
          },
          friend: {
            _id: friendId,
            username:
              (friend as { username?: string } | undefined)?.username ?? '',
          },
          friend_cashback: Number(o.netCashback ?? 0),
          owed: o.satang === null ? null : o.satang / 100,
          reason: o.reason,
        };
      }),
      meta: {
        total: listed.length,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(listed.length / limit)),
        // Everything matching, not the page on screen: finance opens this to
        // total it, and a page total is wrong in the quiet way that gets
        // believed.
        owedTotal: owedTotalSatang / 100,
        /*
         * The same total split by why, and counted the same way — across
         * everything, not this page. The split decides the reaction: "฿12 of
         * rounding" and "฿12 that broke" are the same number and call for
         * completely different things.
         */
        byReason: unpaidByReason(owed),
      },
    };
  }

  /**
   * The invite funnel: where an invited friend stops (B4).
   *
   * Four questions, one payload, because the screen asks them together and a
   * page that fired four requests would render four times in four states.
   *
   * Thailand-only, like the insights above it and for the same reason: none of
   * these rows carries a country, so there is no honest per-market split to
   * offer. An empty country assignment gets an empty funnel rather than a
   * filtered-looking one.
   *
   * Recording is always on since #3101, so a zero means nobody opened an
   * invite link in the range, not that recording was switched off.
   */
  async getFunnel(query: { range?: string } = {}, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const window = dashboardRange(query.range, new Date());
    if (isEmptyCountryAssignment(access.countrySet)) {
      return serializeReferralFunnel(
        shapeReferralFunnel({ range: window.range, tally: [] }),
      );
    }
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);

    if (
      !this.referralFunnelDayModel ||
      !this.referralVisitModel ||
      !this.referralLinkOpenModel
    ) {
      return serializeReferralFunnel(
        shapeReferralFunnel({ range: window.range, tally: [] }),
      );
    }

    // The tally is keyed by a Bangkok calendar day, so the window is compared
    // as day strings rather than instants — the same clock the business uses,
    // and the only one under which "yesterday" means one thing.
    const dayFilter =
      window.range === 'all'
        ? {}
        : {
            day: mongoose.trusted({
              $gte: bangkokDayKey(window.current.from),
              $lte: bangkokDayKey(window.current.to),
            }),
          };
    const openedWindow =
      window.range === 'all'
        ? {}
        : {
            createdAt: mongoose.trusted({
              $gte: window.current.from,
              $lte: window.current.to,
            }),
          };

    const [tally, deadLinks, holdingRows] = await Promise.all([
      this.referralFunnelDayModel.aggregate<ReferralFunnelTallyRow>([
        { $match: dayFilter },
        {
          $group: {
            _id: { device: '$device', step: '$step' },
            count: mongoose.trusted({ $sum: '$count' }),
          },
        },
        {
          $project: {
            _id: 0,
            count: 1,
            device: '$_id.device',
            step: '$_id.step',
          },
        },
      ]),
      this.referralLinkOpenModel.aggregate<ReferralFunnelDeadLinkRow>([
        { $match: openedWindow },
        {
          $group: {
            _id: '$referral_code',
            opened: mongoose.trusted({ $sum: 1 }),
            shown: mongoose.trusted({ $sum: { $cond: ['$resolved', 1, 0] } }),
          },
        },
        // A single miss on a busy code is noise, not a dead link. The floor
        // keeps the panel to codes worth acting on.
        {
          $match: {
            opened: mongoose.trusted({ $gte: REFERRAL_DEAD_LINK_MIN_OPENS }),
          },
        },
        { $project: { _id: 0, opened: 1, referralCode: '$_id', shown: 1 } },
        { $limit: REFERRAL_DEAD_LINK_LIMIT },
      ]),
      this.referralVisitModel.aggregate<{
        visitors?: number;
        nextDeletion?: Date | null;
      }>([
        // Only rows that are still a stranger's. A converted row has no expiry
        // and is no longer what the retention promise is about.
        {
          $match: {
            expires_at: mongoose.trusted({ $exists: true, $ne: null }),
          },
        },
        {
          $group: {
            _id: null,
            nextDeletion: mongoose.trusted({ $min: '$expires_at' }),
            visitors: mongoose.trusted({ $sum: 1 }),
          },
        },
      ]),
    ]);

    return serializeReferralFunnel(
      shapeReferralFunnel({
        deadLinks,
        holding: {
          nextDeletion: holdingRows[0]?.nextDeletion ?? null,
          visitors: holdingRows[0]?.visitors ?? 0,
        },
        range: window.range,
        tally,
      }),
    );
  }

  async findAll(
    query: {
      page?: string;
      limit?: string;
      search?: string;
      inviter_id?: string;
      conversions?: string;
      joined_from?: string;
      joined_to?: string;
    },
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    // #4067: a malformed filter is refused the same way for every admin,
    // before anything is read.
    const band = conversionBandOf(query);
    const joined = joinedWindowOf(query.joined_from, query.joined_to);
    /*
     * Read once. The Conversions filter bands each friend against this limit,
     * and the table prints the same number under every count ("3 of 10"), so
     * a row the filter keeps can never contradict its own column.
     */
    const reward = await this.referralProgramme.rewardSettings();
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        data: [],
        meta: {
          total: 0,
          page,
          limit,
          totalPages: 0,
          max_conversions: reward.inviter_max_conversions,
        },
      };
    }

    /*
     * Thailand only, deliberately.
     *
     * The table prints Earn in THB, and a referral bonus is paid in the
     * friend's own conversion currency — THB here, USD everywhere else, with no
     * currency stored on the payout row to tell them apart. Listing other
     * markets would put a THB label over dollars and let a CSV export add the
     * two together. `mergeMarketScope` combines this with the admin's own
     * country assignment rather than replacing it, so a Thailand-only admin is
     * unaffected and an HQ admin is narrowed, never widened.
     */
    const filter: Record<string, any> = {
      referred_by: mongoose.trusted({ $exists: true, $nin: [null, ''] }),
      market: REFERRAL_LIST_MARKET,
    };

    /*
     * One member's own friends, for the Referrals tab on their profile.
     *
     * This REPLACES the "has any inviter" clause rather than joining it: two
     * conditions on one field would leave Mongo applying the last one written,
     * and a tab meant to show five friends would quietly show the whole table.
     * Validated as an id first, so a malformed value is a 400 and never a
     * filter Mongo cannot cast.
     */
    if (query.inviter_id) {
      filter.referred_by = requireObjectId(
        query.inviter_id,
        'inviter id',
      ).toHexString();
    }

    if (query.search) {
      const searchRegex = mongoCaseInsensitiveRegex(query.search);
      const clauses: Record<string, unknown>[] = [
        { email: searchRegex },
        { username: searchRegex },
      ];
      /*
       * #4067: support is often handed a user id, and the box says it takes
       * one. A whole id joins the email and username matches rather than
       * replacing them, and it lives inside `$or`, so the top-level `_id`
       * stays free for the Conversions filter below.
       */
      const typed = query.search.trim();
      if (OBJECT_ID_HEX.test(typed)) {
        clauses.push({ _id: new Types.ObjectId(typed) });
      }
      filter.$or = clauses;
    }

    if (joined.start || joined.endExclusive) {
      filter.createdAt = mongoose.trusted({
        ...(joined.start ? { $gte: joined.start } : {}),
        ...(joined.endExclusive ? { $lt: joined.endExclusive } : {}),
      });
    }

    /*
     * A new object, never `filter` changed in place: the candidate read inside
     * `friendIdsInBand` is handed `filter`, and must keep the question it asked.
     */
    const pageFilter: Record<string, any> = band
      ? {
          ...filter,
          _id: mongoose.trusted({
            $in: await this.friendIdsInBand(
              filter,
              band,
              reward.inviter_max_conversions,
              access,
            ),
          }),
        }
      : filter;

    const scopedFilter = mergeMarketScope(pageFilter, access.countrySet);

    const [users, total] = await Promise.all([
      this.userModel
        .find(scopedFilter)
        .select('email username referred_by referral_code createdAt')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.userModel.countDocuments(scopedFilter).exec(),
    ]);

    // Gather referrer IDs to look up referrer info
    const referrerIds = [
      ...new Set(
        users
          .map((u) => u.referred_by)
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const referrers = referrerIds.length
      ? await this.userModel
          .find(
            mergeMarketScope(
              { _id: mongoose.trusted({ $in: referrerIds }) },
              access.countrySet,
            ),
          )
          .select('email username')
          .lean()
          .exec()
      : [];

    const referrerMap = new Map(referrers.map((r) => [r._id?.toString(), r]));

    /*
     * What each friend has earned their inviter, for this page only.
     *
     * One query for the whole page rather than one per row: at a hundred rows
     * the per-row shape would be a hundred round trips behind a single screen,
     * and `referee_id` is indexed, so an `$in` over the page is a single seek.
     * Both numbers come from the payout ledger — see
     * `summariseFriendEarnings` for why the count is payouts and not every
     * approved purchase.
     */
    // Query on the ObjectIds themselves, summarise by their string form: the
    // stored `referee_id` is an ObjectId, and a string `$in` that failed to
    // cast would return no rows at all — a page of honest-looking zeros with
    // nothing on screen to say the join missed.
    const friendObjectIds = users
      .map((u) => u._id)
      .filter((id): id is NonNullable<typeof id> => Boolean(id));
    const friendIds = friendObjectIds.map((id) => id.toString());

    // #3484 S2b: each payout is read as the state of its bonus row, so earned
    // counts only what was paid and the waiting money is shown as pending.
    const payouts = friendObjectIds.length
      ? await this.payoutsWithStates(
          (await this.referralPayoutModel
            .find(
              { referee_id: mongoose.trusted({ $in: friendObjectIds }) },
              'referee_id bonus_amount idempotency_key voided_at createdAt',
            )
            .lean()
            .exec()) as unknown as Record<string, unknown>[],
        )
      : [];

    const earnings = summariseFriendEarnings(payouts, friendIds);

    const data = users.map((u) => {
      const referrer = referrerMap.get(u.referred_by ?? '');
      const id = u._id?.toString();
      const earned = (id ? earnings.get(id) : undefined) ?? {
        conversions: 0,
        earned: 0,
        pending: 0,
      };
      return {
        _id: id,
        email: u.email ?? '',
        username: u.username ?? '',
        referred_by: u.referred_by ?? '',
        referrer_email: referrer?.email ?? '',
        referrer_username: referrer?.username ?? '',
        referral_code: u.referral_code ?? '',
        createdAt: (u as any).createdAt,
        conversions: earned.conversions,
        earned: earned.earned,
        pending: earned.pending,
      };
    });

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        /*
         * The limit the table prints under each count ("3 of 10"). It belongs
         * in the response because GET /admin/referrals is open to a viewer
         * while the page that sets it is superadmin-only — a viewer fetching
         * it themselves would get a 403 and the column would lose its
         * denominator.
         */
        max_conversions: reward.inviter_max_conversions,
      },
    };
  }

  /**
   * The friends, among every one `filter` matches, whose paid-conversion
   * count falls in `band` (#4067).
   *
   * Counted by `summariseFriendEarnings`, the function that fills the table's
   * Conversions column, from the same payout rows. Read over every candidate,
   * never a page of them: banding page one alone would hide matches on page
   * two. Bounded by one member's friends (see `conversionBandOf`).
   */
  private async friendIdsInBand(
    filter: Record<string, any>,
    band: FriendConversionBand,
    maxConversions: number,
    access: AdminGeoAccess,
  ) {
    const candidates = await this.userModel
      .find(mergeMarketScope(filter, access.countrySet))
      .select('_id')
      .lean()
      .exec();
    const ids = candidates
      .map((u) => u._id)
      .filter((id): id is NonNullable<typeof id> => Boolean(id));
    if (!ids.length) return [];
    // #3484 S2b: a voided bonus frees its slot, so the band is read from the states.
    const payouts = await this.payoutsWithStates(
      (await this.referralPayoutModel
        .find(
          { referee_id: mongoose.trusted({ $in: ids }) },
          'referee_id bonus_amount idempotency_key voided_at createdAt',
        )
        .lean()
        .exec()) as unknown as Record<string, unknown>[],
    );
    const earnings = summariseFriendEarnings(
      payouts,
      ids.map((id) => id.toString()),
    );
    return ids.filter(
      (id) =>
        friendConversionBand(
          earnings.get(id.toString())?.conversions ?? 0,
          maxConversions,
        ) === band,
    );
  }

  /**
   * Why one friend earned their inviter what the table says.
   *
   * Scoped like every other read here: an admin who cannot see this friend
   * cannot see their payouts either. The paying limit rides along so the panel
   * can print "5 of 10" without a second call to a superadmin-only endpoint.
   */
  async getReceipt(friendId: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const friendObjectId = requireObjectId(friendId, 'friend id');

    const friend = await this.userModel.findById(friendObjectId).lean().exec();
    if (!friend) {
      throw new NotFoundException(`User ${friendId} not found`);
    }
    assertInScope(marketCodesOf(friend), access.countrySet);

    const inviterId = (friend as { referred_by?: string }).referred_by ?? '';
    const [inviter, payouts, reward] = await Promise.all([
      inviterId
        ? this.userModel
            .findById(inviterId)
            .select('username')
            .lean()
            .exec()
            .catch(() => null)
        : Promise.resolve(null),
      this.referralPayoutModel
        .find(
          { referee_id: friendObjectId },
          'source_conversion_id source_net_cashback percent bonus_amount createdAt idempotency_key voided_at',
        )
        .lean()
        .exec(),
      this.referralProgramme.rewardSettings(),
    ]);

    const receipt = buildReferralReceipt(
      payouts as unknown as Record<string, unknown>[],
      await this.bonusRowsByPayoutKey(
        (payouts as unknown as Record<string, unknown>[]).map((row) =>
          String(row.idempotency_key ?? ''),
        ),
      ),
    );

    return {
      inviter: {
        _id: inviterId,
        username: (inviter as { username?: string } | null)?.username ?? '',
      },
      friend: {
        _id: friend._id?.toString(),
        username: (friend as { username?: string }).username ?? '',
        createdAt: (friend as { createdAt?: unknown }).createdAt,
      },
      max_conversions: reward.inviter_max_conversions,
      ...receipt,
    };
  }

  /**
   * The missing-inviter claim queue (A3).
   *
   * Oldest first, because the alternative is that somebody waits behind newer
   * claims forever. Waiting only by default: a settled claim is audit, not
   * work. Waiting is `pending` AND `unmatched` (#3672): since every
   * missing-friend report is held for a person, a report that matched no
   * account is work too, and an operator should not need a second tab to
   * find it. Each row says which it is.
   *
   * Both members are named because an operator cannot judge a claim without
   * them — but nothing here says what either of them earns, and nothing here
   * can approve anything. Deciding is the separate, `admin`-gated call below.
   */
  async listReferralClaims(
    query: { status?: string; page?: string; limit?: string },
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);
    if (!this.referralClaimModel) return { items: [], total: 0 };

    const status = REFERRAL_CLAIM_STATUSES.includes(
      query?.status as (typeof REFERRAL_CLAIM_STATUSES)[number],
    )
      ? (query.status as string)
      : 'pending';
    const filter =
      status === 'pending'
        ? { status: mongoose.trusted({ $in: [...REFERRAL_CLAIM_WAITING] }) }
        : { status };
    const limit = Math.min(Math.max(Number(query?.limit) || 20, 1), 100);
    const page = Math.max(Number(query?.page) || 1, 1);

    const [rows, total] = await Promise.all([
      this.referralClaimModel
        .find(filter)
        .sort({ createdAt: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.referralClaimModel.countDocuments(filter).exec(),
    ]);

    const ids = (rows as unknown as Record<string, unknown>[]).flatMap((row) =>
      [row.claimant_id, row.inviter_id].filter(Boolean),
    );
    const people = await this.userModel
      .find({ _id: mongoose.trusted({ $in: ids }) })
      .select('username referral_code')
      .lean()
      .exec();
    const nameOf = new Map(
      (people as unknown as Record<string, unknown>[]).map((person) => [
        String(person._id),
        String(person.username ?? ''),
      ]),
    );

    return {
      items: (rows as unknown as Record<string, unknown>[]).map((row) => ({
        claimant_id: String(row.claimant_id ?? ''),
        claimant_name: nameOf.get(String(row.claimant_id ?? '')) ?? '',
        decided_at:
          row.decided_at instanceof Date ? row.decided_at.toISOString() : null,
        decided_by: typeof row.decided_by === 'string' ? row.decided_by : null,
        decided_reason:
          typeof row.decided_reason === 'string' ? row.decided_reason : null,
        /*
         * Whether our own funnel watched this friend arrive on this inviter's
         * invite (`route`) or there is only the inviter's word, recorded when
         * the report was sent (#3672). Empty on rows written before that.
         */
        evidence: typeof row.evidence === 'string' ? row.evidence : '',
        filed_at:
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        id: String(row._id ?? ''),
        inviter_id: String(row.inviter_id ?? ''),
        inviter_name: nameOf.get(String(row.inviter_id ?? '')) ?? '',
        /*
         * WHICH detail the inviter gave, never the detail itself — an operator
         * judging a claim needs to know a User ID was quoted rather than a phone
         * number somebody could have guessed. Empty on rows written by the
         * friend-side form this replaced, which carried a code instead.
         */
        named_by: typeof row.named_by === 'string' ? row.named_by : '',
        /*
         * The masked detail the inviter typed (`friend•••`, `081•••5678`), the
         * only form stored. For a report no account matched it is the one
         * hint staff have when looking for the account by hand (#3672).
         */
        masked: typeof row.masked === 'string' ? row.masked : '',
        referral_code: String(row.referral_code ?? ''),
        status: String(row.status ?? ''),
      })),
      total,
    };
  }

  /**
   * Settle one claim (A3).
   *
   * `admin`, not `viewer`, and it is the only route on this controller above
   * `viewer`: everything else here reads, and this one changes who a member's
   * future bonuses belong to.
   *
   * The rules live in `settleReferralClaim` — approval writes
   * `User.referred_by`, queues the inviter's quest join points (#2819), never
   * overwrites an inviter the friend gained in the meantime, and pays nobody.
   * The inviter earns from the friend's NEXT approved conversion, exactly as if
   * the link had worked; purchases already settled are not reopened.
   */
  async decideReferralClaim(
    claimId: string,
    input: {
      adminId: string;
      approve: boolean;
      /** For an `unmatched` report: the account found by hand (#3672). */
      friendId?: string | null;
      reason?: string | null;
    },
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);
    if (!this.referralClaimModel) {
      return { settled: false, status: 'not_found' as const };
    }

    return settleReferralClaim(
      {
        claimModel: this
          .referralClaimModel as unknown as ReferralClaimSettleDeps['claimModel'],
        userModel: this
          .userModel as unknown as ReferralClaimSettleDeps['userModel'],
        questOutboxModel: this.questOutboxModel as unknown as
          ReferralClaimSettleDeps['questOutboxModel'] | undefined,
        warn: (message) => this.logger.warn(message),
      },
      {
        adminId: input.adminId,
        approve: input.approve,
        claimId,
        friendId: input.friendId ?? null,
        now: new Date(),
        reason: input.reason ?? null,
      },
    );
  }

  /**
   * How one invited friend actually got here (A2).
   *
   * The funnel page answers "where do invited friends stop" for a whole market.
   * This answers it for the one person whose row an operator just opened: which
   * invite they came through, on what, what they agreed to, every step in order
   * and when they became a member.
   *
   * Only a friend who created an account can be read this way, and that is the
   * design rather than a limitation. A visitor who never signed up has no name
   * and no member page; they exist as a temporary view id that erases itself,
   * and they are counted on the funnel screen, never listed one by one.
   *
   * Scoped like the receipt it sits beside: the friend has to be inside this
   * operator's markets before anything is read about them.
   *
   * A visit without the friend's consent answers no landing time and no step
   * time (#5392): `serializeReferralJourney` holds that line for every visit.
   *
   * Answers an empty list rather than a 404 when nothing was recorded. A member
   * who joined before tracking existed, signed up on a different install from
   * the one that opened the invite, or stayed away ninety days before signing
   * up has no trail, so "no trail" is an ordinary state for a real member, not
   * a missing person.
   */
  async getFriendJourney(friendId: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const friendObjectId = requireObjectId(friendId, 'friend id');

    const friend = await this.userModel
      .findById(friendObjectId)
      // `market` is what the scope check reads. Without it every country
      // admin was refused every friend, their own country's too (#5392).
      .select('username market')
      .lean()
      .exec();
    if (!friend) {
      throw new NotFoundException(`User ${friendId} not found`);
    }
    assertInScope(marketCodesOf(friend), access.countrySet);

    if (!this.referralVisitModel) return { journeys: [] };

    const visits = await this.referralVisitModel
      .find({ converted_user_id: friendObjectId })
      .select(
        'consent_granted converted_at device first_seen_at last_seen_at link_shape referral_code steps_reached trail',
      )
      .lean()
      .exec();

    return {
      journeys: serializeReferralJourney(
        buildReferralJourney(visits as unknown as ReferralJourneyVisit[]),
      ),
    };
  }

  /**
   * One invite code's journeys, for page 46's side panel (#4971, BE-19).
   *
   * Joined friends only (founder decision, 1 Nov 2026): the members who
   * opened this invite before their account was made, inside the record
   * window, each with the steps already kept and, only for those who
   * accepted cookies, their times. Opened is not credited: sign-up stamps
   * every invite the phone opened, so a friend credited to another inviter
   * can be listed here too. A visitor who never joined is counted on the
   * funnel above it, never listed. Thailand only, like that funnel: an admin
   * whose markets leave out Thailand is refused, an empty assignment reads
   * nothing, and a friend whose market is not Thailand is left out even for
   * head office.
   *
   * The code is read exactly as sign-up reads it, so the panel finds what the
   * funnel recorded. A friend who arrived on the inviter's `referral_id` link
   * is recorded under the inviter's member id, so the search asks for both.
   * A code nobody joined through answers no journeys; the answer never says
   * whether the code exists. The inviter, when a member holds the code, goes
   * back beside the answer for the access log, never inside it.
   *
   * It reads through the converted-at index and answers 503 until that is
   * built (#5359, `migrate:referral-visit-converted-index`), never a scan.
   */
  async getInviteCodeJourneys(
    query: { code?: string },
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<InviteCodeJourneysSearch> {
    requireAdminGeoAccess(access);
    const code = normalizeReferralLinkValue(query?.code);
    if (!code) throw new BadRequestException(ADMIN_V2_INVITE_CODE_BAD_MESSAGE);
    const since = inviteCodeJourneysSince(now);
    const nobody = (inviterId: string | null) => ({
      answer: shapeInviteCodeJourneys({
        code,
        since,
        visits: [],
        friends: new Map(),
      }),
      inviterId,
    });

    if (isEmptyCountryAssignment(access.countrySet)) return nobody(null);
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);
    if (!this.referralVisitModel) return nobody(null);

    // The funnel's code/last-seen index walks every visit for the code, joined
    // or not, and sorts them in memory (#5359). Until the converted-at index
    // exists, refuse instead of scanning.
    await this.assertInviteCodeJourneysIndex(this.referralVisitModel);
    const invite = await this.inviteCodeLinkValues(code);
    // A sign-in converts a row only once the account exists, so a row whose
    // account was made inside the window converted inside it too: the
    // `converted_at` bound never drops a friend the window keeps. The read
    // is bounded; one row past the bound only proves a longer history.
    // It is hinted to the converted-at index by name, which ranges on
    // `converted_at` and returns rows in the sort's own order, so the limit
    // stops the scan at the bound. A hint to an index that is gone fails the
    // read; it never falls back to a scan.
    const read = (await this.referralVisitModel
      .find(inviteCodeJourneyVisitFilter(invite.values, since))
      .select(INVITE_CODE_JOURNEY_FIELDS)
      .sort(INVITE_CODE_JOURNEY_VISIT_SORT)
      .hint(REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX)
      .limit(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX + 1)
      .lean()
      .exec()) as unknown as InviteCodeJourneyVisit[];
    const capped = read.length > ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX;
    const visits = capped
      ? read.slice(0, ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX)
      : read;
    if (visits.length === 0) return nobody(invite.inviterId);

    // Each friend once, as stored, in the order of their latest conversion.
    const friendIds = new Map<string, unknown>();
    for (const visit of visits) {
      const id = memberIdOf(visit.converted_user_id);
      if (id && !friendIds.has(id)) friendIds.set(id, visit.converted_user_id);
    }
    // Thailand, with an unset market read as Thailand: the market fold every
    // country-scoped member list uses. The admin's own markets were checked
    // above and include Thailand, so they cannot narrow this further. The
    // creation time is what each row is judged and dated against.
    const friends = await this.userModel
      .find({
        _id: mongoose.trusted({ $in: [...friendIds.values()] }),
        ...marketScopeFilter([REFERRAL_LIST_MARKET]),
      })
      .select('_id createdAt')
      .lean()
      .exec();

    return {
      answer: shapeInviteCodeJourneys({
        code,
        since,
        visits,
        friends: new Map(
          (friends as { _id?: unknown; createdAt?: unknown }[]).map(
            (friend) => [memberIdOf(friend._id), friend.createdAt],
          ),
        ),
        capped,
      }),
      inviterId: invite.inviterId,
    };
  }

  private async assertInviteCodeJourneysIndex(
    visits: Model<ReferralVisit>,
  ): Promise<void> {
    if (this.inviteCodeJourneysIndexReady) return;
    const ready = await referralVisitConvertedIndexReady(visits.collection);
    if (!ready) {
      throw new ServiceUnavailableException({
        code: 'INVITE_CODE_JOURNEYS_INDEX_NOT_READY',
        message: INVITE_CODE_JOURNEYS_INDEX_NOT_READY_MESSAGE,
      });
    }
    this.inviteCodeJourneysIndexReady = true;
  }

  /**
   * Every value one invite is recorded under: the code, and its inviter's
   * member id (a `referral_id` link), whichever of the two was typed. Also
   * the inviter, when a member holds it: the access log names them.
   */
  private async inviteCodeLinkValues(
    code: string,
  ): Promise<{ values: string[]; inviterId: string | null }> {
    if (memberIdOf(code)) {
      const inviter = await this.userModel
        .findById(code)
        .select('referral_code')
        .lean()
        .exec();
      const own = normalizeReferralLinkValue(
        (inviter as { referral_code?: string } | null)?.referral_code,
      );
      return {
        values: own ? [code, own] : [code],
        inviterId: inviter ? code : null,
      };
    }
    const inviter = await this.userModel
      .findOne({ referral_code: code })
      .select('_id')
      .lean()
      .exec();
    const id = memberIdOf((inviter as { _id?: unknown } | null)?._id);
    return { values: id ? [code, id] : [code], inviterId: id || null };
  }

  /**
   * Everything the Referrals tab on one member's own page shows: who invited
   * them, their own invite code, the friends they invited, and the totals over
   * all of them.
   *
   * The rows come from `findAll` narrowed to this inviter rather than from a
   * query written again here. That is the whole point of the shape: the main
   * table and this tab read one code path, so they can never print different
   * numbers for the same friend — the failure that made the old referral
   * screens untrustworthy (#2604).
   *
   * The friends filters (#4067) narrow the rows only; the totals stay over
   * every friend, for the reason given on friendTotals.
   */
  async getUserSummary(
    userId: string,
    query: {
      page?: string;
      limit?: string;
      search?: string;
      conversions?: string;
      joined_from?: string;
      joined_to?: string;
    },
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    const userObjectId = requireObjectId(userId, 'user id');

    const user = await this.userModel.findById(userObjectId).lean().exec();
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    // The member being read, not the friends: an admin who cannot see this
    // country must not learn who its members invited by opening their profile.
    assertInScope(marketCodesOf(user), access.countrySet);

    const inviterId = (user as { referred_by?: string }).referred_by ?? '';

    const [page, invitedBy, totals] = await Promise.all([
      this.findAll(
        { ...query, inviter_id: userObjectId.toHexString() },
        access,
      ),
      inviterId
        ? this.userModel
            // The inviter can live in another market. An admin who cannot see
            // that market gets no header rather than the inviter's name.
            .findOne(mergeMarketScope({ _id: inviterId }, access.countrySet))
            .select('username')
            .lean()
            .exec()
            // A dangling `referred_by` is data we inherited, not a reason to
            // fail the page: the tab still has friends and totals to show.
            .catch(() => null)
        : Promise.resolve(null),
      this.friendTotals(userObjectId, access),
    ]);

    return {
      user: {
        _id: user._id?.toString(),
        username: (user as { username?: string }).username ?? '',
        referral_code: (user as { referral_code?: string }).referral_code ?? '',
      },
      invited_by: invitedBy
        ? {
            _id: inviterId,
            username: (invitedBy as { username?: string }).username ?? '',
          }
        : null,
      totals,
      ...page,
    };
  }

  /**
   * The three figures above the table, over EVERY friend this member invited.
   *
   * Deliberately not summed from the page: a headline that changed as an
   * operator clicked through would read as money appearing and disappearing.
   * Same market and country clauses as the list, so the totals can never
   * describe rows the table is not allowed to show.
   */
  private async friendTotals(
    inviterObjectId: Types.ObjectId,
    access: AdminGeoAccess,
  ): Promise<{
    friends: number;
    conversions: number;
    earned: number;
    pending: number;
  }> {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { friends: 0, conversions: 0, earned: 0, pending: 0 };
    }

    const friends = await this.userModel
      .find(
        mergeMarketScope(
          {
            referred_by: inviterObjectId.toHexString(),
            market: REFERRAL_LIST_MARKET,
          },
          access.countrySet,
        ),
      )
      .select('_id')
      .lean()
      .exec();

    const friendObjectIds = friends
      .map((f) => f._id)
      .filter((id): id is NonNullable<typeof id> => Boolean(id));
    if (!friendObjectIds.length) {
      return { friends: 0, conversions: 0, earned: 0, pending: 0 };
    }

    // #3484 S2b: paid bonuses are the earned total; the waiting ones are pending.
    const payouts = await this.payoutsWithStates(
      (await this.referralPayoutModel
        .find(
          { referee_id: mongoose.trusted({ $in: friendObjectIds }) },
          'referee_id bonus_amount idempotency_key voided_at createdAt',
        )
        .lean()
        .exec()) as unknown as Record<string, unknown>[],
    );

    const earnings = summariseFriendEarnings(
      payouts,
      friendObjectIds.map((id) => id.toString()),
    );

    let conversions = 0;
    const earned: number[] = [];
    const pending: number[] = [];
    for (const entry of earnings.values()) {
      conversions += entry.conversions;
      earned.push(entry.earned);
      pending.push(entry.pending);
    }

    return {
      friends: friendObjectIds.length,
      conversions,
      // #3106: a total of figures already cut to the satang, added in whole
      // satang and never rounded.
      earned: sumMoneyLines(earned),
      pending: sumMoneyLines(pending),
    };
  }

  /**
   * The five figures above the Referral page (#2609).
   *
   * Until this existed nothing in admin reported how the programme was doing:
   * not how many members were inviting, not how many invited friends went on to
   * shop, not what any of it had cost. The money rule was changed on 2026-09-10
   * — 15% of the friend's cashback instead of 10% of the brand's payout, a
   * deliberate increase — with no way to tell afterwards whether it worked.
   *
   * TWO ANCHORS, ON PURPOSE. The four people figures count by when the FRIEND
   * JOINED; `bonus_paid` counts by the day each paid bonus was paid (`paid_at`),
   * and a waiting or voided bonus by the day it was minted. They are different
   * questions and one range cannot answer both: a friend who joined in May and
   * shopped in September costs September's budget and belongs to May's cohort.
   * The money tile links to the payout ledger, which windows on the same rule —
   * so anchoring it anywhere else would hand an operator a total that the screen
   * behind it contradicts. Each tile prints its own anchor.
   *
   * THAILAND ONLY, and it refuses rather than empties — the same call the
   * payout ledger makes, for the same reason. A payout row carries no country
   * and no currency, so a filtered-looking figure would really be everyone's,
   * and a zeroed one reads as "the programme has paid nothing".
   */
  async getInsights(
    query: { range?: string } = {},
    access: AdminGeoAccess,
  ): Promise<ReferralInsights> {
    requireAdminGeoAccess(access);
    const window = dashboardRange(query.range, new Date());
    if (isEmptyCountryAssignment(access.countrySet)) {
      return emptyReferralInsights(window.range);
    }
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);

    /*
     * Absent for All time rather than opened to the epoch. `createdAt` only
     * exists on accounts written since timestamps were switched on, and a
     * `$gte: new Date(0)` silently drops every older one — an All-time total
     * that disagrees with the table listing those same members.
     */
    const withinWindow =
      window.range === 'all'
        ? {}
        : {
            createdAt: mongoose.trusted({
              $gte: window.current.from,
              $lte: window.current.to,
            }),
          };

    // #3484 S2b (M1): the money is windowed by when each bonus was paid, and a waiting
    // or voided one by when it was minted. The people keep their own window.
    const paidWindow =
      window.range === 'all'
        ? {}
        : paidOrMintedWithin({
            $gte: window.current.from,
            $lte: window.current.to,
          });

    const [people, payouts] = await Promise.all([
      this.userModel.aggregate<ReferralInsightPeopleRow>([
        {
          $match: {
            /*
             * Clause for clause the one `findAll` lists by. The panel sits
             * directly above that table, so a population that differs by even
             * the empty-string rows gives an operator two numbers for one
             * thing and no way to tell which is wrong.
             *
             * `market` is pinned rather than merged with the admin's own
             * countries: `assertInScope` above has already established they
             * may see Thailand, and merging would fold the pin into an `$and`
             * that means exactly the same thing less legibly.
             */
            referred_by: mongoose.trusted({ $exists: true, $nin: [null, ''] }),
            market: REFERRAL_LIST_MARKET,
            ...withinWindow,
          },
        },
        {
          /*
           * Existence, not a count: `$limit: 1` inside the sub-pipeline stops
           * at the friend's first qualifying purchase. "Have they shopped" is
           * the question, and a friend with two hundred conversions should not
           * cost two hundred documents to answer it.
           */
          $lookup: {
            from: 'conversions',
            let: { friend: '$_id' },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ['$user_id', '$$friend'] },
                  conversion_status: mongoose.trusted({
                    $in: [...REFERRAL_PURCHASE_STATUSES],
                  }),
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'purchases',
          },
        },
        {
          $group: {
            _id: null,
            friends_joined: mongoose.trusted({ $sum: 1 }),
            friends_shopped: mongoose.trusted({
              $sum: { $cond: [{ $gt: [{ $size: '$purchases' }, 0] }, 1, 0] },
            }),
            // The distinct inviters behind those friends. One member can
            // invite many, so this set is never larger than the friend count
            // the same stage is already holding.
            inviters: mongoose.trusted({ $addToSet: '$referred_by' }),
          },
        },
        {
          $project: {
            _id: 0,
            friends_joined: 1,
            friends_shopped: 1,
            inviters: mongoose.trusted({ $size: '$inviters' }),
          },
        },
      ]),
      /*
       * #3106: each paid bonus is cut to whole satang before it is added, so
       * the total is a whole number of satang and never a rounding of a float
       * sum. A row that is not a number adds nothing, as `$sum` would skip it.
       */
      /*
       * #3484 S2b (M3): the window's payouts, read once. Their bonus rows are read
       * next, and the money is summed in TypeScript from the states they give, so no
       * join runs inside the database.
       */
      this.referralPayoutModel
        .find(
          paidWindow,
          'idempotency_key bonus_amount voided_at createdAt paid_at',
        )
        .lean()
        .exec(),
    ]);
    // #4361: Bonus paid is THB only; a bonus credited in another currency is
    // listed apart, and one whose currency cannot be read is counted apart.
    const withStates = await this.payoutsWithStates(
      payouts as unknown as Record<string, unknown>[],
    );
    const paid = paidByCurrencyOf(withStates);
    // 18B (#4812): of the paid bonuses, how many the clawback took back, split
    // by currency as Bonus paid is. They stay in Bonus paid, which is gross
    // (founder, R119).
    const takenBack = takenBackByCurrencyOf(withStates);

    const row = people[0];
    const friendsJoined = countOf(row?.friends_joined);
    const friendsShopped = countOf(row?.friends_shopped);

    return {
      range: window.range,
      currency: REFERRAL_CURRENCY,
      inviters: countOf(row?.inviters),
      friends_joined: friendsJoined,
      friends_shopped: friendsShopped,
      join_to_shop_percent: percentOf(friendsShopped, friendsJoined),
      // Whole satang, summed in TypeScript from the paid THB bonuses of the
      // window and shown in baht. Each line was cut before it was added, so
      // nothing is rounded.
      bonus_paid: paid.thbSatang / 100,
      // #4361: sent only when there is one, so an all-THB answer is as before.
      ...(paid.others.length > 0
        ? {
            bonus_paid_other_currencies: paid.others.map((other) => ({
              currency: other.currency,
              count: other.count,
              amount: other.minor / 100,
              // 18B (#4812): sent only when one of them was taken back.
              ...(takenBack.has(other.currency)
                ? { taken_back_count: takenBack.get(other.currency) }
                : {}),
            })),
          }
        : {}),
      ...(paid.unknown > 0
        ? { bonus_paid_currency_unknown: paid.unknown }
        : {}),
      // 18B (#4812): of the THB bonuses in Bonus paid, how many were taken
      // back; sent only when there is one.
      ...(takenBack.has(REFERRAL_CURRENCY)
        ? { bonus_paid_taken_back: takenBack.get(REFERRAL_CURRENCY) }
        : {}),
    };
  }

  /**
   * The payout ledger: every referral bonus the programme has recorded, with where
   * each one stands (paid, waiting for the partner, or voided), #3484 S2b.
   *
   * The only surface on the money this programme spends. Until it existed
   * nobody could answer "who was paid this, and why" — not support, not
   * finance, not an engineer (#2605). The engine is still gated off, so in
   * production this starts empty and stays empty until the switch is thrown.
   * That is the point of building it first: the visibility goes in before the
   * money moves, not after.
   *
   * THAILAND ONLY, and bluntly so. A payout row records an amount with no
   * country and no currency, so there is no honest way to scope it per row.
   * Rather than show a country admin a filtered-looking list that is really
   * everyone's, or an empty one they would read as "nothing was paid", this
   * refuses anyone who cannot see Thailand. When a second market starts paying,
   * the row needs a country stamped on it at write time — far cheaper now,
   * while the collection is still empty.
   *
   * #4195 BE-30b: `state` keeps one frame's rows, `paid` or `not_paid`
   * (waiting for the partner, or voided), by the split the summary counts,
   * narrowed before the page is cut. It only narrows: a kept row is the row
   * the unfiltered ledger shows.
   */
  async listPayouts(
    query: {
      page?: string;
      limit?: string;
      search?: string;
      from?: string;
      to?: string;
      state?: string;
    },
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);
    const frame = payoutFrameOf(query.state);

    const page = Math.max(1, Number(query.page) || 1);
    // A thousand, not the list's hundred: the CSV export asks for everything
    // matching the filter, and the ceiling belongs here rather than in the
    // browser so a hand-written query cannot ask for the whole table at once.
    const limit = Math.min(1000, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const filter = this.payoutLedgerFilter(query);
    if (!filter) return this.emptyPayoutPage(page, limit);

    // #3484 S2b: each payout shows the state of its bonus row, read with it.
    const { rows, total, bonusByKey } =
      frame === null
        ? await this.payoutLedgerPage(filter, skip, limit)
        : await this.payoutLedgerFramePage(filter, frame, skip, limit);

    const partyIds = [
      ...new Set(
        rows.flatMap((r) => [
          (r as { referrer_id?: unknown }).referrer_id?.toString(),
          (r as { referee_id?: unknown }).referee_id?.toString(),
        ]),
      ),
    ].filter((id): id is string => Boolean(id));

    const parties = partyIds.length
      ? await this.userModel
          .find({ _id: mongoose.trusted({ $in: partyIds }) })
          .select('username')
          .lean()
          .exec()
      : [];
    const nameOf = new Map(
      parties.map((p) => [p._id?.toString(), (p as any).username ?? '']),
    );

    const party = (value: unknown) => {
      const id = value?.toString() ?? '';
      return { _id: id, username: nameOf.get(id) ?? '' };
    };

    return {
      data: rows.map((r) => {
        const input = {
          bonus: bonusByKey.get(payoutKeyOf(r)),
          payout: r as { voided_at?: unknown; createdAt?: unknown },
        };
        return {
          _id: r._id?.toString(),
          state: referralBonusStateOf(input),
          // Set only for a paid bonus: a waiting or voided one has no paid date.
          paid_at: referralBonusPaidAt(input),
          // 18B (#4812): a paid bonus taken back stays paid; this says so.
          ...(referralBonusTakenBackOf(input)
            ? { taken_back: referralBonusTakenBackOf(input) }
            : {}),
          conversion_id: (r as { source_conversion_id?: number })
            .source_conversion_id,
          inviter: party((r as { referrer_id?: unknown }).referrer_id),
          friend: party((r as { referee_id?: unknown }).referee_id),
          bonus: (r as { bonus_amount?: number }).bonus_amount ?? 0,
          // #4361: the currency its bonus row was credited in, or null when
          // it cannot be read; the payout row stores none.
          bonus_currency: payoutBonusCurrencyOf(input.bonus),
        };
      }),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  /**
   * The ledger's page with no state filter, read as before: one page of
   * payouts, newest first, counted in Mongo, and the bonus rows of that page.
   */
  private async payoutLedgerPage(
    filter: Record<string, any>,
    skip: number,
    limit: number,
  ): Promise<{
    rows: LedgerPayoutRow[];
    total: number;
    bonusByKey: Map<string, Record<string, unknown>>;
  }> {
    const [page, total] = await Promise.all([
      this.referralPayoutModel
        .find(filter)
        .select(PAYOUT_LEDGER_FIELDS)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.referralPayoutModel.countDocuments(filter).exec(),
    ]);
    const rows = page as unknown as LedgerPayoutRow[];
    const bonusByKey = await this.bonusRowsByPayoutKey(rows.map(payoutKeyOf));
    return { rows, total, bonusByKey };
  }

  /**
   * #4195 BE-30b: one frame's page. A row's state is read from its bonus row,
   * in another collection, so Mongo cannot count a frame: this reads every
   * payout the search and period match, newest first, and their bonus rows,
   * both bounded at the summary's time limit (a read that runs out fails the
   * list, never an empty page). It keeps the rows whose state is in the
   * frame, by the rule the summary counts with, then cuts the page, so
   * `total` is the frame's count.
   */
  private async payoutLedgerFramePage(
    filter: Record<string, any>,
    frame: AdminV2ReferralPayoutState,
    skip: number,
    limit: number,
  ): Promise<{
    rows: LedgerPayoutRow[];
    total: number;
    bonusByKey: Map<string, Record<string, unknown>>;
  }> {
    const payouts = (await this.referralPayoutModel
      .find(filter)
      .select(PAYOUT_LEDGER_FIELDS)
      .sort({ createdAt: -1 })
      .lean()
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec()) as unknown as LedgerPayoutRow[];
    const bonusByKey = await this.bonusRowsByPayoutKey(
      payouts.map(payoutKeyOf),
      ADMIN_V2_SUMMARY_MAX_TIME_MS,
    );
    const kept = payouts.filter((row) =>
      inPayoutFrame(
        referralBonusStateOf({
          bonus: bonusByKey.get(payoutKeyOf(row)),
          payout: row,
        }),
        frame,
      ),
    );
    return {
      rows: kept.slice(skip, skip + limit),
      total: kept.length,
      bonusByKey,
    };
  }

  /**
   * #4361 (BE-02, page 13): `GET /admin/referral-payouts/summary`, the Paid
   * and Not paid frames above the payout ledger. Both count the ledger's own
   * rows for the same search and period (paging ignored), by the state each
   * row shows: Paid, or Not paid (waiting for the partner, or voided), so the
   * two add up to the ledger's total. The paid total adds each paid THB bonus
   * cut to whole satang, by the rule the insights' Bonus paid uses. A bonus
   * credited in another currency (its bonus row says which; the payout row
   * stores none) totals in its own item, never added to THB and never
   * converted, and one whose currency cannot be read is counted apart and
   * added to no total. Thailand only and refused like the ledger; every read
   * is bounded.
   */
  async referralPayoutsSummary(
    query: { search?: string; from?: string; to?: string } = {},
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<AdminV2SummaryResponse<AdminV2ReferralPayoutsSummary>> {
    requireAdminGeoAccess(access);
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);
    const counts: AdminV2ReferralPayoutsCounts = { paid: 0, not_paid: 0 };
    let thbSatang = 0;
    const items: AdminV2ReferralPayoutsSummary['items'] = {};
    const filter = this.payoutLedgerFilter(query);
    if (filter) {
      const payouts = (await this.referralPayoutModel
        .find(filter, 'idempotency_key bonus_amount voided_at createdAt')
        .lean()
        .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
        .exec()) as unknown as Record<string, unknown>[];
      const rows = await this.payoutsWithStates(
        payouts,
        ADMIN_V2_SUMMARY_MAX_TIME_MS,
      );
      counts.paid = rows.filter((row) => row.state === 'paid').length;
      counts.not_paid = rows.length - counts.paid;
      // #4361: each paid bonus totals in the currency its bonus row was
      // credited in, read with its state. THB is the paid total; any other
      // currency is an item of its own, A to Z, never added to THB and never
      // converted.
      const paid = paidByCurrencyOf(rows);
      // Counted apart and added to no total. Sent only when there is one, so
      // an all-THB answer is the one #4734 sent.
      if (paid.unknown > 0) counts.paid_currency_unknown = paid.unknown;
      thbSatang = paid.thbSatang;
      for (const other of paid.others) {
        // Whole cents added and divided once, as `thbSummaryTotal` cuts THB.
        items[other.currency] = {
          counts: { paid: other.count },
          totals: {
            paid: { amount: other.minor / 100, currency: other.currency },
          },
        };
      }
    }
    return adminV2SummaryBlock(
      {
        counts,
        totals: { paid: thbSummaryTotal(thbSatang / 100) },
        items,
      },
      now,
    );
  }

  /**
   * #4361: the payout ledger's filter for its search and period, shared by
   * the rows (`listPayouts`) and the Paid and Not paid frames
   * (`referralPayoutsSummary`) so the two cannot drift. Null is the ledger's
   * answer for a search that is neither an order number nor an id: nothing.
   */
  private payoutLedgerFilter(query: {
    search?: string;
    from?: string;
    to?: string;
  }): Record<string, any> | null {
    const filter: Record<string, any> = {};

    const search = query.search?.trim() ?? '';
    if (search) {
      if (/^\d+$/.test(search)) {
        filter.source_conversion_id = Number(search);
      } else if (Types.ObjectId.isValid(search)) {
        // Either side of the payment. Support is handed a user id without being
        // told whether that person invited or was invited.
        const id = new Types.ObjectId(search);
        filter.$or = [{ referrer_id: id }, { referee_id: id }];
      } else {
        /*
         * Neither an order number nor an id. Answer with nothing rather than
         * dropping the clause: a narrow question answered with the whole ledger
         * reads as "these are the matches".
         */
        return null;
      }
    }

    const from = this.dayStart(query.from);
    const to = this.dayEnd(query.to);
    if (from || to) {
      // #3484 S2b (M1): the window reads a paid bonus by its paid day, and a waiting
      // or voided one by its mint day. `$and` keeps it apart from the search's `$or`.
      filter.$and = [
        ...(filter.$and ?? []),
        paidOrMintedWithin({
          ...(from ? { $gte: from } : {}),
          ...(to ? { $lte: to } : {}),
        }),
      ];
    }
    return filter;
  }

  /**
   * #3484 S2b: the bonus rows behind a set of payouts, keyed by payout key. A
   * payout's key is its bonus row's `referral_bonus_payout_key`, so one `$in`
   * reads them all. Without the conversion model no bonus row is found, and each
   * payout reads from its own row. #4361: with the currency each bonus was
   * credited in, so every caller reads the state and the currency together.
   */
  private async bonusRowsByPayoutKey(
    keys: readonly string[],
    maxTimeMS?: number,
  ): Promise<Map<string, Record<string, unknown>>> {
    const unique = [...new Set(keys.filter((key) => key !== ''))];
    if (unique.length === 0) return new Map();
    // #3484 S2b (L1): without the Conversion model a payout cannot be told paid from
    // waiting. The read fails loudly rather than returning an empty map, which would
    // read every payout as paid.
    if (!this.conversionModel) {
      throw new Error(
        'The referral bonus rows cannot be read: the Conversion model is not injected.',
      );
    }
    const read = this.conversionModel
      .find(
        {
          referral_bonus_payout_key: mongoose.trusted({
            $in: unique,
            $type: 'string',
          }),
        },
        'referral_bonus_payout_key conversion_status referral_bonus_settled_at currency referral_bonus_reversal_open_at referral_bonus_reversal_final_at',
      )
      .lean();
    // #4361: the summary bounds this read; every other caller reads unbounded.
    if (maxTimeMS !== undefined) read.maxTimeMS(maxTimeMS);
    const rows = (await read.exec()) as unknown as Record<string, unknown>[];
    return new Map(
      rows.map((row) => [String(row.referral_bonus_payout_key), row]),
    );
  }

  /**
   * #3484 S2b: each payout row, with the state of its bonus row. A payout with no
   * bonus row reads from its own void stamp, as `referralBonusStateOf` decides.
   * #4361: and the currency its bonus row was credited in, from the same read.
   */
  private async payoutsWithStates(
    rows: Record<string, unknown>[],
    maxTimeMS?: number,
  ): Promise<PayoutWithState[]> {
    const bonusByKey = await this.bonusRowsByPayoutKey(
      rows.map((row) => String(row.idempotency_key ?? '')),
      maxTimeMS,
    );
    let unbacked = 0;
    const withStates = rows.map((row) => {
      const bonus = bonusByKey.get(String(row.idempotency_key ?? ''));
      const state = referralBonusStateOf({ bonus, payout: row });
      // Minted after the cut-over with no bonus row: damaged data, read as waiting.
      if (!bonus && state === 'pending') unbacked += 1;
      const takenBack = referralBonusTakenBackOf({ bonus, payout: row });
      return {
        ...row,
        state,
        bonus_currency: payoutBonusCurrencyOf(bonus),
        ...(takenBack ? { taken_back: takenBack } : {}),
      };
    });
    if (unbacked > 0) {
      this.logger.warn(
        `${unbacked} referral payout(s) have no bonus row and were minted after the partner-paid cut-over; they read as waiting.`,
      );
    }
    return withStates;
  }

  private emptyPayoutPage(page: number, limit: number) {
    return {
      data: [] as unknown[],
      meta: { total: 0, page, limit, totalPages: 1 },
    };
  }

  /** Midnight at the start of the given day, or null when unset/unparseable. */
  private dayStart(value?: string): Date | null {
    if (!value?.trim()) return null;
    const date = new Date(`${value.trim()}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  /**
   * The last millisecond of the given day. A range typed as the 1st to the 30th
   * that stopped at midnight on the 30th would silently drop that whole day and
   * under-report the month.
   */
  private dayEnd(value?: string): Date | null {
    if (!value?.trim()) return null;
    const date = new Date(`${value.trim()}T23:59:59.999Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
}
