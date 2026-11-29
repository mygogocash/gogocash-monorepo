import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import {
  PostgresSchedulerHealthAdapter,
  type SchedulerHealthPrisma,
} from './scheduler-health.postgres.adapter';
import type { FlowHealthStamp, HeartbeatBeat } from './scheduler-health.port';
import { describeSchedulerHealthPortContract } from './scheduler-health.port.contract';
import type { ScheduledFlowKey } from './schemas/scheduled-flow-health.schema';

/**
 * #6416 Part 1c: the scheduler-health port on a PostgreSQL 19, running the
 * same contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the spec skips, as the
 * real-MongoDB specs do without a server. Under `GOGOCASH_TEST_PG=1` a
 * missing server fails the file instead of skipping.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[scheduler-health postgres spec] skipped: ${skipReason}`);
}

const HEARTBEATS = 'scheduler_heartbeats';
const FLOWS = 'scheduled_flow_health';

type Pool = ReturnType<TestPostgres['newPool']>;

const T0 = new Date('2026-11-16T05:00:00.000Z');
const T1 = new Date('2026-11-16T06:00:00.000Z');
const T_EARLY = new Date('2026-11-16T04:00:00.000Z');
const BOOT = new Date('2026-11-16T03:00:00.000Z');
const CLOCK_LATE = new Date('2026-11-16T08:00:00.000Z');
const CLOCK_EARLY = new Date('2026-11-16T07:00:00.000Z');

const DO_NOT_FAKE = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
] as const;

function harness(
  prisma: SpecPrismaClient,
  pool: Pool,
  schema: string,
  brokenSchema: string,
) {
  return {
    port: () => new PostgresSchedulerHealthAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${HEARTBEATS}`);
      await pool.query(`TRUNCATE "${schema}".${FLOWS}`);
    },
    storedHeartbeats: () => storedHeartbeats(pool, schema),
    storedFlows: () => storedFlows(pool, schema),
    storeHeartbeat: (row: Record<string, unknown>) =>
      insertHeartbeat(pool, schema, row),
    storeFlow: (row: Record<string, unknown>) => insertFlow(pool, schema, row),
    brokenPort: () => new PostgresSchedulerHealthAdapter(prisma, brokenSchema),
  };
}

async function storedHeartbeats(pool: Pool, schema: string) {
  const result = await pool.query(
    `SELECT id AS "_id", owner_token, beat_at, boot_at,
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM "${schema}".${HEARTBEATS}
     ORDER BY seq`,
  );
  return result.rows as Array<Record<string, unknown>>;
}

async function storedFlows(pool: Pool, schema: string) {
  const result = await pool.query(
    `SELECT flow AS "_id", last_run_at, last_outcome, last_ok_at, last_error,
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM "${schema}".${FLOWS}
     ORDER BY seq`,
  );
  return result.rows as Array<Record<string, unknown>>;
}

async function insertHeartbeat(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
) {
  const at = row.beat_at instanceof Date ? row.beat_at : T0;
  await pool.query(
    `INSERT INTO "${schema}".${HEARTBEATS}
       (id, owner_token, beat_at, boot_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $5)`,
    [row._id, row.owner_token, row.beat_at, row.boot_at, at],
  );
}

async function insertFlow(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
) {
  const at = row.last_run_at instanceof Date ? row.last_run_at : T0;
  await pool.query(
    `INSERT INTO "${schema}".${FLOWS}
       (flow, last_run_at, last_outcome, last_ok_at, last_error, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $6)`,
    [
      row._id,
      row.last_run_at,
      row.last_outcome,
      row.last_ok_at ?? null,
      row.last_error ?? null,
      at,
    ],
  );
}

/** The UTC instant of a timestamptz, read as text so the session zone cannot shift it. */
async function utcText(
  pool: Pool,
  schema: string,
  table: string,
  keyColumn: string,
  key: string,
  column: string,
): Promise<string> {
  const result = await pool.query<{ instant: string }>(
    `SELECT to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS instant
     FROM "${schema}".${table}
     WHERE ${keyColumn} = $1`,
    [key],
  );
  return result.rows[0].instant;
}

function beat(overrides: Partial<HeartbeatBeat> = {}): HeartbeatBeat {
  return {
    _id: 'worker',
    owner_token: 'target',
    beat_at: T0,
    boot_at: BOOT,
    ...overrides,
  };
}

const OK: FlowHealthStamp = {
  last_run_at: T0,
  last_outcome: 'ok',
  last_ok_at: T0,
  last_error: null,
};

function failed(
  overrides: Partial<Extract<FlowHealthStamp, { last_outcome: 'failed' }>> = {},
): FlowHealthStamp {
  return {
    last_run_at: T1,
    last_outcome: 'failed',
    last_error: 'mongo timed out',
    ...overrides,
  };
}

describePostgres('PostgresSchedulerHealthAdapter on PostgreSQL (#6416)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let prisma: SpecPrismaClient;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0013_scheduler_health.sql', schema);
    // A view every read of which fails (division by zero) and which takes
    // no write (a view like this is not updatable). Each method reads or
    // writes one statement, so one failing view covers that statement.
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${HEARTBEATS} AS
         SELECT 0::bigint AS seq, ''::text AS id, ''::text AS owner_token,
           CASE WHEN 1 / 0 = 1 THEN now() ELSE now() END AS beat_at,
           now() AS boot_at, now() AS created_at, now() AS updated_at`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${FLOWS} AS
         SELECT 0::bigint AS seq, ''::text AS flow, now() AS last_run_at,
           ''::text AS last_outcome,
           CASE WHEN 1 / 0 = 1 THEN now() ELSE now() END AS last_ok_at,
           ''::text AS last_error, now() AS created_at, now() AS updated_at`,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  describeSchedulerHealthPortContract('PostgreSQL', () =>
    harness(prisma, pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as SpecPrismaClient;
    expect(
      () => new PostgresSchedulerHealthAdapter(client, 'a"; DROP'),
    ).toThrow(/schema name/);
  });

  it('keeps the two unique keys', async () => {
    const result = await pool.query(
      `SELECT t.relname AS table, c.conname,
                pg_get_constraintdef(c.oid) AS definition
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = '${schema}'
           AND t.relname IN ('${HEARTBEATS}', '${FLOWS}')
           AND c.contype = 'u'
         ORDER BY t.relname`,
    );
    expect(result.rows).toEqual([
      {
        table: FLOWS,
        conname: 'uniq_scheduled_flow_health_flow',
        definition: 'UNIQUE (flow)',
      },
      {
        table: HEARTBEATS,
        conname: 'uniq_scheduler_heartbeat_id',
        definition: 'UNIQUE (id)',
      },
    ]);
  });

  describe('a rewritten row stays in the order it was first stored', () => {
    const port = () => new PostgresSchedulerHealthAdapter(prisma, schema);

    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${HEARTBEATS}`);
      await pool.query(`TRUNCATE "${schema}".${FLOWS}`);
    });

    it('lists a rewritten heartbeat where it was first stored, with the new token', async () => {
      await port().recordBeat(beat({ _id: 'a-first', owner_token: 't1' }));
      await port().recordBeat(beat({ _id: 'b-second', owner_token: 't2' }));
      await port().recordBeat(beat({ _id: 'a-first', owner_token: 't3' }));
      const rows = await port().listHeartbeats();
      expect(rows.map((row) => row._id)).toEqual(['a-first', 'b-second']);
      expect(rows[0].owner_token).toBe('t3');
    });

    it('lists a rewritten flow where it was first stored, with the new outcome', async () => {
      await port().stampFlow('daily_points', OK);
      await port().stampFlow('purchase_pull', OK);
      await port().stampFlow('daily_points', failed());
      const rows = await port().listFlows();
      expect(rows.map((row) => row._id)).toEqual([
        'daily_points',
        'purchase_pull',
      ]);
      expect(rows[0].last_outcome).toBe('failed');
    });
  });

  describe('missing-field and scope-widening', () => {
    const port = () => new PostgresSchedulerHealthAdapter(prisma, schema);

    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${HEARTBEATS}`);
      await pool.query(`TRUNCATE "${schema}".${FLOWS}`);
    });

    it.each([
      'id',
      'owner_token',
      'beat_at',
      'boot_at',
      'created_at',
      'updated_at',
    ])(
      'refuses a heartbeat that lacks %s, and the list stays empty',
      async (column) => {
        const columns = [
          'id',
          'owner_token',
          'beat_at',
          'boot_at',
          'created_at',
          'updated_at',
        ];
        const values: Record<string, string> = {
          id: `'worker'`,
          owner_token: `'token'`,
          beat_at: `'2026-11-16T05:00:00.000Z'::timestamptz`,
          boot_at: `'2026-11-16T03:00:00.000Z'::timestamptz`,
          created_at: `'2026-11-16T05:00:00.000Z'::timestamptz`,
          updated_at: `'2026-11-16T05:00:00.000Z'::timestamptz`,
        };
        const kept = columns.filter((name) => name !== column);
        const error = await pool
          .query(
            `INSERT INTO "${schema}".${HEARTBEATS} (${kept.join(', ')})
               VALUES (${kept.map((name) => values[name]).join(', ')})`,
          )
          .then(
            () => undefined,
            (caught: unknown) => caught,
          );
        expect(sqlStateOf(error)).toBe('23502');
        await expect(port().listHeartbeats()).resolves.toEqual([]);
      },
    );

    it.each([
      'flow',
      'last_run_at',
      'last_outcome',
      'created_at',
      'updated_at',
    ])(
      'refuses a flow row that lacks %s, and the list stays empty',
      async (column) => {
        const columns = [
          'flow',
          'last_run_at',
          'last_outcome',
          'created_at',
          'updated_at',
        ];
        const values: Record<string, string> = {
          flow: `'daily_points'`,
          last_run_at: `'2026-11-16T05:00:00.000Z'::timestamptz`,
          last_outcome: `'ok'`,
          created_at: `'2026-11-16T05:00:00.000Z'::timestamptz`,
          updated_at: `'2026-11-16T05:00:00.000Z'::timestamptz`,
        };
        const kept = columns.filter((name) => name !== column);
        const error = await pool
          .query(
            `INSERT INTO "${schema}".${FLOWS} (${kept.join(', ')})
               VALUES (${kept.map((name) => values[name]).join(', ')})`,
          )
          .then(
            () => undefined,
            (caught: unknown) => caught,
          );
        expect(sqlStateOf(error)).toBe('23502');
        await expect(port().listFlows()).resolves.toEqual([]);
      },
    );

    it('a flow stored without last_ok_at answers without that key', async () => {
      await insertFlow(pool, schema, {
        _id: 'daily_points',
        last_run_at: T1,
        last_outcome: 'failed',
        last_error: 'first failure',
      });
      const rows = await port().listFlows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).not.toHaveProperty('last_ok_at');
      expect(rows[0]).toEqual(
        expect.objectContaining({
          _id: 'daily_points',
          last_outcome: 'failed',
          last_error: 'first failure',
        }),
      );
    });

    it('lists worker-extra and worker under their own ids', async () => {
      await port().recordBeat(
        beat({ _id: 'worker-extra', owner_token: 'decoy-prefix' }),
      );
      await port().recordBeat(beat({ _id: 'worker', owner_token: 'target' }));
      const rows = await port().listHeartbeats();
      expect(rows.map((row) => row._id)).toEqual(['worker-extra', 'worker']);
      expect(rows[0].owner_token).toBe('decoy-prefix');
      expect(rows[1].owner_token).toBe('target');
    });

    it('keeps every decoy heartbeat, on the read and after the write', async () => {
      const decoys: HeartbeatBeat[] = [
        beat({ _id: 'partner-other', owner_token: 'decoy-partner' }),
        beat({ _id: 'day-2026-11-16', owner_token: 'decoy-day' }),
        beat({ _id: 'Worker', owner_token: 'decoy-case' }),
        beat({ _id: 'worker-extra', owner_token: 'decoy-prefix' }),
      ];
      for (const decoy of decoys) await port().recordBeat(decoy);
      const before = await port().listHeartbeats();
      expect(before.map((row) => row._id)).toEqual(
        decoys.map((row) => row._id),
      );
      expect(before.map((row) => row.owner_token)).toEqual(
        decoys.map((row) => row.owner_token),
      );

      await port().recordBeat(beat({ _id: 'worker', owner_token: 'target' }));

      const stored = await storedHeartbeats(pool, schema);
      expect(stored.map((row) => [row._id, row.owner_token])).toEqual([
        ['partner-other', 'decoy-partner'],
        ['day-2026-11-16', 'decoy-day'],
        ['Worker', 'decoy-case'],
        ['worker-extra', 'decoy-prefix'],
        ['worker', 'target'],
      ]);
      await expect(port().listHeartbeats()).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ _id: 'Worker', owner_token: 'decoy-case' }),
          expect.objectContaining({ _id: 'worker', owner_token: 'target' }),
          expect.objectContaining({
            _id: 'worker-extra',
            owner_token: 'decoy-prefix',
          }),
        ]),
      );
    });

    it('keeps every decoy flow, on the read and after the write', async () => {
      const decoys: Array<[string, FlowHealthStamp]> = [
        ['partner-other', { ...OK, last_error: null }],
        [
          'day-2026-11-16',
          failed({ last_error: 'decoy-day', last_run_at: T_EARLY }),
        ],
        ['Daily_Points', { ...OK, last_ok_at: T1, last_run_at: T1 }],
        ['daily_points_extra', { ...OK }],
      ];
      for (const [id, stamp] of decoys) {
        await port().stampFlow(id as ScheduledFlowKey, stamp);
      }
      const before = await port().listFlows();
      expect(before.map((row) => row._id)).toEqual(decoys.map(([id]) => id));

      await port().stampFlow('daily_points', {
        ...OK,
        last_ok_at: T0,
        last_run_at: T0,
      });

      const stored = await storedFlows(pool, schema);
      expect(
        stored.map((row) => [row._id, row.last_outcome, row.last_error]),
      ).toEqual([
        ['partner-other', 'ok', null],
        ['day-2026-11-16', 'failed', 'decoy-day'],
        ['Daily_Points', 'ok', null],
        ['daily_points_extra', 'ok', null],
        ['daily_points', 'ok', null],
      ]);
      const wanted = stored.find((row) => row._id === 'daily_points');
      expect(wanted?.last_ok_at).toEqual(T0);
      const day = stored.find((row) => row._id === 'day-2026-11-16');
      expect(day?.last_run_at).toEqual(T_EARLY);
      expect(day?.last_ok_at).toBeNull();
      const listedDay = (await port().listFlows()).find(
        (row) => row._id === 'day-2026-11-16',
      );
      expect(listedDay).not.toHaveProperty('last_ok_at');
    });
  });

  describe('the last write wins, at a fixed clock', () => {
    const port = () => new PostgresSchedulerHealthAdapter(prisma, schema);

    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${HEARTBEATS}`);
      await pool.query(`TRUNCATE "${schema}".${FLOWS}`);
      jest.useFakeTimers({
        now: CLOCK_LATE,
        doNotFake: [...DO_NOT_FAKE],
      });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('an equal updated_at still replaces the heartbeat', async () => {
      await port().recordBeat(
        beat({ _id: 'svc', owner_token: 'first', beat_at: T1 }),
      );
      jest.setSystemTime(CLOCK_LATE);
      await port().recordBeat(
        beat({
          _id: 'svc',
          owner_token: 'equal-write',
          beat_at: T1,
          boot_at: T0,
        }),
      );
      const stored = await storedHeartbeats(pool, schema);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual(
        expect.objectContaining({
          _id: 'svc',
          owner_token: 'equal-write',
          beat_at: T1,
          boot_at: T0,
        }),
      );
      expect(
        new Date(
          await utcText(pool, schema, HEARTBEATS, 'id', 'svc', 'updated_at'),
        ),
      ).toEqual(CLOCK_LATE);
    });

    it('an earlier updated_at still replaces the heartbeat', async () => {
      await port().recordBeat(
        beat({ _id: 'svc', owner_token: 'first', beat_at: T1 }),
      );
      jest.setSystemTime(CLOCK_EARLY);
      await port().recordBeat(
        beat({
          _id: 'svc',
          owner_token: 'earlier-write',
          beat_at: T_EARLY,
          boot_at: BOOT,
        }),
      );
      const stored = await storedHeartbeats(pool, schema);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual(
        expect.objectContaining({
          _id: 'svc',
          owner_token: 'earlier-write',
          beat_at: T_EARLY,
          boot_at: BOOT,
        }),
      );
      expect(stored[0].createdAt).toEqual(CLOCK_LATE);
      expect(
        new Date(
          await utcText(pool, schema, HEARTBEATS, 'id', 'svc', 'updated_at'),
        ),
      ).toEqual(CLOCK_EARLY);
      expect(
        new Date(
          await utcText(pool, schema, HEARTBEATS, 'id', 'svc', 'beat_at'),
        ),
      ).toEqual(T_EARLY);
    });

    it('an equal updated_at still replaces the flow and keeps last_ok_at', async () => {
      await port().stampFlow('daily_points', {
        ...OK,
        last_run_at: T1,
        last_ok_at: T1,
      });
      jest.setSystemTime(CLOCK_LATE);
      await port().stampFlow(
        'daily_points',
        failed({ last_run_at: T1, last_error: 'equal-fail' }),
      );
      const stored = await storedFlows(pool, schema);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual(
        expect.objectContaining({
          _id: 'daily_points',
          last_outcome: 'failed',
          last_error: 'equal-fail',
          last_run_at: T1,
          last_ok_at: T1,
        }),
      );
    });

    it('an earlier updated_at still replaces the flow and keeps last_ok_at', async () => {
      await port().stampFlow('daily_points', {
        ...OK,
        last_run_at: T1,
        last_ok_at: T1,
      });
      jest.setSystemTime(CLOCK_EARLY);
      await port().stampFlow(
        'daily_points',
        failed({ last_run_at: T_EARLY, last_error: 'earlier-fail' }),
      );
      const stored = await storedFlows(pool, schema);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual(
        expect.objectContaining({
          _id: 'daily_points',
          last_outcome: 'failed',
          last_error: 'earlier-fail',
          last_run_at: T_EARLY,
          last_ok_at: T1,
        }),
      );
      expect(
        new Date(
          await utcText(
            pool,
            schema,
            FLOWS,
            'flow',
            'daily_points',
            'updated_at',
          ),
        ),
      ).toEqual(CLOCK_EARLY);
      expect(
        new Date(
          await utcText(
            pool,
            schema,
            FLOWS,
            'flow',
            'daily_points',
            'last_ok_at',
          ),
        ),
      ).toEqual(T1);
    });

    it('pins last_ok_at across ok, then failed, then ok', async () => {
      const flow = port();
      await flow.stampFlow('daily_points', {
        last_run_at: T_EARLY,
        last_outcome: 'ok',
        last_ok_at: T_EARLY,
        last_error: null,
      });
      await flow.stampFlow(
        'daily_points',
        failed({ last_run_at: T0, last_error: 'broke' }),
      );
      let stored = await storedFlows(pool, schema);
      expect(stored).toHaveLength(1);
      expect(stored[0].last_ok_at).toEqual(T_EARLY);
      expect(stored[0].last_outcome).toBe('failed');
      await flow.stampFlow('daily_points', {
        last_run_at: T1,
        last_outcome: 'ok',
        last_ok_at: T1,
        last_error: null,
      });
      stored = await storedFlows(pool, schema);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toEqual(
        expect.objectContaining({
          _id: 'daily_points',
          last_outcome: 'ok',
          last_ok_at: T1,
          last_run_at: T1,
          last_error: null,
        }),
      );
    });
  });
});

/**
 * The duplicate-key branch cannot be reached through `ON CONFLICT (id)` on a
 * table this adapter filled itself. A client that rejects is enough: a unique
 * violation is `'duplicate'`, and every other store error still throws.
 */
describe('PostgresSchedulerHealthAdapter unique-violation mapping', () => {
  const storedBeat: HeartbeatBeat = {
    _id: 'gogocash-worker',
    owner_token: 'token-1',
    beat_at: new Date('2026-11-16T05:00:00.000Z'),
    boot_at: new Date('2026-11-16T04:00:00.000Z'),
  };

  function rawUniqueViolation(): Error {
    const driver = new Error('driver');
    (driver as { cause?: unknown }).cause = {
      originalCode: '23505',
      kind: 'postgres',
    };
    return Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: { driverAdapterError: driver },
    });
  }

  it('answers duplicate for a unique violation and throws any other store error', async () => {
    const execute = jest
      .fn()
      .mockRejectedValueOnce(rawUniqueViolation())
      .mockRejectedValueOnce(
        Object.assign(new Error('check failed'), { code: '23514' }),
      )
      .mockRejectedValueOnce(new Error('postgres down'));
    const port = new PostgresSchedulerHealthAdapter({
      $executeRaw: execute,
      $queryRaw: jest.fn(),
    } as SchedulerHealthPrisma);

    await expect(port.recordBeat(storedBeat)).resolves.toBe('duplicate');
    await expect(port.recordBeat(storedBeat)).rejects.toThrow('check failed');
    await expect(port.recordBeat(storedBeat)).rejects.toThrow('postgres down');
    expect(execute).toHaveBeenCalledTimes(3);
  });
});
