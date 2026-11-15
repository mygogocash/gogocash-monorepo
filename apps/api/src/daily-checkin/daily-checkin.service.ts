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
  DAILY_CHECKIN_CYCLE_LENGTH,
  DAILY_CHECKIN_DAILY_POINT_CAP,
  DAILY_CHECKIN_TIMEZONE,
  isDailyCheckinDayKey,
  nextCheckinState,
  type DailyCheckinBoost,
  type DailyCheckinClaimReason,
  type DailyCheckinClaimResponse,
  type DailyCheckinCoupon,
  type DailyCheckinCycle,
  type DailyCheckinDay,
  type DailyCheckinErrorCode,
  type DailyCheckinGrant,
  type DailyCheckinNextState,
  type DailyCheckinPointAction,
  type DailyCheckinScheduleResponse,
  type DailyCheckinStatusResponse,
} from '@gogocash/contracts';
import { Model, Types, type ClientSession } from 'mongoose';

import { RewardedAdsDoubleService } from 'src/ads/rewarded-ads-double.service';
import type { AnalyticsContext } from 'src/analytics/analytics-context';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { assertSamePointLedgerEffect } from 'src/point/point-ledger-idempotency';
import { PointPort } from 'src/point/point.port';
import { User } from 'src/user/schemas/user.schema';
import { bangkokDayKey, nextBangkokDayStart } from 'src/utils/bangkok-day';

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
 * Daily Rewards: a 7-day check-in track paying GoGoQuest Points
 * (plan 2026-09-27-v2-engagement, D1–D8).
 *
 * ## Production port (design mix)
 *
 * Ported from gogocash-v2 without the Day-7 free-withdrawal coupon (v2's
 * `DailyCheckinCouponIssuer` writes withdraw-fee coupons), so Day 7 pays
 * points only and `coupon` always reads `{ status: 'none', eligible: false }`,
 * exactly v2's answer with its coupon brake off.
 *
 * The optional rewarded-ad boost (D4) is the rewarded-ad double
 * (`src/ads/rewarded-ads-double.ts`, owner 2026-10-24): `boost` is that
 * module's answer, `null` while `REWARDED_ADS_ENABLED` or
 * `REWARDED_ADS_DOUBLE_ENABLED` is off. Its mint happens only in the SSV
 * callback, never here. The claim's ledger write below is v2's, unchanged.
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
 * A claim is one transaction, opened with `TransactionPort.run`, writing the
 * `daily_checkins` row (unique `user_id + day_key`) and a Point row keyed
 * `daily_checkin:{userId}:{dayKey}` (checked with
 * `assertSamePointLedgerEffect`). Double taps, retries and
 * concurrent claims therefore produce exactly one grant; every loser is
 * answered as a replay of the winner, `200` with `replayed: true`, never a
 * second credit.
 *
 * The Point row is written through `PointPort` in the claim's transaction,
 * not through `addPointsToUser`: that writer is not session-aware, so the
 * credit could not be atomic with the check-in. The check-in rows are still
 * written with the model, in the same session, which `mongoSessionOf(tx)`
 * gives. That is the one named exception in this service (#6558).
 *
 * ## Prize rank (D5)
 *
 * Rows use action `daily_checkin`, `conversion_id: 0` and a non-quest key, so
 * no GoGoQuest leaderboard path counts them.
 */

const LEDGER_ACTION: DailyCheckinPointAction = 'daily_checkin';
const LEDGER_CONVERSION_ID = 0;
const MISCONFIGURED_CODE: DailyCheckinErrorCode = 'DAILY_CHECKIN_MISCONFIGURED';
const SUPERSEDED_CODE: DailyCheckinErrorCode = 'DAILY_CHECKIN_SUPERSEDED';
const UNAVAILABLE_MESSAGE = 'Daily Rewards is temporarily unavailable.';
const MEMBER_ID_PATTERN = /^[0-9a-f]{24}$/i;
/**
 * v2's answer while its coupon brake is off and the member holds no coupon.
 * The Day-7 coupon is not ported (it issues withdraw-fee coupons), so this is
 * the only answer.
 */
const NO_COUPON: DailyCheckinCoupon = Object.freeze({
  status: 'none',
  eligible: false,
}) as DailyCheckinCoupon;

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
};

type MemberState = {
  /** Newest first; at most one cycle's worth of rows. */
  recent: CheckinRow[];
  last: CheckinRow | null;
  next: DailyCheckinNextState;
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

/**
 * `TransactionPort.run` turns every duplicate key that ends a transaction into
 * a `DuplicateKeyError`: the check-in's own unique index, and the Point key.
 */
function isDuplicateKeyError(error: unknown): boolean {
  return error instanceof DuplicateKeyError;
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
    coupon_issued: false,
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
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    private readonly pointPort: PointPort,
    private readonly transactions: TransactionPort,
    private readonly analytics: AnalyticsService,
    private readonly doubleRewards: RewardedAdsDoubleService,
  ) {}

  /**
   * Best effort at boot, and never awaited: the API opens its port before
   * Mongo connects (`lazyConnection` in app.module), and waiting here would
   * hold every boot on Mongo even while the feature is dark. The first claim
   * awaits the same step and refuses to write until it has succeeded.
   */
  onModuleInit(): void {
    void this.ensureStorageReady().catch((error: unknown) => {
      this.logger.warn(
        `daily_checkins storage not ready at boot; the first claim retries (${
          error instanceof Error ? error.name : 'unknown'
        })`,
      );
    });
  }

  /** `GET /rewards/daily-checkin/schedule`: the guest preview. */
  getSchedule(): DailyCheckinScheduleResponse {
    const config = this.requireConfig();
    return {
      days: config.schedule.map((points, index) => ({
        day: index + 1,
        points,
        reward: 'points',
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
    await this.requireExistingMember(userOid);

    // A holder, not a `let`: the transaction body may run more than once
    // (the driver retries transient errors) and TypeScript cannot see
    // assignments made inside the callback.
    let outcome: ClaimOutcome | null = null;
    try {
      outcome = await this.transactions.run((tx) =>
        this.claimInTransaction(config, userOid, dayKey, tx),
      );
    } catch (error) {
      // A concurrent claim for the same day committed first and won the
      // unique index. Its grant is the answer; read it back below.
      if (!isDuplicateKeyError(error)) {
        throw this.translate(error);
      }
      outcome = null;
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
    if (!outcome) {
      return this.replay(config, userOid, now, dayKey, after, true);
    }

    await this.emitClaimAnalytics(userOid.toHexString(), outcome);
    const status = await this.buildStatus(
      config,
      userOid,
      now,
      dayKey,
      after,
      true,
    );
    return { ...status, granted: grantOf(after.last), replayed: false };
  }

  private async claimInTransaction(
    config: DailyCheckinConfig,
    userOid: Types.ObjectId,
    dayKey: string,
    tx: TransactionToken,
  ): Promise<ClaimOutcome | null> {
    // The one named exception: the check-in rows are still written with the
    // model, so they need the transaction's own session (#6558).
    const session = mongoSessionOf(tx);
    const state = await this.loadState(userOid, dayKey, session);
    if (state.next.status === 'claimed') return null;

    const userHex = userOid.toHexString();
    const plan = this.planClaim(config, userHex, dayKey, state);
    await this.fenceOnLastClaim(state.last, dayKey, session);
    const pointInserted = await this.writeLedger(userOid, plan, tx);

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
        },
      ],
      { session },
    );

    return { plan, pointInserted };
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
   * The Point row, in the claim's transaction. Returns whether this claim
   * wrote it. A row already holding the key must be the same effect, or the
   * claim fails closed with `POINT_IDEMPOTENCY_KEY_CONFLICT`.
   */
  private async writeLedger(
    userOid: Types.ObjectId,
    plan: ClaimPlan,
    tx: TransactionToken,
  ): Promise<boolean> {
    const effect = {
      user_id: userOid,
      conversion_id: LEDGER_CONVERSION_ID,
      point: plan.points,
      type: 'add',
      action: LEDGER_ACTION,
      idempotency_key: plan.pointKey,
    };
    const existing = await this.pointPort.findByKey(plan.pointKey, tx);
    if (existing) {
      assertSamePointLedgerEffect(existing, effect);
      return false;
    }
    await this.pointPort.insert(effect, tx);
    return true;
  }

  private async replay(
    config: DailyCheckinConfig,
    userOid: Types.ObjectId,
    now: Date,
    dayKey: string,
    state: MemberState,
    memberChecked = false,
  ): Promise<DailyCheckinClaimResponse> {
    if (!state.last) throw this.translate(new CorruptCheckinStateError());
    const status = await this.buildStatus(
      config,
      userOid,
      now,
      dayKey,
      state,
      memberChecked,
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

  /**
   * v2 reads the member's profile here for the coupon's eligibility; with the
   * coupon left out only its first duty remains: a token whose member no
   * longer exists gets 401, never a status or a grant.
   */
  private async requireExistingMember(userOid: Types.ObjectId): Promise<void> {
    const user = await this.userModel
      .findById(userOid, { _id: 1 })
      .lean()
      .exec();
    if (!user) {
      throw new UnauthorizedException(
        'Your session has expired. Please sign in again.',
      );
    }
  }

  private async buildStatus(
    config: DailyCheckinConfig,
    userOid: Types.ObjectId,
    now: Date,
    dayKey: string,
    state: MemberState,
    memberChecked = false,
  ): Promise<DailyCheckinStatusResponse> {
    const cycle = this.buildCycle(config, state);
    if (!memberChecked) await this.requireExistingMember(userOid);
    return {
      day_key: dayKey,
      timezone: DAILY_CHECKIN_TIMEZONE,
      next_reset_at: nextBangkokDayStart(now).toISOString(),
      daily_point_cap: DAILY_CHECKIN_DAILY_POINT_CAP,
      schedule_version: config.scheduleVersion,
      cycle,
      boost: await this.boostFor(userOid, dayKey, config, state),
      coupon: { ...NO_COUPON },
    };
  }

  /**
   * The optional ad boost (D4), from the rewarded-ad double that pays it:
   * `null` while its switches are off. Today's base is the granted points once
   * claimed, else the schedule's points for today's cycle day. It can never
   * fail a status or a claim (the claim has already committed by now).
   */
  private async boostFor(
    userOid: Types.ObjectId,
    dayKey: string,
    config: DailyCheckinConfig,
    state: MemberState,
  ): Promise<DailyCheckinBoost | null> {
    const claimedToday = state.next.status === 'claimed' && state.last !== null;
    const basePoints = claimedToday
      ? (state.last as CheckinRow).points
      : config.schedule[state.next.cycleDay - 1];
    try {
      return await this.doubleRewards.dailyCheckinBoost({
        userId: userOid,
        dayKey,
        claimedToday,
        basePoints,
      });
    } catch {
      this.logger.warn('daily_checkin_boost_unavailable');
      return null;
    }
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
          reward: 'points',
          state: 'claimed',
        });
        continue;
      }
      days.push({
        day,
        points: config.schedule[day - 1],
        reward: 'points',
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
