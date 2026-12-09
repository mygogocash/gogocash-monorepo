import { randomInt } from 'node:crypto';

import mongoose, { Types } from 'mongoose';
import type { Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionPort } from 'src/data-access/transaction.port';
import { MongoPointAdapter } from 'src/point/point.mongo.adapter';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { DailyCheckinMemberDataService } from '../daily-checkin-member-data.service';
import { MongoDailyCheckinMemberAdapter } from '../daily-checkin-member.mongo.adapter';
import { MongoDailyCheckinAdapter } from '../daily-checkin.mongo.adapter';
import { DailyCheckinService } from '../daily-checkin.service';
import {
  DailyCheckinFence,
  DailyCheckinFenceSchema,
} from '../schemas/daily-checkin-fence.schema';
import {
  DailyCheckin,
  DailyCheckinSchema,
} from '../schemas/daily-checkin.schema';

/**
 * Shared wiring for the Daily Rewards real-Mongo suites
 * (`daily-checkin-*.mongo.spec.ts`), ported from gogocash-v2's
 * `test/daily-checkin-e2e-harness.ts`. Every harness gets its own
 * run-suffixed collections on one connection, so the claim transaction, the
 * unique indexes and the points ledger are the real implementations writing
 * to a real replica set, and two harnesses never see each other's rows.
 *
 * Production port: v2's harness also wires the Day-7 coupon issuer, the admin
 * audit trail, the ops-alert ledger, the D8 budget alert and the rewarded-ad
 * permits. None of those are ported (Day 7 pays points only, `boost` is always
 * `null`), so this one wires the three models the production service takes.
 *
 * Only the edge that would leave the process is stubbed: analytics capture.
 */

const APPROVED_SCHEDULE = '5,10,15,20,25,35,50';
export const APPROVED_POINTS = [5, 10, 15, 20, 25, 35, 50] as const;
export const APPROVED_SCHEDULE_VERSION = APPROVED_POINTS.join('-');

/**
 * The production switches, plus v2's coupon and rewarded-ads switches: the
 * suites turn those on as v2 did, which here proves they change nothing.
 */
const DAILY_CHECKIN_ENV_KEYS = [
  'DAILY_CHECKIN_ENABLED',
  'DAILY_CHECKIN_SCHEDULE',
  'DAILY_CHECKIN_COUPON_ENABLED',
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

/**
 * Feature on with the approved schedule. v2's coupon and rewarded-ads
 * switches are set ON exactly as v2's harness set them: production does not
 * read them, so every grant must still be points only.
 */
export function enableDailyRewards(): void {
  process.env.DAILY_CHECKIN_ENABLED = '1';
  process.env.DAILY_CHECKIN_SCHEDULE = APPROVED_SCHEDULE;
  process.env.DAILY_CHECKIN_COUPON_ENABLED = '1';
  delete process.env.DAILY_CHECKIN_COUPON_TTL_DAYS;
  delete process.env.DAILY_CHECKIN_COUPON_DAILY_ALERT;
  process.env.REWARDED_ADS_ENABLED = '1';
}

/** Production's only Day-7 / boost answer (no coupon, no ad boost). */
export const NO_COUPON = { status: 'none', eligible: false } as const;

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

/**
 * Opens `uri` (a per-suite throwaway database) and refuses to go on unless
 * it really is that database on a replica set: every claim is a transaction.
 *
 * autoIndex and autoCreate are off: each harness builds exactly the
 * collections and indexes production declares, awaited, before the first
 * write (see `makeHarness`), so a test can also start from a database where
 * only the service's own storage step creates `daily_checkins`.
 */
export async function connectReplicaSet(
  uri: string,
  database: string,
): Promise<mongoose.Connection> {
  const connection = await mongoose
    .createConnection(uri, { autoIndex: false, autoCreate: false })
    .asPromise();
  const hello = await connection.db.admin().command({ hello: 1 });
  if (connection.db.databaseName !== database || !hello.setName) {
    await connection.close();
    throw new Error(
      'Daily Rewards real-Mongo suites need a loopback replica set (claims ' +
        'run in transactions) and their own per-run database; set ' +
        'QA_LOCAL_MONGO_URI to e.g. ' +
        'mongodb://127.0.0.1:27017/?replicaSet=rs0&directConnection=true',
    );
  }
  return connection;
}

/**
 * Deliberately untyped documents. Letting tsc infer mongoose's generics for
 * the schemas (User above all) through a returned object makes
 * `tsc --noEmit` slow; the suites only need the query API and assert on plain
 * values.
 */
type AnyModel = Model<any>;

export type Counts = { checkins: number; points: number };

export type Harness = {
  connection: mongoose.Connection;
  checkinModel: AnyModel;
  /** The first-claim fence rows (#6610). */
  fenceModel: AnyModel;
  pointModel: AnyModel;
  userModel: AnyModel;
  capture: jest.Mock<Promise<undefined>, unknown[]>;
  /** The real transaction port the service runs its claim in. */
  transactions: TransactionPort;
  service: DailyCheckinService;
  memberData: DailyCheckinMemberDataService;
  drop(): Promise<void>;
  member(overrides?: Record<string, unknown>): Promise<string>;
  seedRun(userHex: string, lastDayKey: string, cycleDay: number): Promise<void>;
  counts(userHex: string): Promise<Counts>;
  pointsFor(userHex: string, action: string): Promise<number>;
};

export type HarnessOptions = {
  /**
   * `prebuilt` (default): `daily_checkins` and its indexes exist before the
   * first claim, as in a deployed cluster. `service`: nothing is created for
   * it, so the service's own storage step (started by `onModuleInit`, awaited
   * by `claim`) is the only thing that can build the unique fence.
   */
  checkinStorage?: 'prebuilt' | 'service';
};

export async function makeHarness(
  connection: mongoose.Connection,
  label: string,
  options: HarnessOptions = {},
): Promise<Harness> {
  const suffix = `${label}_${Date.now()}_${randomInt(1e6)}`;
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
  const fenceModel = model(
    DailyCheckinFence.name,
    DailyCheckinFenceSchema as mongoose.Schema,
    'daily_checkin_first_claim_fences',
  );
  const pointModel = model(
    Point.name,
    PointSchema as mongoose.Schema,
    'points',
  );
  const userModel = model(User.name, UserSchema as mongoose.Schema, 'users');

  // The points ledger and users exist in every deployed cluster, so they
  // exist (with the production indexes) before any transaction here too.
  const indexed: AnyModel[] =
    options.checkinStorage === 'service'
      ? [pointModel]
      : [checkinModel, fenceModel, pointModel];
  for (const m of indexed) {
    await m.createCollection();
    await m.createIndexes();
  }
  await userModel.createCollection();

  const capture = jest.fn(async (..._args: unknown[]) => undefined);
  const transactions = new MongoTransactionAdapter(connection);
  const checkinPort = new MongoDailyCheckinAdapter(
    checkinModel as never,
    fenceModel as never,
  );
  const service = new DailyCheckinService(
    // The real adapters, on this harness's own models and connection.
    checkinPort,
    new MongoDailyCheckinMemberAdapter(userModel as never),
    new MongoPointAdapter(pointModel as never),
    transactions,
    { capture } as never,
    // The ad boost has its own suite (src/ads); the claim stress here runs
    // with rewarded ads off, which is a null boost.
    { dailyCheckinBoost: async () => null } as never,
  );
  const memberData = new DailyCheckinMemberDataService(checkinPort);

  async function drop(): Promise<void> {
    for (const m of [checkinModel, fenceModel, pointModel, userModel]) {
      await m.collection.drop().catch(() => undefined);
    }
    for (const name of Object.keys(connection.models)) {
      if (name.endsWith(suffix)) connection.deleteModel(name);
    }
  }

  /**
   * A TH member with a verified phone: the member v2 would have made
   * coupon-eligible. Production only checks that the member row exists.
   */
  async function member(
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const _id = new Types.ObjectId();
    await userModel.collection.insertOne({
      _id,
      market: 'TH',
      verified_phone_e164: `+668${String(randomInt(1e8)).padStart(8, '0')}`,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      ...overrides,
    });
    return _id.toHexString();
  }

  /**
   * Rows for an unbroken run ending on `lastDayKey` at cycle day `cycleDay`,
   * exactly as consecutive claims would have written them (cycle ids, streak
   * and ledger keys), without Point rows. Used to put a member on Day 6
   * cheaply.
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
        schedule_version: APPROVED_SCHEDULE_VERSION,
        point_idempotency_key: `daily_checkin:${userHex}:${dayKey}`,
        createdAt: bangkokNoon(dayKey),
      });
    }
    await checkinModel.collection.insertMany(rows);
  }

  async function counts(userHex: string): Promise<Counts> {
    const user_id = new Types.ObjectId(userHex);
    const [checkins, points] = await Promise.all([
      checkinModel.countDocuments({ user_id }),
      pointModel.countDocuments({ user_id }),
    ]);
    return { checkins, points };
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
    fenceModel,
    pointModel,
    userModel,
    capture,
    transactions,
    service,
    memberData,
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
