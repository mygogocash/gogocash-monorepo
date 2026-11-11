import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types, type PipelineStage } from 'mongoose';
import type {
  AdminV2MemberMessagesQuery,
  AdminV2MemberMessagesResponse,
  AdminV2MemberSignInsQuery,
  AdminV2MemberSignInsResponse,
} from '@gogocash/contracts';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { bangkokDayRange, isCalendarDay } from 'src/common/bangkok-calendar';
import {
  anomalousApprovedConversionStatusMongoMatch,
  canonicalConversionStatus,
} from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  GoGoPassBillingMemberDataService,
  type GoGoPassBillingMemberPage,
} from 'src/customer-billing/gogopass-billing-member-data.service';
import { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';
import { referralBonusTakenBackOf } from 'src/point/referral-bonus-state';
import { Point } from 'src/point/schemas/point.schema';
import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { buildConversionOfferLookupVariables } from 'src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from 'src/withdraw/conversion-payout-stages';
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
  isSyntheticPayoutConversion,
  notASyntheticPayoutFilter,
} from 'src/withdraw/synthetic-payout-conversion';
import { resolveMaxCapEnforceFrom } from 'src/withdraw/withdraw-conversion-cap';
import {
  HQ_ACCESS,
  assertInScope,
  marketCodesOf,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { MemberMessagesService } from './member-messages.service';
import {
  MEMBER_ACTIVITY_TYPES,
  type MemberActivityEvent,
  type MemberActivityPage,
  type MemberActivityRelatedType,
  type MemberActivityType,
} from './member-activity.types';

export const MEMBER_ACTIVITY_MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

/**
 * Friends are listed for Thailand only, the same pin as the Referrals tab
 * (`REFERRAL_LIST_MARKET` in referrals.service.ts), so the timeline never
 * shows a friend the tab would not.
 */
const REFERRAL_LIST_MARKET = 'TH';

export type MemberActivityQuery = {
  type?: readonly string[];
  /** Bangkok calendar day, `YYYY-MM-DD`, inclusive. */
  from?: string;
  /** Bangkok calendar day, `YYYY-MM-DD`, inclusive. */
  to?: string;
  search?: string;
  page?: number;
  limit?: number;
};

type Row = Record<string, unknown> & { _id: unknown };

type Source = 'withdraw' | 'conversion' | 'adjustment' | 'point' | 'friend';

/**
 * One event type = one query. A withdrawal makes up to four events, each with
 * its own timestamp field, so each type is fetched sorted by ITS time. That is
 * what keeps the bounded merge below correct.
 */
type EventSpec = {
  type: MemberActivityType;
  title: string;
  source: Source;
  timeField: string;
  /** The extra condition this type adds to the member's rows. */
  where: Record<string, unknown>;
  /** Text fields the search box matches with an escaped regex. */
  searchFields: readonly string[];
  idSuffix: string;
};

const PURCHASE: Record<string, unknown> = { ...notASyntheticPayoutFilter };

const EVENT_SPECS: readonly EventSpec[] = [
  {
    type: 'withdrawal_requested',
    title: 'Withdrawal requested',
    source: 'withdraw',
    timeField: 'createdAt',
    where: {},
    searchFields: [],
    idSuffix: 'requested',
  },
  {
    type: 'withdrawal_approved',
    title: 'Withdrawal approved',
    source: 'withdraw',
    timeField: 'approved_at',
    where: {},
    searchFields: [],
    idSuffix: 'approved',
  },
  {
    type: 'withdrawal_paid',
    title: 'Withdrawal paid',
    source: 'withdraw',
    timeField: 'paid_at',
    where: {},
    searchFields: [],
    idSuffix: 'paid',
  },
  {
    // No `rejected_at` exists on a withdrawal; `updatedAt` is the closest
    // record of when it was rejected.
    type: 'withdrawal_rejected',
    title: 'Withdrawal rejected',
    source: 'withdraw',
    timeField: 'updatedAt',
    where: { status: 'rejected' },
    searchFields: [],
    idSuffix: 'rejected',
  },
  {
    type: 'withdrawal_returned',
    title: 'Withdrawal returned',
    source: 'withdraw',
    timeField: 'returned_at',
    where: {},
    searchFields: [],
    idSuffix: 'returned',
  },
  {
    type: 'cashback_tracked',
    title: 'Cashback tracked',
    source: 'conversion',
    timeField: 'datetime_conversion',
    where: PURCHASE,
    searchFields: ['offer_name'],
    idSuffix: 'tracked',
  },
  {
    // Only when the row recorded when it changed; otherwise the tracked
    // event carries the current status.
    type: 'cashback_approved',
    title: 'Cashback approved',
    source: 'conversion',
    timeField: 'lifecycle_occurred_at',
    where: {
      ...PURCHASE,
      conversion_status: anomalousApprovedConversionStatusMongoMatch(),
    },
    searchFields: ['offer_name'],
    idSuffix: 'approved',
  },
  {
    // Quest prizes and admin "Create Reward" share this until #3114 gives
    // admin rewards their own record.
    type: 'reward',
    title: 'Reward',
    source: 'conversion',
    timeField: 'datetime_conversion',
    where: {
      offer_name: mongoose.trusted({ $ne: REFERRAL_BONUS_OFFER_NAME }),
      $or: [
        { offer_name: QUEST_REWARD_OFFER_NAME },
        { quest_synthetic_reward: true },
      ],
    },
    searchFields: [],
    idSuffix: 'reward',
  },
  {
    // The wallet credit is the event. Its `referralpayouts` row is the audit
    // trail of the same money, so it is not listed a second time.
    type: 'invite_reward',
    title: 'Invite reward',
    source: 'conversion',
    timeField: 'datetime_conversion',
    where: { offer_name: REFERRAL_BONUS_OFFER_NAME },
    searchFields: [],
    idSuffix: 'invite_reward',
  },
  {
    type: 'wallet_credit',
    title: 'Admin credit',
    source: 'adjustment',
    timeField: 'createdAt',
    where: { type: 'credit' },
    searchFields: ['reason'],
    idSuffix: 'credit',
  },
  {
    type: 'wallet_debit',
    title: 'Admin debit',
    source: 'adjustment',
    timeField: 'createdAt',
    where: { type: 'debit' },
    searchFields: ['reason'],
    idSuffix: 'debit',
  },
  {
    type: 'points_earned',
    title: 'Points earned',
    source: 'point',
    timeField: 'createdAt',
    where: { type: 'add' },
    searchFields: [],
    idSuffix: 'earned',
  },
  {
    type: 'points_removed',
    title: 'Points removed',
    source: 'point',
    timeField: 'createdAt',
    where: { type: 'remove' },
    searchFields: [],
    idSuffix: 'removed',
  },
  {
    type: 'invite_joined',
    title: 'Friend joined',
    source: 'friend',
    timeField: 'createdAt',
    where: {},
    searchFields: [],
    idSuffix: 'joined',
  },
];

const RELATED_TYPE: Record<Source, MemberActivityRelatedType> = {
  withdraw: 'withdraw',
  conversion: 'conversion',
  adjustment: 'wallet_adjustment',
  point: 'point',
  friend: 'user',
};

/** Explicit field lists: nothing else (bank details, keys, contact) is read. */
const WITHDRAW_FIELDS =
  'status amount_total amount_net currency createdAt updatedAt approved_at paid_at returned_at';
// 18B (#4812, R119): of a line's `partner_reversal`, only the two fields that
// say it is the nightly clawback's take-back or give-back of a referral bonus.
const ADJUSTMENT_FIELDS =
  'type amount currency reason createdAt partner_reversal.kind partner_reversal.subject';
const POINT_FIELDS = 'type point action createdAt';
const FRIEND_FIELDS = 'createdAt';
const CONVERSION_PROJECTION = {
  _id: 1,
  offer_name: 1,
  quest_synthetic_reward: 1,
  conversion_status: 1,
  currency: 1,
  payout: 1,
  payoutNew: 1,
  datetime_conversion: 1,
  lifecycle_occurred_at: 1,
  // 18B (#4812, R119): the clawback's markers on a referral bonus, read only to
  // title a paid invite reward it took back.
  referral_bonus_reversal_open_at: 1,
  referral_bonus_reversal_final_at: 1,
} as const;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

type MemberRef = { _id: Types.ObjectId };

/**
 * #3477 — one member's events, newest first, for the admin member page.
 *
 * Read-only: every event is derived from records that already exist
 * (withdrawals, conversions, wallet adjustments, points, invited friends).
 * Nothing new is stored. #4069: it also reads the member's GoGoPass billing
 * page through GoGoPassBillingMemberDataService, and #3478 the member's
 * sign-ins through MemberSignInService.
 */
@Injectable()
export class MemberActivityService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserMyCashback.name)
    private readonly userMyCashbackModel: Model<UserMyCashback>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(FeeRate.name) private readonly feeRateModel: Model<FeeRate>,
    // #4069: the member's GoGoPass billing rows, under the member read rules.
    private readonly billingData: GoGoPassBillingMemberDataService,
    // #3478: the member's sign-in log rows, under the member read rules.
    private readonly signInsData: MemberSignInService,
    // #5723 slice 2.4: the member's delivery ledger rows (Messages tab).
    private readonly messagesData: MemberMessagesService,
  ) {}

  async list(
    userId: string,
    query: MemberActivityQuery,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<MemberActivityPage> {
    const page = Math.max(1, Math.trunc(Number(query.page)) || 1);
    const limit = Math.min(
      MEMBER_ACTIVITY_MAX_LIMIT,
      Math.max(1, Math.trunc(Number(query.limit)) || DEFAULT_LIMIT),
    );
    const range = this.resolveRange(query.from, query.to);
    const member = await this.resolveMember(userId, access);
    if (!member) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }

    const wanted = new Set(
      query.type?.length ? query.type : MEMBER_ACTIVITY_TYPES,
    );
    const search = query.search?.trim() ?? '';
    const fetchCount = page * limit;
    const fee = EVENT_SPECS.some(
      (spec) => spec.source === 'conversion' && wanted.has(spec.type),
    )
      ? await this.feeRateModel.findOne().lean().exec()
      : null;

    const results = await Promise.all(
      EVENT_SPECS.filter((spec) => wanted.has(spec.type)).map(async (spec) => {
        const filter = this.buildFilter(spec, member, range, search, access);
        if (!filter) return { total: 0, events: [] as MemberActivityEvent[] };
        const [rows, total] = await Promise.all([
          this.fetchRows(spec, filter, fetchCount, fee),
          this.countRows(spec, filter),
        ]);
        return {
          total,
          events: rows.flatMap((row) => {
            const event = this.toEvent(spec, row, fee !== null);
            return event ? [event] : [];
          }),
        };
      }),
    );

    const total = results.reduce((sum, r) => sum + r.total, 0);
    const merged = results
      .flatMap((r) => r.events)
      .sort(
        (a, b) =>
          Date.parse(b.occurred_at) - Date.parse(a.occurred_at) ||
          (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
    return {
      data: merged.slice((page - 1) * limit, page * limit),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * #4069: one member's GoGoPass billing history, newest first, and their
   * trial use, for the admin member page. The same member lookup and country
   * scope as the timeline; an unlinked MyCashback id reads as no member. The
   * rows, their read rules and the page bounds are
   * GoGoPassBillingMemberDataService's.
   */
  async billing(
    userId: string,
    query: { page?: number; limit?: number },
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<GoGoPassBillingMemberPage> {
    const member = await this.resolveMember(userId, access);
    return this.billingData.pageForMember(
      member?._id ?? null,
      query.page,
      query.limit,
    );
  }

  /**
   * #3478: one member's sign-ins and registrations, newest first, for the
   * admin member page. The day checks first, then the timeline's member
   * lookup and country scope; an unlinked MyCashback id reads as no member.
   * The rows, the IP filter and the page bounds are MemberSignInService's.
   */
  async signIns(
    userId: string,
    query: AdminV2MemberSignInsQuery,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<AdminV2MemberSignInsResponse> {
    const range = this.resolveRange(query.from, query.to);
    const member = await this.resolveMember(userId, access);
    return this.signInsData.pageForMember(member?._id ?? null, {
      ...range,
      ip: query.ip,
      page: query.page,
      limit: query.limit,
    });
  }

  /**
   * #5723 slice 2.4: one member's messages (the member delivery ledger),
   * newest first, for the admin member page's Messages tab. The timeline's
   * member lookup and country scope first, so a member outside the admin's
   * markets is refused before any delivery row is read; an unlinked
   * MyCashback id reads as no member. Delivery rows carry no market of their
   * own, so this one-record check is their scope. The rows, the channel
   * filter and the page bounds are MemberMessagesService's.
   */
  async messages(
    userId: string,
    query: AdminV2MemberMessagesQuery,
    access: AdminGeoAccess,
  ): Promise<AdminV2MemberMessagesResponse> {
    const member = await this.resolveMember(userId, access);
    return this.messagesData.pageForMember(member?._id ?? null, {
      channel: query.channel,
      page: query.page,
      limit: query.limit,
    });
  }

  private resolveRange(
    from: string | undefined,
    to: string | undefined,
  ): { start?: Date; endExclusive?: Date } {
    for (const day of [from, to]) {
      if (day !== undefined && !isCalendarDay(day)) {
        throw new BadRequestException(
          'Dates must be real calendar days written YYYY-MM-DD.',
        );
      }
    }
    if (from && to && from > to) {
      throw new BadRequestException('The start date is after the end date.');
    }
    const bounds = bangkokDayRange(from ?? '1970-01-01', to ?? '9999-12-31');
    return {
      start: from ? bounds.start : undefined,
      endExclusive: to ? bounds.endExclusive : undefined,
    };
  }

  /**
   * The member lookup `listCheckWithdrawNew` uses: a user id, else a
   * MyCashback id read through its persisted link (#810). An unlinked
   * MyCashback id has no member, so its page is empty; it has no market
   * either, so a country admin is refused exactly as on list-check-admin.
   */
  private async resolveMember(
    id: string,
    access: AdminGeoAccess,
  ): Promise<MemberRef | null> {
    if (typeof id !== 'string' || !OBJECT_ID_HEX.test(id)) {
      throw new BadRequestException({ message: 'User not found' });
    }
    const objectId = new Types.ObjectId(id);
    let user = (await this.userModel
      .findById(objectId)
      .select('_id market')
      .lean()
      .exec()) as (MemberRef & { market?: unknown }) | null;

    if (!user) {
      const myCashback = await this.userMyCashbackModel
        .findById(objectId)
        .select('_id')
        .lean()
        .exec();
      if (myCashback) {
        const linkFilter = buildMyCashbackLinkOwnerFilter(myCashback._id);
        user = linkFilter
          ? ((await this.userModel
              .findOne(linkFilter)
              .select('_id market')
              .lean()
              .exec()) as (MemberRef & { market?: unknown }) | null)
          : null;
        if (!user) {
          assertInScope([], access.countrySet);
          return null;
        }
      }
    }

    if (!user) {
      // 404, not 401: the admin client treats a 401 as an expired session.
      throw new NotFoundException({ message: 'User not found' });
    }
    assertInScope(marketCodesOf(user), access.countrySet);
    return { _id: new Types.ObjectId(String(user._id)) };
  }

  /** `null` when the search cannot match this type at all. */
  private buildFilter(
    spec: EventSpec,
    member: MemberRef,
    range: { start?: Date; endExclusive?: Date },
    search: string,
    access: AdminGeoAccess,
  ): Record<string, unknown> | null {
    const clauses: Record<string, unknown>[] = [
      this.memberClause(spec, member),
    ];
    if (Object.keys(spec.where).length) clauses.push(spec.where);
    clauses.push({
      [spec.timeField]: mongoose.trusted({
        $type: 'date',
        ...(range.start ? { $gte: range.start } : {}),
        ...(range.endExclusive ? { $lt: range.endExclusive } : {}),
      }),
    });

    if (search && !spec.title.toLowerCase().includes(search.toLowerCase())) {
      const anyOf: Record<string, unknown>[] = [];
      if (OBJECT_ID_HEX.test(search)) {
        anyOf.push({ _id: new Types.ObjectId(search) });
      }
      const pattern = escapeRegexLiteral(search);
      for (const field of spec.searchFields) {
        anyOf.push({
          [field]: mongoose.trusted({ $regex: pattern, $options: 'i' }),
        });
      }
      if (!anyOf.length) return null;
      clauses.push({ $or: anyOf });
    }

    const filter: Record<string, unknown> = { $and: clauses };
    return spec.source === 'friend'
      ? mergeMarketScope(
          { ...filter, market: REFERRAL_LIST_MARKET },
          access.countrySet,
        )
      : filter;
  }

  private memberClause(
    spec: EventSpec,
    member: MemberRef,
  ): Record<string, unknown> {
    switch (spec.source) {
      case 'conversion':
        return buildUserConversionScopeFilter(member._id);
      case 'friend':
        return { referred_by: member._id.toHexString() };
      default:
        return { user_id: member._id };
    }
  }

  private async fetchRows(
    spec: EventSpec,
    filter: Record<string, unknown>,
    fetchCount: number,
    fee: { system?: number; max_cap?: number } | null,
  ): Promise<Row[]> {
    // Any event at merged rank < page*limit is within the newest page*limit
    // of its own type, so that many per type is enough to build the page.
    const sort = { [spec.timeField]: -1 as const, _id: -1 as const };
    switch (spec.source) {
      case 'conversion':
        return (await this.conversionModel
          .aggregate(this.conversionPipeline(filter, sort, fetchCount, fee))
          .exec()) as Row[];
      case 'withdraw':
        return this.findRows(
          this.withdrawModel,
          filter,
          sort,
          fetchCount,
          WITHDRAW_FIELDS,
        );
      case 'adjustment':
        return this.findRows(
          this.walletAdjustmentModel,
          filter,
          sort,
          fetchCount,
          ADJUSTMENT_FIELDS,
        );
      case 'point':
        return this.findRows(
          this.pointModel,
          filter,
          sort,
          fetchCount,
          POINT_FIELDS,
        );
      case 'friend':
        return this.findRows(
          this.userModel,
          filter,
          sort,
          fetchCount,
          FRIEND_FIELDS,
        );
    }
  }

  private async findRows(
    model: Model<any>,
    filter: Record<string, unknown>,
    sort: Record<string, -1>,
    fetchCount: number,
    fields: string,
  ): Promise<Row[]> {
    return (await model
      .find(filter)
      .select(fields)
      .sort(sort)
      .limit(fetchCount)
      .lean()
      .exec()) as Row[];
  }

  /**
   * The member's amount is `payoutNew` from the shared payout stages (#2848),
   * the number the wallet pays: after the fee and Max cap for a purchase, in
   * full for a payout. Without a FeeRate row a purchase's amount is unknown,
   * so it is `null` rather than the brand's raw payout.
   */
  private conversionPipeline(
    filter: Record<string, unknown>,
    sort: Record<string, -1>,
    fetchCount: number,
    fee: { system?: number; max_cap?: number } | null,
  ): PipelineStage[] {
    const pipeline: PipelineStage[] = [
      { $match: filter },
      { $sort: sort },
      { $limit: fetchCount },
    ];
    if (fee) {
      pipeline.push(
        {
          // Source-pinned offer join, the same as listCheckWithdrawNew.
          $lookup: {
            from: 'offers',
            let: buildConversionOfferLookupVariables(),
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                      { $eq: ['$offer_id', '$$oid'] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'offer',
          },
        },
        { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
        ...buildConversionPayoutStages({
          feeSystemPercent: Number(fee.system ?? 0),
          feeMaxCap: Number(fee.max_cap ?? 0),
          maxCapEnforceFrom: resolveMaxCapEnforceFrom(
            process.env.MAX_CAP_ENFORCE_FROM,
          ),
        }),
      );
    }
    pipeline.push({ $project: CONVERSION_PROJECTION });
    return pipeline;
  }

  private countRows(
    spec: EventSpec,
    filter: Record<string, unknown>,
  ): Promise<number> {
    const model: Model<any> = {
      conversion: this.conversionModel,
      withdraw: this.withdrawModel,
      adjustment: this.walletAdjustmentModel,
      point: this.pointModel,
      friend: this.userModel,
    }[spec.source];
    return model.countDocuments(filter).exec();
  }

  private toEvent(
    spec: EventSpec,
    row: Row,
    feeKnown: boolean,
  ): MemberActivityEvent | null {
    const time = row[spec.timeField];
    if (!(time instanceof Date) || Number.isNaN(time.getTime())) return null;
    const relatedId = String(row._id);
    const base = {
      id: `${RELATED_TYPE[spec.source]}:${relatedId}:${spec.idSuffix}`,
      type: spec.type,
      title: spec.title,
      related_type: RELATED_TYPE[spec.source],
      related_id: relatedId,
      occurred_at: time.toISOString(),
    };

    switch (spec.source) {
      case 'withdraw':
        return {
          ...base,
          // The app shows amount_net first and falls back to amount_total.
          amount:
            numberOrNull(row.amount_net) ?? numberOrNull(row.amount_total),
          currency: stringOrNull(row.currency) ?? 'THB',
          status: stringOrNull(row.status),
          detail: null,
        };
      case 'conversion': {
        const payout = isSyntheticPayoutConversion({
          offer_name: row.offer_name,
          quest_synthetic_reward: row.quest_synthetic_reward,
        });
        return {
          ...base,
          ...(spec.type === 'invite_reward'
            ? { title: inviteRewardTitleOf(spec.title, row) }
            : {}),
          amount: payout
            ? numberOrNull(row.payout)
            : feeKnown
              ? numberOrNull(row.payoutNew)
              : null,
          currency: stringOrNull(row.currency) ?? 'THB',
          status: canonicalConversionStatus(row.conversion_status) || null,
          // A payout's offer_name is an internal marker, not a shop.
          detail: payout ? null : stringOrNull(row.offer_name),
        };
      }
      case 'adjustment':
        return {
          ...base,
          title: referralBonusLineTitleOf(row) ?? spec.title,
          amount: numberOrNull(row.amount),
          currency: stringOrNull(row.currency),
          status: null,
          detail: stringOrNull(row.reason),
        };
      case 'point':
        return {
          ...base,
          amount: numberOrNull(row.point),
          currency: 'POINTS',
          status: null,
          detail: stringOrNull(row.action),
        };
      case 'friend':
        return {
          ...base,
          amount: null,
          currency: null,
          status: null,
          detail: null,
        };
    }
  }
}

/** 18B (#4812, R119): the titles of the nightly clawback's two lines. */
const REFERRAL_BONUS_TAKEN_BACK = 'Referral bonus taken back';
const REFERRAL_BONUS_GIVEN_BACK = 'Referral bonus given back';

/**
 * 18B (#4812, R119): a wallet line the nightly clawback wrote to take back or
 * give back an inviter's referral bonus is titled for what it is, from its
 * stored `partner_reversal` (`subject: 'referral_bonus'`), so an admin never
 * reads it as a colleague's manual debit or credit. null for every other line:
 * an admin's own debit or credit, and a partner's take-back or restore.
 */
function referralBonusLineTitleOf(row: Row): string | null {
  const line = row.partner_reversal as
    { kind?: unknown; subject?: unknown } | null | undefined;
  if (line?.subject !== 'referral_bonus') return null;
  if (line.kind === 'take_back') return REFERRAL_BONUS_TAKEN_BACK;
  if (line.kind === 'restore') return REFERRAL_BONUS_GIVEN_BACK;
  return null;
}

/**
 * 18B (#4812, R119): a paid invite reward the clawback took back says so, open
 * or final, from the bonus's own markers. It stays paid and its amount stays
 * whole (founder, R119); the take-back is its own line.
 */
function inviteRewardTitleOf(title: string, row: Row): string {
  const takenBack = referralBonusTakenBackOf({
    bonus: {
      conversion_status: row.conversion_status,
      referral_bonus_reversal_open_at: row.referral_bonus_reversal_open_at,
      referral_bonus_reversal_final_at: row.referral_bonus_reversal_final_at,
    },
    payout: {},
  });
  if (takenBack === 'final') return `${title}, taken back (final)`;
  if (takenBack === 'open') return `${title}, taken back`;
  return title;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}
