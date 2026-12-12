import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  assertReplayedAll,
  bootPgTestServer,
  describeWhenPg,
  encodeJson,
  withBrokenPgTable,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { PostgresAdDoubleLedgerAdapter } from './ad-double-ledger.postgres.adapter';
import { reverseQuestTaskAdDouble } from './ad-double-reversal';
import { PostgresRewardedAdPermitAdapter } from './rewarded-ad-permit.postgres.adapter';
import {
  dailyCheckinGrantLedgerKey,
  doubleRewardLedgerKey,
  questTaskGrantIdentity,
  type DoubleRewardGrantRef,
} from './rewarded-ads-double';
import { RewardedAdsDoubleService } from './rewarded-ads-double.service';

const DIR = join(__dirname, '../test-support/recorded/ads-double');
const SCHEMA = 'public';

const NOON = Date.parse('2026-12-02T05:00:00.000Z');
const DAY = '2026-12-02';
const YESTERDAY = '2026-12-01';
const DAY_START = new Date('2026-12-01T17:00:00.000Z');
const DAY_END = new Date('2026-12-02T17:00:00.000Z');
const MAX_POINTS = 50;

const MEMBER = new Types.ObjectId('6500000000000000000000a1');
const OTHER = new Types.ObjectId('6500000000000000000000b2');
const MEMBER_HEX = MEMBER.toHexString();
const OTHER_HEX = OTHER.toHexString();

const ENV_KEYS = [
  'REWARDED_ADS_ENABLED',
  'REWARDED_ADS_DOUBLE_ENABLED',
  'REWARDED_ADS_DOUBLE_MAX_POINTS',
  'REWARDED_ADS_DAILY_CAP',
] as const;

type Row = Record<string, unknown>;

function seededId(n: number): Types.ObjectId {
  return new Types.ObjectId(
    `670000000000000000000${String(n).padStart(3, '0')}`,
  );
}

function questId(n: number): string {
  return `6600000000000000000000c${n}`;
}

function awardIdentity(quest: number, task: string, member = MEMBER_HEX) {
  return questTaskGrantIdentity(questId(quest), task, member);
}

function awardKey(
  quest: number,
  task: string,
  epoch: number,
  member = MEMBER_HEX,
) {
  return `${awardIdentity(quest, task, member)}:epoch:${epoch}`;
}

const at = (iso: string) => new Date(iso);
const TODAY_AT = (hhmm: string) => at(`2026-12-02T${hhmm}:00.000Z`);
const YESTERDAY_AT = (hhmm: string) => at(`2026-12-01T${hhmm}:00.000Z`);

function point(
  n: number,
  fields: {
    key?: string;
    point: number;
    type?: string;
    action: string;
    user?: Types.ObjectId;
    createdAt: Date;
    conversion?: number;
  },
): Row {
  const row: Row = {
    _id: seededId(n),
    user_id: fields.user ?? MEMBER,
    conversion_id: fields.conversion ?? 0,
    point: fields.point,
    type: fields.type ?? 'add',
    action: fields.action,
    createdAt: fields.createdAt,
    updatedAt: fields.createdAt,
  };
  if (fields.key !== undefined) row.idempotency_key = fields.key;
  return row;
}

const checkinRow = (n: number, points: number, extra: Partial<Row> = {}) => ({
  ...point(n, {
    key: dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY),
    point: points,
    action: 'daily_checkin',
    createdAt: TODAY_AT('02:30'),
  }),
  ...extra,
});

const awardRow = (
  n: number,
  quest: number,
  task: string,
  epoch: number,
  points: number,
  createdAt: Date,
  extra: Partial<Row> = {},
) => ({
  ...point(n, {
    key: awardKey(quest, task, epoch),
    point: points,
    action: 'quest_task_v2',
    createdAt,
  }),
  ...extra,
});

const awardReversalRow = (
  n: number,
  quest: number,
  task: string,
  epoch: number,
  points: number,
  createdAt: Date,
) =>
  point(n, {
    key: `${awardKey(quest, task, epoch)}:compensation`,
    point: points,
    type: 'remove',
    action: 'quest_task_v2',
    createdAt,
  });

const doubleRow = (
  n: number,
  identity: string,
  points: number,
  action = 'quest_task_ad_double',
) =>
  point(n, {
    key: doubleRewardLedgerKey(identity),
    point: points,
    action,
    createdAt: TODAY_AT('04:00'),
  });

const doubleReversalRow = (n: number, identity: string, points: number) =>
  point(n, {
    key: `${doubleRewardLedgerKey(identity)}:compensation`,
    point: points,
    type: 'remove',
    action: 'quest_task_ad_double',
    createdAt: TODAY_AT('04:30'),
  });

function permit(
  n: number,
  fields: {
    status: 'issued' | 'consumed' | 'expired';
    user?: Types.ObjectId;
    dayKey?: string;
    grantSource?: string;
    grantKey?: string;
    rewardPoints?: number;
  },
): Row {
  const row: Row = {
    _id: seededId(200 + n),
    permit_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    user_id: fields.user ?? MEMBER,
    placement_id: fields.grantKey ? 'double_reward' : 'daily_bonus',
    status: fields.status,
    day_key: fields.dayKey ?? DAY,
    expires_at: TODAY_AT('03:15'),
    createdAt: TODAY_AT('03:00'),
    updatedAt: TODAY_AT('03:00'),
  };
  if (fields.grantSource !== undefined) row.grant_source = fields.grantSource;
  if (fields.grantKey !== undefined) row.grant_key = fields.grantKey;
  if (fields.rewardPoints !== undefined)
    row.reward_points = fields.rewardPoints;
  return row;
}

type World = { points?: Row[]; permits?: Row[] };

async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    const failure = error as {
      name?: unknown;
      code?: unknown;
      codeName?: unknown;
      message?: unknown;
    };
    return {
      ok: false,
      name: String(failure.name ?? 'unknown'),
      code: failure.code ?? null,
      codeName: failure.codeName ?? null,
      message: String(failure.message ?? ''),
    };
  }
}

describeWhenPg(
  'rewarded-ad double and reversal recorded PG parity (#6403 Part 14)',
  () => {
    jest.setTimeout(120_000);
    const replayed = new Set<string>();
    const OLD_ENV = { ...process.env };
    let pool: Pool;
    let db: PgQueryExecutor;
    let stopPg: () => Promise<void>;
    let ledger: PostgresAdDoubleLedgerAdapter;
    let permits: PostgresRewardedAdPermitAdapter;
    let service: RewardedAdsDoubleService;
    let txAdapter: DirectPgTransactionAdapter;

    async function insertPointSeed(doc: Row): Promise<void> {
      const id =
        doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : new Types.ObjectId().toHexString();
      const userId =
        doc.user_id instanceof Types.ObjectId
          ? doc.user_id.toHexString()
          : String(doc.user_id);
      const createdAt =
        doc.createdAt instanceof Date
          ? doc.createdAt.toISOString()
          : new Date().toISOString();
      const updatedAt =
        doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : createdAt;

      await db.execute(pgSql`
        INSERT INTO ${pgTable('points', SCHEMA)} (
          id, user_id, user_id_kind, point, conversion_id,
          type, action, idempotency_key, created_at, updated_at
        )
        VALUES (
          ${id}, ${userId}, 'objectid', ${Number(doc.point)}::double precision,
          ${Number(doc.conversion_id ?? 0)}::double precision,
          ${String(doc.type ?? 'add')}, ${String(doc.action)},
          ${doc.idempotency_key !== undefined ? String(doc.idempotency_key) : null},
          ${createdAt}::timestamptz, ${updatedAt}::timestamptz
        )
      `);
    }

    async function insertPermitSeed(doc: Row): Promise<void> {
      const id =
        doc._id instanceof Types.ObjectId
          ? doc._id.toHexString()
          : new Types.ObjectId().toHexString();
      const userId =
        doc.user_id instanceof Types.ObjectId
          ? doc.user_id.toHexString()
          : String(doc.user_id);
      await pool.query(
        `INSERT INTO "${SCHEMA}".rewarded_ad_permits (
           id, permit_id, user_id, placement_id, status, day_key,
           expires_at, grant_source, grant_key, reward_points,
           created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7::timestamptz, $8, $9, $10::numeric,
           $11::timestamptz, $12::timestamptz
         )`,
        [
          id,
          String(doc.permit_id),
          userId,
          String(doc.placement_id),
          String(doc.status),
          String(doc.day_key),
          (doc.expires_at as Date).toISOString(),
          doc.grant_source ?? null,
          doc.grant_key ?? null,
          doc.reward_points !== undefined ? String(doc.reward_points) : null,
          (doc.createdAt as Date).toISOString(),
          (doc.updatedAt as Date).toISOString(),
        ],
      );
    }

    async function seed(world: World): Promise<void> {
      await db.execute(
        pgSql`TRUNCATE ${pgTable('points', SCHEMA)}, ${pgTable('rewarded_ad_permits', SCHEMA)}`,
      );
      for (const row of world.points ?? []) await insertPointSeed(row);
      for (const row of world.permits ?? []) await insertPermitSeed(row);
    }

    async function step(
      name: string,
      world: World,
      run: () => Promise<unknown>,
      env: Partial<Record<(typeof ENV_KEYS)[number], string>> = {},
      opts?: { allowDriverFailure?: boolean },
    ): Promise<void> {
      replayed.add(`${name}.json`);
      const minute = Number(name.slice(0, 2));
      jest.setSystemTime(NOON + minute * 60_000);
      for (const key of ENV_KEYS) delete process.env[key];
      Object.assign(process.env, env);
      await seed(world);

      const warnCalls: string[][] = [];
      const spy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation((...args: unknown[]) => {
          warnCalls.push(args.map((a) => String(a)));
        });
      let out: unknown;
      try {
        out = await outcome(run);
      } finally {
        spy.mockRestore();
      }
      const rec = JSON.parse(
        readFileSync(join(DIR, `${name}.json`), 'utf8'),
      ) as {
        output: unknown;
        effects?: { warnings?: string[][] };
      };
      if (opts?.allowDriverFailure) {
        expect((out as { ok: boolean }).ok).toBe(false);
      } else {
        expect(encodeJson(out)).toEqual(rec.output);
      }
      expect(warnCalls).toEqual(rec.effects?.warnings ?? []);
    }

    const resolve =
      (ref: DoubleRewardGrantRef, on = DAY) =>
      () =>
        service.resolve(MEMBER, ref, on, MAX_POINTS);
    const checkinRef: DoubleRewardGrantRef = { source: 'daily_checkin' };
    const questRef = (quest: number, task: string): DoubleRewardGrantRef => ({
      source: 'quest_task',
      questId: questId(quest),
      taskKey: task,
    });

    const BOOST_ON = {
      REWARDED_ADS_ENABLED: '1',
      REWARDED_ADS_DOUBLE_ENABLED: '1',
      REWARDED_ADS_DAILY_CAP: '3',
    };
    const boost = (claimedToday: boolean) => () =>
      service.dailyCheckinBoost({
        userId: MEMBER,
        dayKey: DAY,
        claimedToday,
        basePoints: 35,
      });

    const reversedAwardWithDouble = (): Row[] => [
      awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('02:00')),
      awardReversalRow(2, 1, 'task_scan', 0, 20, TODAY_AT('03:30')),
      doubleRow(3, awardIdentity(1, 'task_scan'), 20),
    ];
    const reverse =
      (identity = awardIdentity(1, 'task_scan')) =>
      () =>
        service.reverseDoubleIfAwardReversed(MEMBER, identity);

    beforeAll(async () => {
      const pg = await bootPgTestServer(SCHEMA);
      pool = pg.pool;
      db = toPgExecutor(pool);
      stopPg = pg.stop;
      ledger = new PostgresAdDoubleLedgerAdapter(pool, { schema: SCHEMA });
      permits = new PostgresRewardedAdPermitAdapter(pool, SCHEMA);
      service = new RewardedAdsDoubleService(ledger, permits);
      txAdapter = new DirectPgTransactionAdapter(pool);
    });

    beforeEach(() => {
      jest.useFakeTimers({
        now: NOON,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    afterAll(async () => {
      process.env = { ...OLD_ENV };
      try {
        assertReplayedAll(DIR, replayed);
      } finally {
        await stopPg?.();
      }
    });

    it('01 checkin grant resolves', () =>
      step(
        '01-checkin-grant-resolves',
        { points: [checkinRow(1, 35)] },
        resolve(checkinRef),
      ));

    it('02 checkin grant missing', () =>
      step(
        '02-checkin-grant-missing',
        {
          points: [
            point(1, {
              key: dailyCheckinGrantLedgerKey(MEMBER_HEX, YESTERDAY),
              point: 35,
              action: 'daily_checkin',
              createdAt: YESTERDAY_AT('02:30'),
            }),
            point(2, {
              key: dailyCheckinGrantLedgerKey(OTHER_HEX, DAY),
              point: 35,
              action: 'daily_checkin',
              user: OTHER,
              createdAt: TODAY_AT('02:30'),
            }),
          ],
        },
        resolve(checkinRef),
      ));

    it('03 checkin row owned by another member', () =>
      step(
        '03-checkin-row-owned-by-another-member',
        { points: [checkinRow(1, 35, { user_id: OTHER })] },
        resolve(checkinRef),
      ));

    it('04 checkin row is a removal', () =>
      step(
        '04-checkin-row-is-a-removal',
        { points: [checkinRow(1, 35, { type: 'remove' })] },
        resolve(checkinRef),
      ));

    it('05 checkin day at the ceiling has nothing to double', () =>
      step(
        '05-checkin-day-at-the-ceiling-has-nothing-to-double',
        { points: [checkinRow(1, 50)] },
        resolve(checkinRef),
      ));

    it('06 checkin already doubled by its row', () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      return step(
        '06-checkin-already-doubled-by-its-row',
        {
          points: [
            checkinRow(1, 35),
            doubleRow(2, identity, 15, 'daily_checkin_boost'),
          ],
        },
        resolve(checkinRef),
      );
    });

    it('07 checkin already doubled by a consumed permit', () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      return step(
        '07-checkin-already-doubled-by-a-consumed-permit',
        {
          points: [checkinRow(1, 35)],
          permits: [
            permit(1, {
              status: 'consumed',
              grantSource: 'daily_checkin',
              grantKey: identity,
              rewardPoints: 15,
            }),
          ],
        },
        resolve(checkinRef),
      );
    });

    it('08 checkin permit issued but not consumed', () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      return step(
        '08-checkin-permit-issued-but-not-consumed',
        {
          points: [checkinRow(1, 35)],
          permits: [
            permit(1, {
              status: 'issued',
              grantSource: 'daily_checkin',
              grantKey: identity,
            }),
            permit(2, {
              status: 'expired',
              grantSource: 'daily_checkin',
              grantKey: identity,
            }),
          ],
        },
        resolve(checkinRef),
      );
    });

    it('09 quest task grant resolves', () =>
      step(
        '09-quest-task-grant-resolves',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('02:00')),
            awardRow(2, 1, 'task_share', 0, 40, TODAY_AT('02:10')),
            point(3, {
              key: `${awardKey(1, 'task_scan', 0)}:stage:purchased`,
              point: 90,
              action: 'quest_task_v2',
              createdAt: TODAY_AT('02:20'),
            }),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      ));

    it('10 quest task current epoch reversed', () =>
      step(
        '10-quest-task-current-epoch-reversed',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('01:00')),
            awardRow(2, 1, 'task_scan', 1, 20, TODAY_AT('02:00')),
            awardReversalRow(3, 1, 'task_scan', 1, 20, TODAY_AT('03:00')),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      ));

    it('11 quest task older epoch reversed and current live', () =>
      step(
        '11-quest-task-older-epoch-reversed-and-current-live',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('01:00')),
            awardReversalRow(2, 1, 'task_scan', 0, 20, TODAY_AT('01:30')),
            awardRow(3, 1, 'task_scan', 1, 30, TODAY_AT('02:00')),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      ));

    it('12 quest task granted yesterday', () =>
      step(
        '12-quest-task-granted-yesterday',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, at('2026-12-01T16:59:59.000Z')),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      ));

    it('13 quest task award missing', () =>
      step(
        '13-quest-task-award-missing',
        {
          points: [
            point(1, {
              key: awardKey(1, 'task_scan', 0, OTHER_HEX),
              point: 20,
              action: 'quest_task_v2',
              user: OTHER,
              createdAt: TODAY_AT('02:00'),
            }),
            awardRow(2, 1, 'task_scan', 0, 20, TODAY_AT('02:00'), {
              type: 'remove',
            }),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      ));

    it('14 quest task already doubled', () =>
      step(
        '14-quest-task-already-doubled',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('02:00')),
            doubleRow(2, awardIdentity(1, 'task_scan'), 20),
          ],
        },
        resolve(questRef(1, 'task_scan')),
      ));

    it('15 resolve store fails', () =>
      step(
        '15-resolve-store-fails',
        { points: [checkinRow(1, 35)] },
        () =>
          withBrokenPgTable(pool, SCHEMA, 'points', () =>
            service.resolve(MEMBER, checkinRef, DAY, MAX_POINTS),
          ),
        {},
        { allowDriverFailure: true },
      ));

    it('16 offers none today', () =>
      step(
        '16-offers-none-today',
        {
          points: [
            point(1, {
              key: dailyCheckinGrantLedgerKey(MEMBER_HEX, YESTERDAY),
              point: 35,
              action: 'daily_checkin',
              createdAt: YESTERDAY_AT('02:30'),
            }),
            awardRow(2, 2, 'task_scan', 0, 20, DAY_END),
          ],
        },
        () =>
          service.listOffers(MEMBER, new Date(NOON + 16 * 60_000), MAX_POINTS),
      ));

    it('17 offers leave out reversed and doubled grants, and keep one consumed but never paid (#9095)', () => {
      const today = (hhmm: string) => TODAY_AT(hhmm);
      return step(
        '17-offers-leave-out-reversed-and-doubled-grants-keep-unpaid',
        {
          points: [
            checkinRow(1, 35),
            awardRow(2, 1, 'task_a', 0, 20, today('01:00')),
            awardRow(3, 2, 'task_b', 0, 10, today('01:10')),
            awardReversalRow(4, 2, 'task_b', 0, 10, today('01:20')),
            awardRow(5, 3, 'task_c', 0, 30, today('01:30')),
            doubleRow(6, awardIdentity(3, 'task_c'), 30),
            awardRow(7, 4, 'task_d', 0, 40, today('01:40')),
            awardRow(8, 5, 'task_e', 0, 25, today('01:50')),
            awardReversalRow(9, 5, 'task_e', 0, 25, today('01:55')),
            awardRow(10, 5, 'task_e', 2, 60, today('02:00')),
            awardRow(11, 6, 'task_f', 0, 20, DAY_END),
            awardRow(12, 7, 'task_g', 0, 15, DAY_START),
            point(13, {
              key: awardKey(8, 'task_h', 0, OTHER_HEX),
              point: 20,
              action: 'quest_task_v2',
              user: OTHER,
              createdAt: today('02:10'),
            }),
            awardRow(14, 9, 'task_i', 0, 0, today('02:20')),
            awardRow(15, 9, 'task_j', 0, 20, today('02:25'), {
              type: 'remove',
            }),
            awardRow(16, 9, 'task_k', 0, 20, today('02:35'), {
              action: 'purchase',
            }),
            point(17, {
              key: `${awardKey(9, 'task_l', 0)}:stage:purchased`,
              point: 20,
              action: 'quest_task_v2',
              createdAt: today('02:40'),
            }),
          ],
          permits: [
            permit(1, {
              status: 'consumed',
              grantSource: 'quest_task',
              grantKey: awardIdentity(4, 'task_d'),
              rewardPoints: 40,
            }),
            permit(2, {
              status: 'expired',
              grantSource: 'quest_task',
              grantKey: awardIdentity(1, 'task_a'),
            }),
          ],
        },
        () =>
          service.listOffers(MEMBER, new Date(NOON + 17 * 60_000), MAX_POINTS),
      );
    });

    it('18 offers checkin only, doubled by its row', () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      return step(
        '18-offers-checkin-only-doubled-by-its-row',
        {
          points: [
            checkinRow(1, 35),
            doubleRow(2, identity, 15, 'daily_checkin_boost'),
          ],
        },
        () =>
          service.listOffers(MEMBER, new Date(NOON + 18 * 60_000), MAX_POINTS),
      );
    });

    it('19 boost switches off', () =>
      step(
        '19-boost-switches-off',
        { points: [checkinRow(1, 35)] },
        boost(true),
        { REWARDED_ADS_ENABLED: '1' },
      ));

    it('20 boost not claimed today', () =>
      step('20-boost-not-claimed-today', {}, boost(false), BOOST_ON));

    it('21 boost already doubled', () => {
      const identity = dailyCheckinGrantLedgerKey(MEMBER_HEX, DAY);
      return step(
        '21-boost-already-doubled',
        {
          points: [
            checkinRow(1, 35),
            doubleRow(2, identity, 15, 'daily_checkin_boost'),
          ],
        },
        boost(true),
        BOOST_ON,
      );
    });

    it('22 boost offered under the cap', () =>
      step(
        '22-boost-offered-under-the-cap',
        {
          points: [checkinRow(1, 35)],
          permits: [
            permit(1, { status: 'consumed' }),
            permit(2, { status: 'consumed' }),
            permit(3, { status: 'consumed', dayKey: YESTERDAY }),
            permit(4, { status: 'issued' }),
            permit(5, { status: 'consumed', user: OTHER }),
          ],
        },
        boost(true),
        BOOST_ON,
      ));

    it('23 boost cap reached', () =>
      step(
        '23-boost-cap-reached',
        {
          points: [checkinRow(1, 35)],
          permits: [
            permit(1, { status: 'consumed' }),
            permit(2, { status: 'consumed' }),
            permit(3, { status: 'consumed' }),
          ],
        },
        boost(true),
        BOOST_ON,
      ));

    it('24 boost store fails answers null', () =>
      step(
        '24-boost-store-fails-answers-null',
        { points: [checkinRow(1, 35)] },
        () => withBrokenPgTable(pool, SCHEMA, 'points', () => boost(true)()),
        BOOST_ON,
      ));

    it('25 reversal takes the double back', () =>
      step(
        '25-reversal-takes-the-double-back',
        { points: reversedAwardWithDouble() },
        reverse(),
      ));

    it('26 reversal replayed writes no second row', () =>
      step(
        '26-reversal-replayed-writes-no-second-row',
        {
          points: [
            ...reversedAwardWithDouble(),
            doubleReversalRow(4, awardIdentity(1, 'task_scan'), 20),
          ],
        },
        reverse(),
      ));

    it('27 reversal with no award', () =>
      step(
        '27-reversal-with-no-award',
        { points: [doubleRow(1, awardIdentity(1, 'task_scan'), 20)] },
        reverse(),
      ));

    it('28 reversal of a live award', () =>
      step(
        '28-reversal-of-a-live-award',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('02:00')),
            doubleRow(2, awardIdentity(1, 'task_scan'), 20),
          ],
        },
        reverse(),
      ));

    it('29 reversal of an older epoch leaves the live double', () =>
      step(
        '29-reversal-of-an-older-epoch-leaves-the-live-double',
        {
          points: [
            awardRow(1, 1, 'task_scan', 0, 20, TODAY_AT('01:00')),
            awardReversalRow(2, 1, 'task_scan', 0, 20, TODAY_AT('01:30')),
            awardRow(3, 1, 'task_scan', 1, 20, TODAY_AT('02:00')),
            doubleRow(4, awardIdentity(1, 'task_scan'), 20),
          ],
        },
        reverse(),
      ));

    it('30 reversal of a reversed award with no double', () =>
      step(
        '30-reversal-of-a-reversed-award-with-no-double',
        { points: reversedAwardWithDouble().slice(0, 2) },
        reverse(),
      ));

    it('31 reversal skips a row of another action at the double key', () =>
      step(
        '31-reversal-skips-a-row-of-another-action-at-the-double-key',
        {
          points: [
            ...reversedAwardWithDouble().slice(0, 2),
            doubleRow(
              3,
              awardIdentity(1, 'task_scan'),
              20,
              'daily_checkin_boost',
            ),
          ],
        },
        reverse(),
      ));

    it('32 reversal refuses a key bound to another amount', () =>
      step(
        '32-reversal-refuses-a-key-bound-to-another-amount',
        {
          points: [
            ...reversedAwardWithDouble(),
            doubleReversalRow(4, awardIdentity(1, 'task_scan'), 5),
          ],
        },
        reverse(),
      ));

    it('33 reversal loses the insert and reads the winner', () =>
      step(
        '33-reversal-loses-the-insert-and-reads-the-winner',
        { points: reversedAwardWithDouble() },
        () => {
          const real = ledger.insertReversal.bind(ledger);
          jest
            .spyOn(ledger, 'insertReversal')
            .mockImplementationOnce(async (input) => {
              await insertPointSeed(
                doubleReversalRow(4, awardIdentity(1, 'task_scan'), 20),
              );
              return real(input);
            });
          return reverse()();
        },
      ));

    it('34 reversal in a transaction commits with it', () =>
      step(
        '34-reversal-in-a-transaction-commits-with-it',
        { points: reversedAwardWithDouble() },
        () =>
          txAdapter.run((tx) =>
            reverseQuestTaskAdDouble({
              ledger,
              awardIdentity: awardIdentity(1, 'task_scan'),
              tx,
            }),
          ),
      ));

    it('35 reversal in a transaction rolls back with it', () =>
      step(
        '35-reversal-in-a-transaction-rolls-back-with-it',
        { points: reversedAwardWithDouble() },
        () =>
          txAdapter.run(async (tx) => {
            await reverseQuestTaskAdDouble({
              ledger,
              awardIdentity: awardIdentity(1, 'task_scan'),
              tx,
            });
            throw new Error('the caller failed after the reversal');
          }),
      ));

    it('36 reversal in a transaction rethrows a duplicate', () =>
      step(
        '36-reversal-in-a-transaction-rethrows-a-duplicate',
        { points: reversedAwardWithDouble() },
        () => {
          jest
            .spyOn(ledger, 'insertReversal')
            .mockRejectedValueOnce(new DuplicateKeyError('duplicate'));
          return txAdapter.run((tx) =>
            reverseQuestTaskAdDouble({
              ledger,
              awardIdentity: awardIdentity(1, 'task_scan'),
              tx,
            }),
          );
        },
        {},
        { allowDriverFailure: true },
      ));

    it('two reversals at once write one row, and one of them reports it', async () => {
      for (let round = 0; round < 5; round += 1) {
        await seed({ points: reversedAwardWithDouble() });
        const answers = await Promise.all([reverse()(), reverse()()]);
        expect(answers.map((answer) => answer.reversed)).toEqual([true, true]);
        expect(answers.map((answer) => answer.points)).toEqual([20, 20]);
        expect(answers.filter((answer) => answer.created)).toHaveLength(1);
        const reversals = await db.query(
          pgSql`SELECT user_id, conversion_id, point, type, action
                FROM ${pgTable('points', SCHEMA)}
                WHERE idempotency_key = ${`${doubleRewardLedgerKey(awardIdentity(1, 'task_scan'))}:compensation`}`,
        );
        expect(reversals).toHaveLength(1);
        expect(reversals[0]).toMatchObject({
          user_id: MEMBER_HEX,
          conversion_id: 0,
          point: 20,
          type: 'remove',
          action: 'quest_task_ad_double',
        });
      }
    });
  },
);
