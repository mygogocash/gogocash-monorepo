import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  DAILY_CHECKIN_BOOST_PLACEMENT_ID,
  DAILY_CHECKIN_CYCLE_LENGTH,
  DAILY_CHECKIN_DAILY_POINT_CAP,
  DAILY_CHECKIN_TIMEZONE,
  boostPointsFor,
  isDailyCheckinDayKey,
  nextCheckinState,
  type DailyCheckinBoost,
  type DailyCheckinClaimReason,
  type DailyCheckinClaimResponse,
  type DailyCheckinCoupon,
  type DailyCheckinCouponIneligibleReason,
  type DailyCheckinCycle,
  type DailyCheckinDay,
  type DailyCheckinErrorCode,
  type DailyCheckinGrant,
  type DailyCheckinNextState,
  type DailyCheckinPointAction,
  type DailyCheckinReward,
  type DailyCheckinScheduleResponse,
  type DailyCheckinStatusResponse,
} from '@gogocash/contracts';
import { Model, Types, type ClientSession } from 'mongoose';

import { isRewardedAdsEnabled } from 'src/ads/rewarded-ads-enabled';
import {
  RewardedAdPermit,
  type RewardedAdPermitDocument,
} from 'src/ads/schemas/rewarded-ad-permit.schema';
import type { AnalyticsContext } from 'src/analytics/analytics-context';
import { AnalyticsService } from 'src/analytics/analytics.service';
import {
  assertSamePointLedgerEffect,
  pointLedgerKeyFilter,
} from 'src/point/point-ledger-idempotency';
import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { bangkokDayKey, nextBangkokDayStart } from 'src/utils/bangkok-day';
import { DEFAULT_MARKET, toMarket } from 'src/utils/market';
import {
  DailyCheckinCouponConflictError,
  DailyCheckinCouponIssuer,
  type DailyCheckinCouponIssueResult,
  type DailyCheckinMemberCoupon,
} from 'src/withdraw/daily-checkin-coupon-issuer';

import { DailyCheckinCouponBudgetAlert } from './daily-checkin-coupon-budget-alert';
import {
  assertDailyCheckinEnabled,
  resolveDailyCheckinConfig,
  type DailyCheckinConfig,
} from './daily-checkin-enabled';
import {
  DailyCheckin,
  type DailyCheckinDocument,
} from './schemas/daily-checkin.schema';

/**
 * Daily Rewards: a 7-day check-in track paying GoGoQuest Points, with a
 * free-withdrawal coupon on Day 7 (plan 2026-09-27-v2-engagement, D1–D8).
 *
 * ## Authority
 *
 * The server decides everything a claim is worth: the member from the session,
 * the day from `bangkokDayKey(now)` (Asia/Bangkok, UTC+7, no DST), the cycle
 * day from the D2 state machine in `@gogocash/contracts`, and the points from
 * `DAILY_CHECKIN_SCHEDULE`. The request body is always `{}`.
 *
 * ## One grant per member per Bangkok day
 *
 * A claim is one Mongo transaction writing the `daily_checkins` row (unique
 * `user_id + day_key`), a Point row keyed `daily_checkin:{userId}:{dayKey}`
 * (checked with `assertSamePointLedgerEffect`), and on Day 7 the coupon
 * through the S10 issuer (unique `source_key`). Double taps, retries and
 * concurrent claims therefore produce exactly one grant and at most one
 * coupon; every loser is answered as a replay of the winner, `200` with
 * `replayed: true`, never a second credit.
 *
 * The Point row is written here in the claim's session, modelled on
 * `PointService.adminCreatePoint`, not through `addPointsToUser`: that writer
 * is not session-aware, so the credit could not be atomic with the check-in.
 *
 * ## Prize rank (D5)
 *
 * Rows use action `daily_checkin`, `conversion_id: 0` and a non-quest key, so
 * no GoGoQuest leaderboard path counts them.
 */

const LEDGER_ACTION: DailyCheckinPointAction = 'daily_checkin';
const LEDGER_CONVERSION_ID = 0;
/** D6: THB bank transfer only in v1. */
const COUPON_LANE_CURRENCY = 'THB';
const WAIVER_REWARD: DailyCheckinReward = 'points_and_withdraw_fee_waiver';
const MISCONFIGURED_CODE: DailyCheckinErrorCode = 'DAILY_CHECKIN_MISCONFIGURED';
const SUPERSEDED_CODE: DailyCheckinErrorCode = 'DAILY_CHECKIN_SUPERSEDED';
const UNAVAILABLE_MESSAGE = 'Daily Rewards is temporarily unavailable.';
const MEMBER_ID_PATTERN = /^[0-9a-f]{24}$/i;

/** A `daily_checkins` row as read back (lean) or as just written. */
type CheckinRow = {
  _id?: unknown;
  user_id: unknown;
  day_key: string;
  cycle_id: string;
  cycle_day: number;
  streak_length: number;
  points: number;
  schedule_version: string;
  point_idempotency_key: string;
  coupon_id?: unknown;
};

type MemberState = {
  /** Newest first; at most one cycle's worth of rows. */
  recent: CheckinRow[];
  last: CheckinRow | null;
  next: DailyCheckinNextState;
};

type MemberProfile = {
  laneCurrency: string;
  phoneVerified: boolean;
  deletionScheduled: boolean;
};

type ClaimPlan = {
  cycleDay: number;
  cycleId: string;
  points: number;
  streakLength: number;
  reason: DailyCheckinClaimReason;
  /** The streak standing before this claim (what a gap loses). */
  previousStreak: number;
  pointKey: string;
};

type ClaimOutcome = {
  plan: ClaimPlan;
  pointInserted: boolean;
  coupon: DailyCheckinCouponIssueResult | null;
};

/** Ledger state the D2 machine cannot interpret; fail the request, never grant. */
class CorruptCheckinStateError extends Error {
  constructor() {
    super('daily_checkins state is not interpretable');
    this.name = 'CorruptCheckinStateError';
  }
}

/**
 * The member's newest row is for the Bangkok day AFTER this request's day:
 * a claim or read for day D that lost midnight to a day-D+1 claim (a double
 * tap straddling midnight, or replicas a few ms apart). That is an ordering
 * the request lost, not corrupted state: refuse it, write nothing, and let the
 * client re-read. A row two or more days ahead is still corruption.
 */
class SupersededClaimError extends Error {
  constructor() {
    super('a later Bangkok day is already recorded');
    this.name = 'SupersededClaimError';
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

function isIntegerIn(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

function assertRow(row: CheckinRow): void {
  if (
    !isDailyCheckinDayKey(row.day_key) ||
    !isDailyCheckinDayKey(row.cycle_id) ||
    !isIntegerIn(row.cycle_day, 1, DAILY_CHECKIN_CYCLE_LENGTH) ||
    !isIntegerIn(row.streak_length, 1, Number.MAX_SAFE_INTEGER) ||
    !isIntegerIn(row.points, 1, DAILY_CHECKIN_DAILY_POINT_CAP)
  ) {
    throw new CorruptCheckinStateError();
  }
}

function continuesStreak(reason: DailyCheckinClaimReason): boolean {
  return reason === 'consecutive' || reason === 'cycle_complete';
}

function grantOf(row: CheckinRow): DailyCheckinGrant {
  return {
    points: row.points,
    cycle_day: row.cycle_day,
    streak_length: row.streak_length,
    coupon_issued: row.coupon_id != null,
  };
}

function ledgerKey(userHex: string, dayKey: string): string {
  return `${LEDGER_ACTION}:${userHex}:${dayKey}`;
}

/** The Bangkok day after `dayKey` (a validated `YYYY-MM-DD`). */
function followingDayKey(dayKey: string): string {
  return bangkokDayKey(
    nextBangkokDayStart(new Date(`${dayKey}T12:00:00.000+07:00`)),
  );
}

@Injectable()
export class DailyCheckinService implements OnModuleInit {
  private readonly logger = new Logger(DailyCheckinService.name);
  private storageReady: Promise<void> | null = null;

  constructor(
    @InjectModel(DailyCheckin.name)
    private readonly checkinModel: Model<DailyCheckinDocument>,
    @InjectModel(Point.name)
    private readonly pointModel: Model<Point>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(RewardedAdPermit.name)
    private readonly permitModel: Model<RewardedAdPermitDocument>,
    private readonly couponIssuer: DailyCheckinCouponIssuer,
    private readonly analytics: AnalyticsService,
    private readonly couponBudget: DailyCheckinCouponBudgetAlert,
  ) {}

  /**
   * Best effort at boot: a Mongo that is not reachable yet must not fail the
   * API's startup while the feature is dark. The first claim awaits the same
   * step and refuses to write until it has succeeded.
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.ensureStorageReady();
    } catch (error) {
      this.logger.warn(
        `daily_checkins storage not ready at boot; the first claim retries (${
          error instanceof Error ? error.name : 'unknown'
        })`,
      );
    }
  }

  /** `GET /rewards/daily-checkin/schedule`: the guest preview. */
  getSchedule(): DailyCheckinScheduleResponse {
    const config = this.requireConfig();
    return {
      days: config.schedule.map((points, index) => ({
        day: index + 1,
        points,
        reward: this.upcomingReward(config, index + 1),
      })),
      daily_point_cap: DAILY_CHECKIN_DAILY_POINT_CAP,
    };
  }

  /** `GET /rewards/daily-checkin`: the member's card. */
  async getStatus(
    userId: string,
    now: Date = new Date(),
  ): Promise<DailyCheckinStatusResponse> {
    const config = this.requireConfig();
    const userOid = this.requireMember(userId);
    const dayKey = bangkokDayKey(now);
    const state = await this.loadState(userOid, dayKey);
    return this.buildStatus(config, userOid, now, dayKey, state);
  }

  /**
   * `POST /rewards/daily-checkin/claim`. Idempotent per member per Bangkok
   * day: a repeat, a retry or a concurrent loser returns the original grant
   * with `replayed: true`.
   */
  async claim(
    userId: string,
    now: Date = new Date(),
  ): Promise<DailyCheckinClaimResponse> {
    const config = this.requireConfig();
    const userOid = this.requireMember(userId);
    const dayKey = bangkokDayKey(now);

    const before = await this.loadState(userOid, dayKey);
    if (before.next.status === 'claimed') {
      return this.replay(config, userOid, now, dayKey, before);
    }

    await this.ensureStorageReady();
    const profile = await this.loadProfile(userOid);

    // A holder, not a `let`: the transaction body may run more than once
    // (the driver retries transient errors) and TypeScript cannot see
    // assignments made inside the callback.
    const result: { outcome: ClaimOutcome | null } = { outcome: null };
    const session = await this.checkinModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        result.outcome = null;
        result.outcome = await this.claimInSession(
          config,
          userOid,
          now,
          dayKey,
          profile,
          session,
        );
      });
    } catch (error) {
      // A concurrent claim for the same day (or cycle) committed first and
      // won a unique index. Its grant is the answer; read it back below.
      if (
        !isDuplicateKeyError(error) &&
        !(error instanceof DailyCheckinCouponConflictError)
      ) {
        throw this.translate(error);
      }
      result.outcome = null;
    } finally {
      await session.endSession();
    }

    // Read back through this request's day only: a day-D+1 claim may have
    // committed since, and the answer to a day-D claim is day D's state.
    const after = await this.loadState(userOid, dayKey, undefined, {
      throughDay: true,
    });
    if (after.next.status !== 'claimed' || !after.last) {
      throw new ConflictException(
        'Your claim is still being processed. Please try again.',
      );
    }
    const outcome = result.outcome;
    if (!outcome) {
      return this.replay(config, userOid, now, dayKey, after, profile);
    }

    this.watchCouponBudget(outcome, now);
    await this.emitClaimAnalytics(userOid.toHexString(), outcome);
    const status = await this.buildStatus(
      config,
      userOid,
      now,
      dayKey,
      after,
      profile,
    );
    return { ...status, granted: grantOf(after.last), replayed: false };
  }

  /**
   * For the ad boost (S12): today's base points and the boost it may mint,
   * `min(base, 50 − base)`. `null` unless rewarded ads are on, today is
   * claimed and the boost is worth something. Whether the boost was already
   * consumed is the permit store's question, not this one.
   */
  async todayBoostQuote(
    userId: string,
    now: Date = new Date(),
  ): Promise<{
    day_key: string;
    base_points: number;
    boost_points: number;
  } | null> {
    this.requireConfig();
    const userOid = this.requireMember(userId);
    if (!isRewardedAdsEnabled()) return null;
    const dayKey = bangkokDayKey(now);
    const state = await this.loadState(userOid, dayKey);
    if (state.next.status !== 'claimed' || !state.last) return null;
    const boost = boostPointsFor(state.last.points);
    return boost > 0
      ? { day_key: dayKey, base_points: state.last.points, boost_points: boost }
      : null;
  }

  private async claimInSession(
    config: DailyCheckinConfig,
    userOid: Types.ObjectId,
    now: Date,
    dayKey: string,
    profile: MemberProfile,
    session: ClientSession,
  ): Promise<ClaimOutcome | null> {
    const state = await this.loadState(userOid, dayKey, session);
    if (state.next.status === 'claimed') return null;

    const userHex = userOid.toHexString();
    const plan = this.planClaim(config, userHex, dayKey, state);
    await this.fenceOnLastClaim(state.last, dayKey, session);
    const pointInserted = await this.writeLedger(userOid, plan, session);

    const coupon =
      plan.cycleDay === DAILY_CHECKIN_CYCLE_LENGTH &&
      config.couponEnabled &&
      this.profileIneligibility(profile) === null
        ? await this.couponIssuer.issue({
            userId: userHex,
            cycleId: plan.cycleId,
            currency: profile.laneCurrency,
            ttlDays: config.couponTtlDays,
            now,
            session,
          })
        : null;
    const couponId =
      coupon?.status === 'issued'
        ? new Types.ObjectId(coupon.coupon.id)
        : undefined;

    await this.checkinModel.create(
      [
        {
          user_id: userOid,
          day_key: dayKey,
          cycle_id: plan.cycleId,
          cycle_day: plan.cycleDay,
          streak_length: plan.streakLength,
          points: plan.points,
          schedule_version: config.scheduleVersion,
          point_idempotency_key: plan.pointKey,
          ...(couponId ? { coupon_id: couponId } : {}),
        },
      ],
      { session },
    );

    return { plan, pointInserted, coupon };
  }

  private planClaim(
    config: DailyCheckinConfig,
    userHex: string,
    dayKey: string,
    state: MemberState,
  ): ClaimPlan {
    const next = state.next;
    if (next.status !== 'claimable') throw new CorruptCheckinStateError();
    const previousStreak = state.last?.streak_length ?? 0;
    const cycleId =
      next.reason === 'consecutive' && state.last
        ? state.last.cycle_id
        : dayKey;
    return {
      cycleDay: next.cycleDay,
      cycleId,
      points: config.schedule[next.cycleDay - 1],
      streakLength: continuesStreak(next.reason) ? previousStreak + 1 : 1,
      reason: next.reason,
      previousStreak,
      pointKey: ledgerKey(userHex, dayKey),
    };
  }

  /**
   * Serialises claims that plan from the same last row. The unique
   * `(user_id, day_key)` index only fences claims for the SAME day; two claims
   * for adjacent days (a double tap straddling Bangkok midnight) insert
   * different keys and, under snapshot isolation, the later-day one can plan
   * from a snapshot missing the earlier-day row and record a streak reset
   * (write skew). Writing the shared last row makes them conflict: the loser's
   * WriteConflict is a TransientTransactionError, `withTransaction` retries it,
   * and the retry plans from the winner's committed row. A member's first
   * claim has no row to write and is not fenced this way; the worst case there
   * is a Day 1 recorded twice, never a second grant for one day.
   */
  private async fenceOnLastClaim(
    last: CheckinRow | null,
    dayKey: string,
    session: ClientSession,
  ): Promise<void> {
    if (!last?._id) return;
    await this.checkinModel
      .updateOne({ _id: last._id }, { $set: { next_day_key: dayKey } })
      .session(session)
      .exec();
  }

  /**
   * The Point row, in the claim's session. Returns whether this claim wrote
   * it. A row already holding the key must be the same effect, or the claim
   * fails closed with `POINT_IDEMPOTENCY_KEY_CONFLICT`.
   */
  private async writeLedger(
    userOid: Types.ObjectId,
    plan: ClaimPlan,
    session: ClientSession,
  ): Promise<boolean> {
    const effect = {
      user_id: userOid,
      conversion_id: LEDGER_CONVERSION_ID,
      point: plan.points,
      type: 'add',
      action: LEDGER_ACTION,
      idempotency_key: plan.pointKey,
    };
    const existing = await this.pointModel
      .findOne(pointLedgerKeyFilter(plan.pointKey))
      .session(session)
      .lean()
      .exec();
    if (existing) {
      assertSamePointLedgerEffect(existing, effect);
      return false;
    }
    await this.pointModel.create([effect], { session });
    return true;
  }

  private async replay(
    config: DailyCheckinConfig,
    userOid: Types.ObjectId,
    now: Date,
    dayKey: string,
    state: MemberState,
    profile?: MemberProfile,
  ): Promise<DailyCheckinClaimResponse> {
    if (!state.last) throw this.translate(new CorruptCheckinStateError());
    const status = await this.buildStatus(
      config,
      userOid,
      now,
      dayKey,
      state,
      profile,
    );
    return { ...status, granted: grantOf(state.last), replayed: true };
  }

  /**
   * The member's latest rows and the D2 verdict for `dayKey`. A newer row
   * dated the next Bangkok day means this request lost midnight
   * (`SupersededClaimError`); `throughDay` instead reads only rows up to
   * `dayKey`, for answering a day-D claim that has already committed.
   */
  private async loadState(
    userOid: Types.ObjectId,
    dayKey: string,
    session?: ClientSession,
    options: { throughDay?: boolean } = {},
  ): Promise<MemberState> {
    const recent = (await this.checkinModel
      .find(
        options.throughDay
          ? { user_id: userOid, day_key: { $lte: dayKey } }
          : { user_id: userOid },
      )
      .sort({ day_key: -1 })
      .limit(DAILY_CHECKIN_CYCLE_LENGTH)
      .session(session ?? null)
      .lean()
      .exec()) as unknown as CheckinRow[];
    try {
      recent.forEach(assertRow);
      const last = recent[0] ?? null;
      if (
        last &&
        isDailyCheckinDayKey(dayKey) &&
        last.day_key === followingDayKey(dayKey)
      ) {
        throw new SupersededClaimError();
      }
      const next = nextCheckinState(
        {
          lastDayKey: last?.day_key ?? null,
          lastCycleDay: last?.cycle_day ?? null,
        },
        dayKey,
      );
      return { recent, last, next };
    } catch (error) {
      throw this.translate(error);
    }
  }

  private async loadProfile(userOid: Types.ObjectId): Promise<MemberProfile> {
    const user = (await this.userModel
      .findById(userOid, {
        market: 1,
        verified_phone_e164: 1,
        deletion_requested_at: 1,
        deletion_scheduled_for: 1,
      })
      .lean()
      .exec()) as {
      market?: unknown;
      verified_phone_e164?: unknown;
      deletion_requested_at?: unknown;
      deletion_scheduled_for?: unknown;
    } | null;
    if (!user) {
      throw new UnauthorizedException(
        'Your session has expired. Please sign in again.',
      );
    }
    return {
      // TH settles in THB; every other market is the USD lane
      // (user.schema.ts `market`). Absent means TH, as at registration.
      laneCurrency: toMarket(user.market) === DEFAULT_MARKET ? 'THB' : 'USD',
      phoneVerified:
        typeof user.verified_phone_e164 === 'string' &&
        user.verified_phone_e164.trim() !== '',
      deletionScheduled:
        user.deletion_scheduled_for != null ||
        user.deletion_requested_at != null,
    };
  }

  private async buildStatus(
    config: DailyCheckinConfig,
    userOid: Types.ObjectId,
    now: Date,
    dayKey: string,
    state: MemberState,
    knownProfile?: MemberProfile,
  ): Promise<DailyCheckinStatusResponse> {
    const cycle = this.buildCycle(config, state);
    const todayRow = state.next.status === 'claimed' ? state.last : null;
    const [profile, memberCoupon, boost] = await Promise.all([
      knownProfile ?? this.loadProfile(userOid),
      this.couponIssuer.describeForMember(userOid.toHexString(), now),
      this.buildBoost(config, userOid, dayKey, cycle, todayRow),
    ]);
    return {
      day_key: dayKey,
      timezone: DAILY_CHECKIN_TIMEZONE,
      next_reset_at: nextBangkokDayStart(now).toISOString(),
      daily_point_cap: DAILY_CHECKIN_DAILY_POINT_CAP,
      schedule_version: config.scheduleVersion,
      cycle,
      boost,
      coupon: this.buildCoupon(config, profile, memberCoupon),
    };
  }

  private buildCycle(
    config: DailyCheckinConfig,
    state: MemberState,
  ): DailyCheckinCycle {
    const { next, last, recent } = state;
    const claimedToday = next.status === 'claimed';
    const inCurrentCycle =
      last !== null &&
      (claimedToday ||
        (next.status === 'claimable' && next.reason === 'consecutive'));
    const cycleRows = inCurrentCycle
      ? recent.filter((row) => row.cycle_id === last.cycle_id)
      : [];
    const claimedThrough = claimedToday ? next.cycleDay : next.cycleDay - 1;
    const streakLength =
      last === null
        ? 0
        : claimedToday
          ? last.streak_length
          : next.status === 'claimable' && continuesStreak(next.reason)
            ? last.streak_length
            : 0;

    const days: DailyCheckinDay[] = [];
    for (let day = 1; day <= DAILY_CHECKIN_CYCLE_LENGTH; day += 1) {
      if (day <= claimedThrough) {
        // Claimed days show what was actually granted, which differs from
        // today's schedule if an operator changed it mid-cycle.
        const row = cycleRows.find((candidate) => candidate.cycle_day === day);
        if (!row) throw this.translate(new CorruptCheckinStateError());
        days.push({
          day,
          points: row.points,
          reward:
            day === DAILY_CHECKIN_CYCLE_LENGTH && row.coupon_id != null
              ? WAIVER_REWARD
              : 'points',
          state: 'claimed',
        });
        continue;
      }
      days.push({
        day,
        points: config.schedule[day - 1],
        reward: this.upcomingReward(config, day),
        state: day === next.cycleDay && !claimedToday ? 'today' : 'upcoming',
      });
    }

    return {
      current_day: next.cycleDay,
      claimed_today: claimedToday,
      streak_length: streakLength,
      days,
    };
  }

  private async buildBoost(
    config: DailyCheckinConfig,
    userOid: Types.ObjectId,
    dayKey: string,
    cycle: DailyCheckinCycle,
    todayRow: CheckinRow | null,
  ): Promise<DailyCheckinBoost | null> {
    if (!isRewardedAdsEnabled()) return null;
    const base = todayRow
      ? todayRow.points
      : config.schedule[cycle.current_day - 1];
    const points = boostPointsFor(base);
    const claimed = todayRow
      ? (await this.permitModel
          .findOne({
            user_id: userOid,
            day_key: dayKey,
            placement_id: DAILY_CHECKIN_BOOST_PLACEMENT_ID,
            status: 'consumed',
          })
          .lean()
          .exec()) != null
      : false;
    return {
      available: todayRow !== null && !claimed && points > 0,
      points,
      claimed,
    };
  }

  private buildCoupon(
    config: DailyCheckinConfig,
    profile: MemberProfile,
    memberCoupon: DailyCheckinMemberCoupon,
  ): DailyCheckinCoupon {
    const reason = config.couponEnabled
      ? (this.profileIneligibility(profile) ??
        (memberCoupon.status === 'active' ? 'already_holding' : null))
      : null;
    const eligibility: Pick<
      DailyCheckinCoupon,
      'eligible' | 'ineligible_reason'
    > = !config.couponEnabled
      ? { eligible: false }
      : reason
        ? { eligible: false, ineligible_reason: reason }
        : { eligible: true };

    switch (memberCoupon.status) {
      case 'none':
        return { status: 'none', ...eligibility };
      case 'active':
        // The code is a bearer secret bound to this member; it reaches only
        // the member's own card and is never logged or sent to analytics.
        return {
          status: 'active',
          code: memberCoupon.coupon.code,
          expires_at: memberCoupon.coupon.expires_at.toISOString(),
          currency: memberCoupon.coupon.currency,
          ...eligibility,
        };
      default:
        return {
          status: memberCoupon.status,
          expires_at: memberCoupon.expires_at.toISOString(),
          currency: memberCoupon.currency,
          ...eligibility,
        };
    }
  }

  /** D6/D7 reasons that do not depend on the member's current coupon. */
  private profileIneligibility(
    profile: MemberProfile,
  ): DailyCheckinCouponIneligibleReason | null {
    if (profile.deletionScheduled) return 'deletion_scheduled';
    if (profile.laneCurrency !== COUPON_LANE_CURRENCY)
      return 'lane_unsupported';
    if (!profile.phoneVerified) return 'phone_unverified';
    return null;
  }

  private upcomingReward(
    config: DailyCheckinConfig,
    day: number,
  ): DailyCheckinReward {
    return day === DAILY_CHECKIN_CYCLE_LENGTH && config.couponEnabled
      ? WAIVER_REWARD
      : 'points';
  }

  /**
   * D8 budget alert, after commit and only for a coupon this claim minted.
   * Deliberately not awaited: counting today's coupons and emailing ops must
   * neither fail nor delay the member's reply.
   */
  private watchCouponBudget(outcome: ClaimOutcome, now: Date): void {
    if (outcome.coupon?.status !== 'issued' || outcome.coupon.replayed) return;
    void Promise.resolve()
      .then(() => this.couponBudget.recordIssued(now))
      .catch(() => {
        this.logger.warn('daily_checkin_coupon_alert_failed');
      });
  }

  /** After commit only, never on a replay, and never able to fail the claim. */
  private async emitClaimAnalytics(
    userHex: string,
    outcome: ClaimOutcome,
  ): Promise<void> {
    const context: AnalyticsContext = {
      userId: userHex,
      distinctId: userHex,
      platform: 'api',
      surface: 'daily_checkin',
    };
    const { plan } = outcome;
    if (outcome.pointInserted) {
      await this.safeCapture('points_granted', () =>
        this.analytics.capture('points_granted', context, {
          points: plan.points,
          reason: LEDGER_ACTION,
          source: 'daily_checkin',
        }),
      );
    }
    if (continuesStreak(plan.reason)) {
      await this.safeCapture('streak_continued', () =>
        this.analytics.capture('streak_continued', context, {
          streak_length: plan.streakLength,
          streak_type: 'daily_checkin',
        }),
      );
    } else if (plan.reason === 'gap') {
      await this.safeCapture('streak_broken', () =>
        this.analytics.capture('streak_broken', context, {
          streak_length: plan.previousStreak,
          streak_type: 'daily_checkin',
        }),
      );
    }
    if (outcome.coupon?.status === 'issued' && !outcome.coupon.replayed) {
      await this.safeCapture('withdraw_fee_coupon_issued', () =>
        this.analytics.capture('withdraw_fee_coupon_issued', context, {
          source: 'daily_checkin',
          discount_mode: 'waive',
        }),
      );
    }
  }

  private async safeCapture(
    event: string,
    capture: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await capture();
    } catch {
      this.logger.warn(`daily_checkin_analytics_failed event=${event}`);
    }
  }

  private ensureStorageReady(): Promise<void> {
    if (!this.storageReady) {
      this.storageReady = (async () => {
        await this.checkinModel.createCollection();
        await this.checkinModel.createIndexes();
      })().catch((error: unknown) => {
        this.storageReady = null;
        throw error;
      });
    }
    return this.storageReady;
  }

  private requireConfig(): DailyCheckinConfig {
    assertDailyCheckinEnabled();
    const resolved = resolveDailyCheckinConfig();
    if (resolved.ok === false) {
      this.logger.warn(
        `daily_checkin_misconfigured setting=${resolved.reason}`,
      );
      throw new ServiceUnavailableException({
        code: MISCONFIGURED_CODE,
        message: UNAVAILABLE_MESSAGE,
      });
    }
    return resolved.config;
  }

  private requireMember(userId: string): Types.ObjectId {
    const trimmed = typeof userId === 'string' ? userId.trim() : '';
    if (!MEMBER_ID_PATTERN.test(trimmed)) {
      throw new UnauthorizedException('Missing authenticated user');
    }
    return new Types.ObjectId(trimmed);
  }

  /**
   * A lost midnight race becomes a 409 the client treats as a replay;
   * corrupted ledger state becomes a generic 500; everything else as-is.
   */
  private translate(error: unknown): unknown {
    if (error instanceof SupersededClaimError) {
      this.logger.warn('daily_checkin_claim_superseded');
      return new ConflictException({
        code: SUPERSEDED_CODE,
        message:
          'A newer Daily Rewards day is already recorded. Refresh to see it.',
      });
    }
    if (
      error instanceof CorruptCheckinStateError ||
      error instanceof RangeError
    ) {
      this.logger.error('daily_checkin_state_invalid');
      return new InternalServerErrorException(UNAVAILABLE_MESSAGE);
    }
    return error;
  }
}
