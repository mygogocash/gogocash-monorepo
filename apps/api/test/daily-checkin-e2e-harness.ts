import mongoose, { Types } from 'mongoose';
import type { Model } from 'mongoose';

import { AdminActivityService } from '../src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../src/admin/activity/schemas/admin-activity-event.schema';
import {
  RewardedAdPermit,
  RewardedAdPermitSchema,
} from '../src/ads/schemas/rewarded-ad-permit.schema';
import { DailyCheckinCouponBudgetAlert } from '../src/daily-checkin/daily-checkin-coupon-budget-alert';
import { DailyCheckinMemberDataService } from '../src/daily-checkin/daily-checkin-member-data.service';
import { DailyCheckinService } from '../src/daily-checkin/daily-checkin.service';
import {
  DailyCheckin,
  DailyCheckinSchema,
} from '../src/daily-checkin/schemas/daily-checkin.schema';
import { OpsAlertService } from '../src/ops-alert/ops-alert.service';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from '../src/ops-alert/schemas/ops-alert-delivery.schema';
import { Point, PointSchema } from '../src/point/schemas/point.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import { DailyCheckinCouponIssuer } from '../src/withdraw/daily-checkin-coupon-issuer';
import {
  WithdrawFeeCoupon,
  WithdrawFeeCouponSchema,
} from '../src/withdraw/schemas/withdraw-fee-coupon.schema';

/**
 * Shared wiring for the Daily Rewards real-Mongo suites
 * (`daily-checkin-*.e2e-spec.ts`). Every harness gets its own run-suffixed
 * collections on one connection, so the claim transaction, the S10 coupon
 * issuer, the admin audit trail and the ops-alert ledger are the real
 * implementations writing to a real replica set, and two harnesses never see
 * each other's rows (the D8 budget alert counts a whole Bangkok day).
 *
 * Only the edges that would leave the process are stubbed: analytics capture,
 * and the ops mailbox transport (a counter).
 */

export const APPROVED_SCHEDULE = '5,10,15,20,25,35,50';
export const APPROVED_POINTS = [5, 10, 15, 20, 25, 35, 50] as const;

export const DAILY_CHECKIN_ENV_KEYS = [
  'DAILY_CHECKIN_ENABLED',
  'DAILY_CHECKIN_COUPON_ENABLED',
  'DAILY_CHECKIN_SCHEDULE',
  'DAILY_CHECKIN_COUPON_TTL_DAYS',
  'DAILY_CHECKIN_COUPON_DAILY_ALERT',
  'REWARDED_ADS_ENABLED',
] as const;

export type EnvSnapshot = Record<string, string | undefined>;

export function snapshotEnv(): EnvSnapshot {
  return Object.fromEntries(
    DAILY_CHECKIN_ENV_KEYS.map((key) => [key, process.env[key]]),
  );
}

export function restoreEnv(snapshot: EnvSnapshot): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** Feature on, coupon on, approved schedule, alert threshold unset (50). */
export function enableDailyRewards(): void {
  process.env.DAILY_CHECKIN_ENABLED = '1';
  process.env.DAILY_CHECKIN_COUPON_ENABLED = '1';
  process.env.DAILY_CHECKIN_SCHEDULE = APPROVED_SCHEDULE;
  delete process.env.DAILY_CHECKIN_COUPON_TTL_DAYS;
  delete process.env.DAILY_CHECKIN_COUPON_DAILY_ALERT;
  process.env.REWARDED_ADS_ENABLED = '1';
}

/**
 * Wall-clock budgets are for an idle machine. On a loaded shared host set
 * E2E_TIME_BUDGET_SCALE (e.g. 5) rather than editing the budgets; the index
 * assertions (explain: IXSCAN, never COLLSCAN) do not depend on load.
 */
export function timeBudget(ms: number): number {
  const scale = Number(process.env.E2E_TIME_BUDGET_SCALE);
  return ms * (Number.isFinite(scale) && scale >= 1 ? scale : 1);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Noon Bangkok (05:00Z) on a Bangkok calendar day `YYYY-MM-DD`. */
export function bangkokNoon(dayKey: string): Date {
  return new Date(`${dayKey}T05:00:00.000Z`);
}

/** The Bangkok day key `offset` days after `dayKey`. */
export function addDays(dayKey: string, offset: number): string {
  const ms = Date.parse(`${dayKey}T00:00:00.000Z`) + offset * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

/** 00:00:00.000 Bangkok on `dayKey`, as an instant. */
export function bangkokMidnight(dayKey: string): Date {
  return new Date(Date.parse(`${dayKey}T00:00:00.000Z`) - BANGKOK_OFFSET_MS);
}

export async function connect(uri: string): Promise<mongoose.Connection> {
  // autoIndex off: each harness builds exactly the indexes production
  // declares, awaited, before the first write (see `makeHarness`).
  return mongoose.createConnection(uri, { autoIndex: false }).asPromise();
}

type Sent = { to: string[]; subject: string };

/**
 * Deliberately untyped documents. Letting tsc infer mongoose's generics for
 * seven schemas (User above all) through a returned object made
 * `tsc --noEmit` on this file take minutes; the suites only need the query
 * API and assert on plain values.
 */
type AnyModel = Model<any>;

type Counts = {
  checkins: number;
  points: number;
  coupons: number;
  activity: number;
};

export type Harness = {
  connection: mongoose.Connection;
  checkinModel: AnyModel;
  pointModel: AnyModel;
  userModel: AnyModel;
  permitModel: AnyModel;
  couponModel: AnyModel;
  activityModel: AnyModel;
  deliveryModel: AnyModel;
  adminActivity: AdminActivityService;
  issuer: DailyCheckinCouponIssuer;
  opsAlerts: OpsAlertService;
  budget: DailyCheckinCouponBudgetAlert;
  capture: jest.Mock<Promise<undefined>, unknown[]>;
  service: DailyCheckinService;
  memberData: DailyCheckinMemberDataService;
  sent: Sent[];
  drop(): Promise<void>;
  member(overrides?: Record<string, unknown>): Promise<string>;
  seedRun(userHex: string, lastDayKey: string, cycleDay: number): Promise<void>;
  counts(userHex: string): Promise<Counts>;
  pointsFor(userHex: string, action: string): Promise<number>;
};

export async function makeHarness(
  connection: mongoose.Connection,
  label: string,
): Promise<Harness> {
  const suffix = `${label}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const model = (
    name: string,
    schema: mongoose.Schema,
    base: string,
  ): AnyModel =>
    connection.model(
      `${name}_${suffix}`,
      schema,
      `${base}_${suffix}`,
    ) as AnyModel;

  const checkinModel = model(
    DailyCheckin.name,
    DailyCheckinSchema as mongoose.Schema,
    'daily_checkins',
  );
  const pointModel = model(
    Point.name,
    PointSchema as mongoose.Schema,
    'points',
  );
  const userModel = model(User.name, UserSchema as mongoose.Schema, 'users');
  const permitModel = model(
    RewardedAdPermit.name,
    RewardedAdPermitSchema as mongoose.Schema,
    'rewarded_ad_permits',
  );
  const couponModel = model(
    WithdrawFeeCoupon.name,
    WithdrawFeeCouponSchema as mongoose.Schema,
    'withdraw_fee_coupons',
  );
  const activityModel = model(
    AdminActivityEvent.name,
    AdminActivityEventSchema as mongoose.Schema,
    'admin_activity_events',
  );
  const deliveryModel = model(
    OpsAlertDelivery.name,
    OpsAlertDeliverySchema as mongoose.Schema,
    'opsalertdeliveries',
  );

  // Collections and the production indexes exist before any transaction, as
  // in a deployed cluster (autoIndex / the service's own boot step).
  const indexed: AnyModel[] = [
    checkinModel,
    pointModel,
    permitModel,
    couponModel,
    activityModel,
    deliveryModel,
  ];
  for (const m of indexed) {
    await m.createCollection();
    await m.createIndexes();
  }
  await userModel.createCollection();

  const adminActivity = new AdminActivityService(activityModel as never);
  const issuer = new DailyCheckinCouponIssuer(
    couponModel as never,
    adminActivity,
  );
  const sent: Sent[] = [];
  const opsAlerts = new OpsAlertService(
    deliveryModel as never,
    {
      sendEmail: async (input: Sent) => {
        sent.push({ to: input.to, subject: input.subject });
        return { providerMessageId: `msg-${sent.length}` };
      },
    } as never,
    { renderOpsAlert: async () => '<p>alert</p>' } as never,
    {
      recipientsFor: async (_e: string, fallback: string) => [fallback],
    } as never,
    { get: () => 'ops@example.test' } as never,
  );
  const budget = new DailyCheckinCouponBudgetAlert(
    couponModel as never,
    opsAlerts,
  );
  const capture = jest.fn(async (..._args: unknown[]) => undefined);
  const service = new DailyCheckinService(
    checkinModel as never,
    pointModel as never,
    userModel as never,
    permitModel as never,
    issuer,
    { capture } as never,
    budget,
  );
  const memberData = new DailyCheckinMemberDataService(
    checkinModel as never,
    couponModel as never,
  );

  async function drop(): Promise<void> {
    for (const m of [...indexed, userModel]) {
      await m.collection.drop().catch(() => undefined);
    }
    for (const name of Object.keys(connection.models)) {
      if (name.endsWith(suffix)) connection.deleteModel(name);
    }
  }

  /** A TH member with a verified phone: coupon-eligible by default. */
  async function member(
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const _id = new Types.ObjectId();
    await userModel.collection.insertOne({
      _id,
      market: 'TH',
      verified_phone_e164: `+668${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      ...overrides,
    });
    return _id.toHexString();
  }

  /**
   * Rows for an unbroken run ending on `lastDayKey` at cycle day `cycleDay`,
   * exactly as consecutive claims would have written them (cycle ids, streak
   * and ledger keys), without coupons. Used to put a member on Day 6 cheaply.
   */
  async function seedRun(
    userHex: string,
    lastDayKey: string,
    cycleDay: number,
  ): Promise<void> {
    const cycleId = addDays(lastDayKey, -(cycleDay - 1));
    const rows = [];
    for (let day = 1; day <= cycleDay; day += 1) {
      const dayKey = addDays(cycleId, day - 1);
      rows.push({
        user_id: new Types.ObjectId(userHex),
        day_key: dayKey,
        cycle_id: cycleId,
        cycle_day: day,
        streak_length: day,
        points: APPROVED_POINTS[day - 1],
        schedule_version: APPROVED_SCHEDULE.split(',').join('-'),
        point_idempotency_key: `daily_checkin:${userHex}:${dayKey}`,
        createdAt: bangkokNoon(dayKey),
      });
    }
    await checkinModel.collection.insertMany(rows);
  }

  async function counts(userHex: string): Promise<Counts> {
    const user_id = new Types.ObjectId(userHex);
    const [checkins, points, coupons, activity] = await Promise.all([
      checkinModel.countDocuments({ user_id }),
      pointModel.countDocuments({ user_id }),
      couponModel.countDocuments({ assigned_user_id: user_id }),
      activityModel.countDocuments({ 'metadata.user_id': userHex }),
    ]);
    return { checkins, points, coupons, activity };
  }

  /** The member's Point balance for one ledger action. */
  async function pointsFor(userHex: string, action: string): Promise<number> {
    const rows: Array<{ point?: unknown }> = await pointModel
      .find({ user_id: new Types.ObjectId(userHex), action })
      .lean();
    return rows.reduce((sum, row) => sum + Number(row.point), 0);
  }

  return {
    connection,
    checkinModel,
    pointModel,
    userModel,
    permitModel,
    couponModel,
    activityModel,
    deliveryModel,
    adminActivity,
    issuer,
    opsAlerts,
    budget,
    capture,
    service,
    memberData,
    sent,
    drop,
    member,
    seedRun,
    counts,
    pointsFor,
  };
}

/** Resolves every promise, returning fulfilled values and rejection reasons. */
export async function settleAll<T>(promises: Promise<T>[]) {
  const results = await Promise.allSettled(promises);
  return {
    fulfilled: results
      .filter(
        (r): r is PromiseFulfilledResult<Awaited<T>> =>
          r.status === 'fulfilled',
      )
      .map((r) => r.value),
    rejected: results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => r.reason as unknown),
  };
}

/** Polls until `check` passes or `timeoutMs` elapses (for after-commit work). */
export async function eventually(
  check: () => Promise<boolean>,
  timeoutMs = 5000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return check();
}
