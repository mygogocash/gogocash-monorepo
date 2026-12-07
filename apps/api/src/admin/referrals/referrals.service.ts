import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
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
  requirePlainString,
} from 'src/common/mongo-query';
import { bangkokDayRange, isCalendarDay } from 'src/common/bangkok-calendar';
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
import {
  INVITE_CODE_JOURNEY_VISIT_SORT,
  REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
  inviteCodeJourneyVisitFilter,
} from 'src/user/referral-visit-converted-index.migration';
import {
  bonusDebtRowFrom,
  bonusOwedSatang,
  classifyBonusDebt,
} from 'src/point/referral-bonus-watch';
import { cutMoneyToMinor, sumMoneyLines } from 'src/withdraw/cut-money';
import {
  REFERRAL_CLAIM_STATUSES,
  REFERRAL_CLAIM_WAITING,
} from 'src/user/referral-claim';
import { ReferralPort } from 'src/user/referral.port';
import {
  buildReferralJourney,
  serializeReferralJourney,
  type ReferralJourneyVisit,
} from './referral-journey';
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
  DEAD_PERCENT_EXPRESSION,
  serializeReferralFunnel,
  shapeReferralFunnel,
} from './referral-funnel';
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
import {
  AdminReferralsPort,
  type AdminReferralsPayoutRow,
  isAdminReferralsPort,
} from './admin-referrals.port';
import { mongoAdminReferralsAdapterFromLegacyArgs } from './admin-referrals.mongo.adapter';

/**
 * A single miss on a busy code is noise, not a dead link — and one noisy row at
 * the top of the panel is enough to stop anyone reading the real ones.
 */
const REFERRAL_DEAD_LINK_MIN_OPENS = 5;

/** The panel is a worklist, not a report. Beyond this nobody acts on it. */
const REFERRAL_DEAD_LINK_LIMIT = 20;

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

const REFERRAL_PURCHASE_STATUSES = ['approved', 'pending', 'paid'] as const;

/** The panel's five figures, plus the window and currency they are true for. */
export type ReferralInsights = {
  range: string;
  currency: string;
  inviters: number;
  friends_joined: number;
  friends_shopped: number;
  join_to_shop_percent: number | null;
  bonus_paid: number;
  bonus_paid_other_currencies?: {
    currency: string;
    count: number;
    amount: number;
    taken_back_count?: number;
  }[];
  bonus_paid_currency_unknown?: number;
  bonus_paid_taken_back?: number;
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

function percentOf(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

function paidOrMintedWithin(
  range: Record<string, unknown>,
): Record<string, unknown> {
  return {
    $or: [{ paid_at: range }, { paid_at: null, createdAt: range }],
  };
}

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

function payoutFrameOf(
  state: string | undefined,
): AdminV2ReferralPayoutState | null {
  if (state === undefined) return null;
  return requireOneOf(state, ADMIN_V2_REFERRAL_PAYOUT_STATES, 'state filter');
}

function inPayoutFrame(
  state: ReferralBonusState,
  frame: AdminV2ReferralPayoutState,
): boolean {
  return frame === 'paid' ? state === 'paid' : state !== 'paid';
}

const PAYOUT_LEDGER_FIELDS =
  'referrer_id referee_id source_conversion_id bonus_amount idempotency_key voided_at createdAt';

type LedgerPayoutRow = AdminReferralsPayoutRow;

function payoutKeyOf(row: Record<string, unknown>): string {
  return String(row.idempotency_key ?? '');
}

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

function bonusCurrencyCodeOf(value: unknown): string | null {
  if ((value ?? '') === '') return 'THB';
  if (typeof value !== 'string') return null;
  const code = value.toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}

function payoutBonusCurrencyOf(
  bonus: Record<string, unknown> | undefined,
): string | null {
  return bonus ? bonusCurrencyCodeOf(bonus.currency) : null;
}

type PayoutWithState = Record<string, unknown> & {
  state: ReferralBonusState;
  bonus_currency: string | null;
  taken_back?: ReferralBonusTakenBack;
};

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
      const bonuses = byCurrency.get(code)!;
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

  private inviteCodeJourneysIndexReady = false;
  private readonly referrals: AdminReferralsPort;
  private readonly referralProgramme: ReferralProgrammeService;
  private readonly referralPort?: ReferralPort | null;

  constructor(
    port: AdminReferralsPort,
    referralProgramme: ReferralProgrammeService,
    referralPort?: ReferralPort | null,
  );
  constructor(
    userModel: unknown,
    referralPayoutModel: unknown,
    referralProgramme: unknown,
    referralFunnelDayModel?: unknown,
    referralVisitModel?: unknown,
    referralLinkOpenModel?: unknown,
    referralClaimModel?: unknown,
    conversionModel?: unknown,
    feeRateModel?: unknown,
    questOutboxModel?: unknown,
    offerModel?: unknown,
  );
  constructor(
    @Inject(AdminReferralsPort) portOrUserModel: AdminReferralsPort | unknown,
    @Inject(ReferralProgrammeService)
    referralProgrammeOrPayoutModel: ReferralProgrammeService | unknown,
    @Optional()
    @Inject(ReferralPort)
    referralPortOrProgramme?: ReferralPort | null | unknown,
    ...legacyArgs: unknown[]
  ) {
    if (isAdminReferralsPort(portOrUserModel)) {
      this.referrals = portOrUserModel;
      this.referralProgramme =
        referralProgrammeOrPayoutModel as ReferralProgrammeService;
      this.referralPort = referralPortOrProgramme as
        ReferralPort | null | undefined;
    } else {
      const legacy = mongoAdminReferralsAdapterFromLegacyArgs([
        portOrUserModel,
        referralProgrammeOrPayoutModel,
        referralPortOrProgramme,
        ...legacyArgs,
      ]);
      this.referrals = legacy.adapter;
      this.referralProgramme =
        legacy.referralProgramme as ReferralProgrammeService;
    }
  }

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

    if (!this.referrals.hasUnpaidDeps()) {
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

    const { fee, livePercent, markedDocs, offerMaxCaps } =
      await this.referrals.readUnpaidBonusInputs();

    const owed: {
      doc: Record<string, unknown>;
      reason: AdminV2ReferralUnpaidReason;
      satang: number | null;
      netCashback: number | undefined;
    }[] = [];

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
        satang = null;
      }
      owed.push({
        doc,
        reason: verdict.reason as AdminV2ReferralUnpaidReason,
        satang,
        netCashback: row.netCashback,
      });
    }

    owed.sort((a, b) => (b.satang ?? 0) - (a.satang ?? 0));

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
    const friends = await this.referrals.findUsersWithInviterByIds(friendIds);
    const friendById = new Map(friends.map((f) => [f._id?.toString(), f]));
    const inviterIds = [
      ...new Set(
        friends
          .map((f) => (f as { referred_by?: unknown }).referred_by?.toString())
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const inviters = await this.referrals.findUserUsernamesByIds(inviterIds);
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
        owedTotal: owedTotalSatang / 100,
        byReason: unpaidByReason(owed),
      },
    };
  }

  async getFunnel(query: { range?: string } = {}, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const window = dashboardRange(query.range, new Date());
    if (isEmptyCountryAssignment(access.countrySet)) {
      return serializeReferralFunnel(
        shapeReferralFunnel({ range: window.range, tally: [] }),
      );
    }
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);

    if (!this.referrals.hasFunnelDeps()) {
      return serializeReferralFunnel(
        shapeReferralFunnel({ range: window.range, tally: [] }),
      );
    }

    const dayFilter =
      window.range === 'all'
        ? {}
        : {
            day: {
              $gte: bangkokDayKey(window.current.from),
              $lte: bangkokDayKey(window.current.to),
            },
          };
    const openedWindow =
      window.range === 'all'
        ? {}
        : {
            createdAt: { $gte: window.current.from, $lte: window.current.to },
          };

    const { tally, deadLinks, holdingRows } =
      await this.referrals.readFunnelAggregates({
        dayFilter,
        openedWindow,
        minOpens: REFERRAL_DEAD_LINK_MIN_OPENS,
        deadLimit: REFERRAL_DEAD_LINK_LIMIT,
        deadPercentExpression: DEAD_PERCENT_EXPRESSION,
      });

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
    const band = conversionBandOf(query);
    const joined = joinedWindowOf(query.joined_from, query.joined_to);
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

    const filter: Record<string, any> = {
      referred_by: { $exists: true, $nin: [null, ''] },
      market: REFERRAL_LIST_MARKET,
    };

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
      const typed = query.search.trim();
      if (OBJECT_ID_HEX.test(typed)) {
        clauses.push({ _id: new Types.ObjectId(typed) });
      }
      filter.$or = clauses;
    }

    if (joined.start || joined.endExclusive) {
      filter.createdAt = {
        ...(joined.start ? { $gte: joined.start } : {}),
        ...(joined.endExclusive ? { $lt: joined.endExclusive } : {}),
      };
    }

    const pageFilter: Record<string, any> = band
      ? {
          ...filter,
          _id: {
            $in: await this.friendIdsInBand(
              filter,
              band,
              reward.inviter_max_conversions,
              access,
            ),
          },
        }
      : filter;

    const { users, total } = await this.referrals.findFriendsPage({
      filter: mergeMarketScope(pageFilter, access.countrySet),
      skip,
      limit,
    });

    const referrerIds = [
      ...new Set(
        users
          .map((u) => u.referred_by)
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const referrers = await this.referrals.findReferrersInScope(
      referrerIds,
      access.countrySet,
    );
    const referrerMap = new Map(referrers.map((r) => [r._id?.toString(), r]));

    const friendObjectIds = users
      .map((u) => u._id)
      .filter((id): id is NonNullable<typeof id> => Boolean(id));
    const friendIds = friendObjectIds.map((id) => id.toString());

    const payouts = friendObjectIds.length
      ? await this.payoutsWithStates(
          await this.referrals.findPayoutsByReferees(
            friendObjectIds as Types.ObjectId[],
            'referee_id bonus_amount idempotency_key voided_at createdAt',
          ),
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
        createdAt: u.createdAt,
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
        max_conversions: reward.inviter_max_conversions,
      },
    };
  }

  private async friendIdsInBand(
    filter: Record<string, any>,
    band: FriendConversionBand,
    maxConversions: number,
    access: AdminGeoAccess,
  ) {
    const candidates = await this.referrals.findCandidateFriendIdsInScope(
      filter,
      access.countrySet,
    );
    const ids = candidates
      .map((u) => u._id)
      .filter((id): id is NonNullable<typeof id> => Boolean(id));
    if (!ids.length) return [];
    const payouts = await this.payoutsWithStates(
      await this.referrals.findPayoutsByReferees(
        ids as Types.ObjectId[],
        'referee_id bonus_amount idempotency_key voided_at createdAt',
      ),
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

  async getReceipt(friendId: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const friendObjectId = requireObjectId(friendId, 'friend id');

    const friend = await this.referrals.findUserById(friendObjectId);
    if (!friend) {
      throw new NotFoundException(`User ${friendId} not found`);
    }
    assertInScope(marketCodesOf(friend), access.countrySet);

    const inviterId = (friend as { referred_by?: string }).referred_by ?? '';
    const [inviter, payouts, reward] = await Promise.all([
      inviterId
        ? this.referrals.findUserUsernameByIdCatching(inviterId)
        : Promise.resolve(null),
      this.referrals.findPayoutsByReferees(
        [friendObjectId],
        'source_conversion_id source_net_cashback percent bonus_amount createdAt idempotency_key voided_at',
      ),
      this.referralProgramme.rewardSettings(),
    ]);

    const receipt = buildReferralReceipt(
      payouts,
      await this.bonusRowsByPayoutKey(
        payouts.map((row) => String(row.idempotency_key ?? '')),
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

  async listReferralClaims(
    query: { status?: string; page?: string; limit?: string },
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);
    if (!this.referrals.hasClaimsDep()) return { items: [], total: 0 };

    const status =
      typeof query?.status === 'string' &&
      REFERRAL_CLAIM_STATUSES.includes(
        query.status as (typeof REFERRAL_CLAIM_STATUSES)[number],
      )
        ? requirePlainString(query.status, 'status')
        : 'pending';
    const filter =
      status === 'pending'
        ? { status: { $in: [...REFERRAL_CLAIM_WAITING] } }
        : { status };
    const limit = Math.min(Math.max(Number(query?.limit) || 20, 1), 100);
    const page = Math.max(Number(query?.page) || 1, 1);

    const { rows, total } = await this.referrals.findReferralClaimsPage({
      filter,
      skip: (page - 1) * limit,
      limit,
    });

    const ids = rows.flatMap((row) =>
      [row.claimant_id, row.inviter_id].filter(Boolean),
    );
    const people = await this.referrals.findClaimPartiesByIds(ids);
    const nameOf = new Map(
      people.map((person) => [
        String(person._id),
        String(person.username ?? ''),
      ]),
    );

    return {
      items: rows.map((row) => ({
        claimant_id: String(row.claimant_id ?? ''),
        claimant_name: nameOf.get(String(row.claimant_id ?? '')) ?? '',
        decided_at:
          row.decided_at instanceof Date ? row.decided_at.toISOString() : null,
        decided_by: typeof row.decided_by === 'string' ? row.decided_by : null,
        decided_reason:
          typeof row.decided_reason === 'string' ? row.decided_reason : null,
        evidence: typeof row.evidence === 'string' ? row.evidence : '',
        filed_at:
          row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
        id: String(row._id ?? ''),
        inviter_id: String(row.inviter_id ?? ''),
        inviter_name: nameOf.get(String(row.inviter_id ?? '')) ?? '',
        named_by: typeof row.named_by === 'string' ? row.named_by : '',
        masked: typeof row.masked === 'string' ? row.masked : '',
        referral_code: String(row.referral_code ?? ''),
        status: String(row.status ?? ''),
      })),
      total,
    };
  }

  async decideReferralClaim(
    claimId: string,
    input: {
      adminId: string;
      approve: boolean;
      friendId?: string | null;
      reason?: string | null;
    },
    access: AdminGeoAccess,
  ) {
    requireAdminGeoAccess(access);
    assertInScope([REFERRAL_LIST_MARKET], access.countrySet);
    if (!this.referrals.hasClaimsDep()) {
      return { settled: false, status: 'not_found' as const };
    }

    return this.referrals.settleClaim(
      {
        adminId: input.adminId,
        approve: input.approve,
        claimId,
        friendId: input.friendId ?? null,
        now: new Date(),
        reason: input.reason ?? null,
      },
      (message) => this.logger.warn(message),
    );
  }

  async getFriendJourney(friendId: string, access: AdminGeoAccess) {
    requireAdminGeoAccess(access);
    const friendObjectId = requireObjectId(friendId, 'friend id');

    const friend = await this.referrals.findUserById(
      friendObjectId,
      'username market',
    );
    if (!friend) {
      throw new NotFoundException(`User ${friendId} not found`);
    }
    assertInScope(marketCodesOf(friend), access.countrySet);

    if (!this.referrals.hasVisitDep()) return { journeys: [] };

    const visits = this.referralPort
      ? await this.referralPort.findVisitsConvertedBy(friendObjectId)
      : await this.referrals.findConvertedVisitsForFriend(
          friendObjectId,
          'consent_granted converted_at device first_seen_at last_seen_at link_shape referral_code steps_reached trail',
        );

    return {
      journeys: serializeReferralJourney(
        buildReferralJourney(visits as unknown as ReferralJourneyVisit[]),
      ),
    };
  }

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
    if (!this.referrals.hasVisitDep()) return nobody(null);

    await this.assertInviteCodeJourneysIndex();
    const invite = await this.inviteCodeLinkValues(code);
    const read = (await this.referrals.findInviteCodeJourneyVisits({
      filter: inviteCodeJourneyVisitFilter(invite.values, since),
      select: INVITE_CODE_JOURNEY_FIELDS,
      sort: INVITE_CODE_JOURNEY_VISIT_SORT,
      hint: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
      limit: ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX + 1,
    })) as unknown as InviteCodeJourneyVisit[];
    const capped = read.length > ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX;
    const visits = capped
      ? read.slice(0, ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX)
      : read;
    if (visits.length === 0) return nobody(invite.inviterId);

    const friendIds = new Map<string, unknown>();
    for (const visit of visits) {
      const id = memberIdOf(visit.converted_user_id);
      if (id && !friendIds.has(id)) friendIds.set(id, visit.converted_user_id);
    }
    const friends = await this.referrals.findFriendsByIdsWithMarketScope(
      [...friendIds.values()],
      marketScopeFilter([REFERRAL_LIST_MARKET]),
    );

    return {
      answer: shapeInviteCodeJourneys({
        code,
        since,
        visits,
        friends: new Map(
          friends.map((friend) => [memberIdOf(friend._id), friend.createdAt]),
        ),
        capped,
      }),
      inviterId: invite.inviterId,
    };
  }

  private async assertInviteCodeJourneysIndex(): Promise<void> {
    if (this.inviteCodeJourneysIndexReady) return;
    const ready = await this.referrals.isInviteCodeJourneysIndexReady();
    if (!ready) {
      throw new ServiceUnavailableException({
        code: 'INVITE_CODE_JOURNEYS_INDEX_NOT_READY',
        message: INVITE_CODE_JOURNEYS_INDEX_NOT_READY_MESSAGE,
      });
    }
    this.inviteCodeJourneysIndexReady = true;
  }

  private async inviteCodeLinkValues(
    code: string,
  ): Promise<{ values: string[]; inviterId: string | null }> {
    if (memberIdOf(code)) {
      const inviter = await this.referrals.findInviterCodeById(code);
      const own = normalizeReferralLinkValue(inviter?.referral_code);
      return {
        values: own ? [code, own] : [code],
        inviterId: inviter ? code : null,
      };
    }
    const inviter = await this.referrals.findInviterIdByCode(code);
    const id = memberIdOf(inviter?._id);
    return { values: id ? [code, id] : [code], inviterId: id || null };
  }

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

    const user = await this.referrals.findUserById(userObjectId);
    if (!user) {
      throw new NotFoundException(`User ${userId} not found`);
    }
    assertInScope(marketCodesOf(user), access.countrySet);

    const inviterId = (user as { referred_by?: string }).referred_by ?? '';

    const [page, invitedBy, totals] = await Promise.all([
      this.findAll(
        { ...query, inviter_id: userObjectId.toHexString() },
        access,
      ),
      inviterId
        ? this.referrals.findUserUsernameInScopeCatching(
            inviterId,
            access.countrySet,
          )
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

    const friends = await this.referrals.findFriendsForSummary({
      inviterIdHex: inviterObjectId.toHexString(),
      market: REFERRAL_LIST_MARKET,
      countrySet: access.countrySet,
    });

    const friendObjectIds = friends
      .map((f) => f._id)
      .filter((id): id is NonNullable<typeof id> => Boolean(id));
    if (!friendObjectIds.length) {
      return { friends: 0, conversions: 0, earned: 0, pending: 0 };
    }

    const payouts = await this.payoutsWithStates(
      await this.referrals.findPayoutsByReferees(
        friendObjectIds as Types.ObjectId[],
        'referee_id bonus_amount idempotency_key voided_at createdAt',
      ),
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
      earned: sumMoneyLines(earned),
      pending: sumMoneyLines(pending),
    };
  }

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

    const withinWindow =
      window.range === 'all'
        ? {}
        : {
            createdAt: {
              $gte: window.current.from,
              $lte: window.current.to,
            },
          };

    const paidWindow =
      window.range === 'all'
        ? {}
        : paidOrMintedWithin({
            $gte: window.current.from,
            $lte: window.current.to,
          });

    const { people, payouts } = await this.referrals.readInsightsData({
      listMarket: REFERRAL_LIST_MARKET,
      withinWindow,
      paidWindow,
      purchaseStatuses: REFERRAL_PURCHASE_STATUSES,
    });
    const withStates = await this.payoutsWithStates(payouts);
    const paid = paidByCurrencyOf(withStates);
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
      bonus_paid: paid.thbSatang / 100,
      ...(paid.others.length > 0
        ? {
            bonus_paid_other_currencies: paid.others.map((other) => ({
              currency: other.currency,
              count: other.count,
              amount: other.minor / 100,
              ...(takenBack.has(other.currency)
                ? { taken_back_count: takenBack.get(other.currency) }
                : {}),
            })),
          }
        : {}),
      ...(paid.unknown > 0
        ? { bonus_paid_currency_unknown: paid.unknown }
        : {}),
      ...(takenBack.has(REFERRAL_CURRENCY)
        ? { bonus_paid_taken_back: takenBack.get(REFERRAL_CURRENCY) }
        : {}),
    };
  }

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
    const limit = Math.min(1000, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const filter = this.payoutLedgerFilter(query);
    if (!filter) return this.emptyPayoutPage(page, limit);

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

    const parties = await this.referrals.findUserUsernamesByIds(partyIds);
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
          paid_at: referralBonusPaidAt(input),
          ...(referralBonusTakenBackOf(input)
            ? { taken_back: referralBonusTakenBackOf(input) }
            : {}),
          conversion_id: (r as { source_conversion_id?: number })
            .source_conversion_id,
          inviter: party((r as { referrer_id?: unknown }).referrer_id),
          friend: party((r as { referee_id?: unknown }).referee_id),
          bonus: (r as { bonus_amount?: number }).bonus_amount ?? 0,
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

  private async payoutLedgerPage(
    filter: Record<string, any>,
    skip: number,
    limit: number,
  ): Promise<{
    rows: LedgerPayoutRow[];
    total: number;
    bonusByKey: Map<string, Record<string, unknown>>;
  }> {
    const { rows, total } = await this.referrals.findPayoutLedgerPage({
      filter,
      select: PAYOUT_LEDGER_FIELDS,
      skip,
      limit,
    });
    const bonusByKey = await this.bonusRowsByPayoutKey(rows.map(payoutKeyOf));
    return { rows, total, bonusByKey };
  }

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
    const payouts = await this.referrals.findPayoutLedgerAll({
      filter,
      select: PAYOUT_LEDGER_FIELDS,
      maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS,
      sortDesc: true,
    });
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
      const payouts = await this.referrals.findPayoutLedgerAll({
        filter,
        select: 'idempotency_key bonus_amount voided_at createdAt',
        maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS,
      });
      const rows = await this.payoutsWithStates(
        payouts,
        ADMIN_V2_SUMMARY_MAX_TIME_MS,
      );
      counts.paid = rows.filter((row) => row.state === 'paid').length;
      counts.not_paid = rows.length - counts.paid;
      const paid = paidByCurrencyOf(rows);
      if (paid.unknown > 0) counts.paid_currency_unknown = paid.unknown;
      thbSatang = paid.thbSatang;
      for (const other of paid.others) {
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
        const id = new Types.ObjectId(search);
        filter.$or = [{ referrer_id: id }, { referee_id: id }];
      } else {
        return null;
      }
    }

    const from = this.dayStart(query.from);
    const to = this.dayEnd(query.to);
    if (from || to) {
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

  private async bonusRowsByPayoutKey(
    keys: readonly string[],
    maxTimeMS?: number,
  ): Promise<Map<string, Record<string, unknown>>> {
    const unique = [...new Set(keys.filter((key) => key !== ''))];
    if (unique.length === 0) return new Map();
    const rows = await this.referrals.findConversionBonusRowsByKeys(
      unique,
      maxTimeMS,
    );
    return new Map(
      rows.map((row) => [String(row.referral_bonus_payout_key), row]),
    );
  }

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

  private dayStart(value?: string): Date | null {
    if (!value?.trim()) return null;
    const date = new Date(`${value.trim()}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  private dayEnd(value?: string): Date | null {
    if (!value?.trim()) return null;
    const date = new Date(`${value.trim()}T23:59:59.999Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
}
