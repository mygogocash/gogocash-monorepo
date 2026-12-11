import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import type {
  AdminV2MemberMessagesQuery,
  AdminV2MemberMessagesResponse,
  AdminV2MemberSignInsQuery,
  AdminV2MemberSignInsResponse,
} from '@gogocash/contracts';

import { bangkokDayRange, isCalendarDay } from 'src/common/bangkok-calendar';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import {
  GOGOPASS_BILLING_MONEY_EVENT_TYPES,
  type GoGoPassBillingEventType,
  type GoGoPassBillingPeriodType,
} from 'src/customer-billing/gogopass-billing-ledger.contract';
import { minorToMajorCut2 } from 'src/customer-billing/gogopass-billing-ledger.money';
import {
  GoGoPassBillingMemberDataService,
  type GoGoPassBillingMemberPage,
  type GoGoPassBillingMemberRow,
} from 'src/customer-billing/gogopass-billing-member-data.service';
import { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';
import { referralBonusTakenBackOf } from 'src/point/referral-bonus-state';
import { buildMyCashbackLinkOwnerFilter } from 'src/user/mycashback-link';
import { UserReadPort } from 'src/user/user-read.port';
import { isSyntheticPayoutConversion } from 'src/withdraw/synthetic-payout-conversion';
import {
  HQ_ACCESS,
  assertInScope,
  marketCodesOf,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { MemberMessagesService } from './member-messages.service';
import {
  MEMBER_ACTIVITY_EVENT_READS,
  MemberActivityPort,
  type MemberActivityEventQuery,
  type MemberActivitySource,
} from './member-activity.port';
import {
  MEMBER_ACTIVITY_TYPES,
  type MemberActivityBillingType,
  type MemberActivityCoreType,
  type MemberActivityEvent,
  type MemberActivityPage,
  type MemberActivityRelatedType,
} from './member-activity.types';

export const MEMBER_ACTIVITY_MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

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

/**
 * One event type = one query (#6402 Part 7: the port's `eventRows` and
 * `countEvents`). A withdrawal makes up to four events, each with its own
 * timestamp field (`MEMBER_ACTIVITY_EVENT_READS`), so each type is fetched
 * sorted by ITS time. That is what keeps the bounded merge below correct.
 */
type EventSpec = {
  type: MemberActivityCoreType;
  title: string;
  source: MemberActivitySource;
  timeField: string;
  idSuffix: string;
};

const eventSpec = (
  type: MemberActivityCoreType,
  title: string,
  idSuffix: string,
): EventSpec => ({
  type,
  title,
  ...MEMBER_ACTIVITY_EVENT_READS[type],
  idSuffix,
});

const EVENT_SPECS: readonly EventSpec[] = [
  eventSpec('withdrawal_requested', 'Withdrawal requested', 'requested'),
  eventSpec('withdrawal_approved', 'Withdrawal approved', 'approved'),
  eventSpec('withdrawal_paid', 'Withdrawal paid', 'paid'),
  // No `rejected_at` exists on a withdrawal; `updatedAt` is the closest
  // record of when it was rejected.
  eventSpec('withdrawal_rejected', 'Withdrawal rejected', 'rejected'),
  eventSpec('withdrawal_returned', 'Withdrawal returned', 'returned'),
  eventSpec('cashback_tracked', 'Cashback tracked', 'tracked'),
  // Only when the row recorded when it changed; otherwise the tracked event
  // carries the current status.
  eventSpec('cashback_approved', 'Cashback approved', 'approved'),
  // Quest prizes and admin "Create Reward" share this until #3114 gives admin
  // rewards their own record.
  eventSpec('reward', 'Reward', 'reward'),
  // The wallet credit is the event. Its `referralpayouts` row is the audit
  // trail of the same money, so it is not listed a second time.
  eventSpec('invite_reward', 'Invite reward', 'invite_reward'),
  eventSpec('wallet_credit', 'Admin credit', 'credit'),
  eventSpec('wallet_debit', 'Admin debit', 'debit'),
  eventSpec('points_earned', 'Points earned', 'earned'),
  eventSpec('points_removed', 'Points removed', 'removed'),
  eventSpec('invite_joined', 'Friend joined', 'joined'),
];

type BillingEventSpec = {
  type: MemberActivityBillingType;
  ledgerType: GoGoPassBillingEventType;
  title: string;
};

/**
 * #4069 S1d: maps the ten GoGoPass billing ledger event types onto the admin
 * Activity timeline. Money events (`GOGOPASS_BILLING_MONEY_EVENT_TYPES`) show
 * major units cut (never rounded) to 2 decimals with their ISO currency code;
 * non-money events always carry `amount: null, currency: null`.
 */
const BILLING_EVENT_SPECS: readonly BillingEventSpec[] = [
  {
    type: 'gogopass_initial',
    ledgerType: 'initial',
    title: 'GoGoPass started',
  },
  {
    type: 'gogopass_renewal',
    ledgerType: 'renewal',
    title: 'GoGoPass renewed',
  },
  {
    type: 'gogopass_product_change',
    ledgerType: 'product_change',
    title: 'GoGoPass plan changed',
  },
  {
    type: 'gogopass_cancel',
    ledgerType: 'cancel',
    title: 'GoGoPass cancelled',
  },
  {
    type: 'gogopass_uncancel',
    ledgerType: 'uncancel',
    title: 'GoGoPass reactivated',
  },
  {
    type: 'gogopass_billing_issue',
    ledgerType: 'billing_issue',
    title: 'GoGoPass billing issue',
  },
  {
    type: 'gogopass_expiration',
    ledgerType: 'expiration',
    title: 'GoGoPass expired',
  },
  { type: 'gogopass_refund', ledgerType: 'refund', title: 'GoGoPass refunded' },
  {
    type: 'gogopass_refund_reversed',
    ledgerType: 'refund_reversed',
    title: 'GoGoPass refund reversed',
  },
  {
    type: 'gogopass_transfer',
    ledgerType: 'transfer',
    title: 'GoGoPass transferred',
  },
];

const BILLING_SPEC_BY_LEDGER_TYPE: Readonly<
  Record<GoGoPassBillingEventType, BillingEventSpec>
> = Object.fromEntries(
  BILLING_EVENT_SPECS.map((spec) => [spec.ledgerType, spec]),
) as Record<GoGoPassBillingEventType, BillingEventSpec>;

const BILLING_MONEY_TYPES: ReadonlySet<GoGoPassBillingEventType> = new Set(
  GOGOPASS_BILLING_MONEY_EVENT_TYPES,
);

const BILLING_STORE_LABELS: Readonly<Record<string, string>> = {
  app_store: 'App Store',
  mac_app_store: 'Mac App Store',
  play_store: 'Play Store',
  stripe: 'Stripe',
  promotional: 'Promotional',
  amazon: 'Amazon',
  rc_billing: 'Web',
};

const BILLING_MAPPED_STORE_TOKENS: readonly string[] =
  Object.keys(BILLING_STORE_LABELS);

const BILLING_PERIOD_LABELS: Readonly<
  Partial<Record<GoGoPassBillingPeriodType, string>>
> = {
  trial: 'Trial',
  intro: 'Intro',
  promotional: 'Promotional',
  prepaid: 'Prepaid',
};

const BILLING_TRIAL_START_TITLE = 'GoGoPass trial started';

const RELATED_TYPE: Record<MemberActivitySource, MemberActivityRelatedType> = {
  withdraw: 'withdraw',
  conversion: 'conversion',
  adjustment: 'wallet_adjustment',
  point: 'point',
  friend: 'user',
};

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

type MemberRef = { _id: Types.ObjectId };

/**
 * #3477 — one member's events, newest first, for the admin member page.
 *
 * Read-only: every event is derived from records that already exist
 * (withdrawals, conversions, wallet adjustments, points, invited friends).
 * Nothing new is stored. #4069: it also reads the member's GoGoPass billing
 * page through GoGoPassBillingMemberDataService, and #3478 the member's
 * sign-ins through MemberSignInService. #6402 Part 7: the timeline's own
 * reads are MemberActivityPort's.
 */
@Injectable()
export class MemberActivityService {
  constructor(
    private readonly store: MemberActivityPort,
    // #4069: the member's GoGoPass billing rows, under the member read rules.
    private readonly billingData: GoGoPassBillingMemberDataService,
    // #3478: the member's sign-in log rows, under the member read rules.
    private readonly signInsData: MemberSignInService,
    // #5723 slice 2.4: the member's delivery ledger rows (Messages tab).
    private readonly messagesData: MemberMessagesService,
    private readonly users: UserReadPort,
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
    const wantedBillingSpecs = BILLING_EVENT_SPECS.filter((spec) =>
      wanted.has(spec.type),
    );
    const fee = EVENT_SPECS.some(
      (spec) => spec.source === 'conversion' && wanted.has(spec.type),
    )
      ? await this.store.firstFeeRate()
      : null;

    const coreReads = EVENT_SPECS.filter((spec) => wanted.has(spec.type)).map(
      async (spec) => {
        const ask = this.eventQuery(spec, member, range, search, access);
        const [rows, total] = await Promise.all([
          this.store.eventRows(ask, fetchCount, fee),
          this.store.countEvents(ask),
        ]);
        return {
          total,
          events: rows.flatMap((row) => {
            const event = this.toEvent(spec, row, fee !== null);
            return event ? [event] : [];
          }),
        };
      },
    );

    const billingReads = wantedBillingSpecs.length
      ? [
          this.billingActivitySlice(
            member,
            wantedBillingSpecs,
            range,
            search,
            fetchCount,
          ),
        ]
      : [];

    const results = await Promise.all([...coreReads, ...billingReads]);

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
    let user = await this.users.findActivityMemberById(objectId.toHexString());

    if (!user) {
      const myCashback = await this.store.findMyCashbackAccount(
        objectId.toHexString(),
      );
      if (myCashback) {
        const linkFilter = buildMyCashbackLinkOwnerFilter(myCashback._id);
        user = linkFilter
          ? await this.users.findActivityMemberByMyCashbackId(
              String(myCashback._id),
            )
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

  /**
   * One type's read. The search applies only when the type's title does not
   * already hold it (a search for a title keeps every event of that title),
   * and the title is the fixed one, never the one a row is shown with.
   */
  private eventQuery(
    spec: EventSpec,
    member: MemberRef,
    range: { start?: Date; endExclusive?: Date },
    search: string,
    access: AdminGeoAccess,
  ): MemberActivityEventQuery {
    return {
      type: spec.type,
      memberId: member._id.toHexString(),
      start: range.start,
      endExclusive: range.endExclusive,
      search:
        search && !spec.title.toLowerCase().includes(search.toLowerCase())
          ? search
          : '',
      countrySet: access.countrySet,
    };
  }

  private async billingActivitySlice(
    member: MemberRef,
    wantedSpecs: readonly BillingEventSpec[],
    range: { start?: Date; endExclusive?: Date },
    search: string,
    fetchCount: number,
  ): Promise<{ total: number; events: MemberActivityEvent[] }> {
    const needle = search.toLowerCase();
    const titleMatchedEventTypes = needle
      ? wantedSpecs
          .filter((spec) => spec.title.toLowerCase().includes(needle))
          .map((spec) => spec.ledgerType)
      : undefined;
    const matchTrialStart =
      Boolean(needle) &&
      wantedSpecs.some((spec) => spec.ledgerType === 'initial') &&
      BILLING_TRIAL_START_TITLE.toLowerCase().includes(needle);
    const storeTokensMatchingSearch = needle
      ? Object.entries(BILLING_STORE_LABELS)
          .filter(([, label]) => label.toLowerCase().includes(needle))
          .map(([token]) => token)
      : undefined;
    const periodTokensMatchingSearch = needle
      ? (
          Object.entries(BILLING_PERIOD_LABELS) as Array<
            [GoGoPassBillingPeriodType, string]
          >
        )
          .filter(([, label]) => label.toLowerCase().includes(needle))
          .map(([token]) => token)
      : undefined;
    const { rows, total } = await this.billingData.activityEventsForMember(
      member._id,
      {
        eventTypes: wantedSpecs.map((spec) => spec.ledgerType),
        start: range.start,
        endExclusive: range.endExclusive,
        ...(search
          ? { search, mappedStoreTokens: BILLING_MAPPED_STORE_TOKENS }
          : {}),
        ...(titleMatchedEventTypes?.length ? { titleMatchedEventTypes } : {}),
        ...(matchTrialStart ? { matchTrialStart: true } : {}),
        ...(storeTokensMatchingSearch?.length
          ? { storeTokensMatchingSearch }
          : {}),
        ...(periodTokensMatchingSearch?.length
          ? { periodTokensMatchingSearch }
          : {}),
        limit: fetchCount,
      },
    );
    return {
      total,
      events: rows.flatMap((row) => {
        const event = this.toBillingEvent(row);
        return event ? [event] : [];
      }),
    };
  }

  private toBillingEvent(
    row: GoGoPassBillingMemberRow,
  ): MemberActivityEvent | null {
    const spec = BILLING_SPEC_BY_LEDGER_TYPE[row.event_type];
    if (!spec) return null;
    const isTrialStart =
      row.event_type === 'initial' && row.period_type === 'trial';
    const money = BILLING_MONEY_TYPES.has(row.event_type)
      ? minorToMajorCut2(row.price_minor, row.currency)
      : null;
    return {
      id: `gogopass_billing:${row.id}:${row.event_type}`,
      type: spec.type,
      title: isTrialStart ? BILLING_TRIAL_START_TITLE : spec.title,
      amount: money?.amount ?? null,
      currency: money?.currency ?? null,
      status: null,
      related_type: 'gogopass_billing',
      related_id: row.id,
      detail: billingDetailOf(row, isTrialStart),
      occurred_at: row.occurred_at,
    };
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

function billingDetailOf(
  row: GoGoPassBillingMemberRow,
  isTrialStart: boolean,
): string | null {
  const parts: string[] = [];
  const store = billingStoreLabel(row.store);
  if (store) parts.push(store);
  if (
    row.event_type === 'product_change' &&
    row.product_id &&
    row.new_product_id
  ) {
    parts.push(`${row.product_id} → ${row.new_product_id}`);
  } else if (row.product_id) {
    parts.push(row.product_id);
  } else if (row.event_type === 'product_change' && row.new_product_id) {
    parts.push(row.new_product_id);
  }
  if (
    row.period_type &&
    row.period_type !== 'normal' &&
    !(isTrialStart && row.period_type === 'trial')
  ) {
    parts.push(BILLING_PERIOD_LABELS[row.period_type] ?? row.period_type);
  }
  if (row.reason) {
    parts.push(row.reason.replace(/_/g, ' '));
  }
  if (row.environment === 'sandbox') {
    parts.push('Sandbox');
  }
  return parts.length ? parts.join(' · ') : null;
}

function billingStoreLabel(store: string | null | undefined): string | null {
  const raw = typeof store === 'string' ? store.trim() : '';
  if (!raw || raw === 'unknown') return null;
  return BILLING_STORE_LABELS[raw] ?? raw.replace(/_/g, ' ');
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}
