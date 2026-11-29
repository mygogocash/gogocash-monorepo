import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import { PostgresUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.postgres.adapter';
import type { UntaggedOrderAlertSettingsWrite } from './untagged-order-alert-settings.port';
import { describeUntaggedOrderAlertSettingsPortContract } from './untagged-order-alert-settings.port.contract';

/**
 * #6416 Part 1e: the untagged-order alert settings port on a PostgreSQL 19,
 * running the same contract as the MongoDB adapter.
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
  console.warn(
    `[untagged-order-alert-settings postgres spec] skipped: ${skipReason}`,
  );
}

const TABLE = 'untagged_order_alert_settings';
const SINGLETON = 'singleton';
const CHECK = 'untagged_order_alert_settings_singleton';
const ZONE = 'Asia/Bangkok';
const PAST = new Date('2026-11-01T00:00:00.000Z');
const T0 = new Date('2026-11-01T01:02:03.004Z');
const T1 = new Date('2026-11-02T05:06:07.008Z');

/**
 * The zone case changes the throwaway server's database TimeZone. A named
 * server is never altered, so it runs on the local server only. The process
 * zone is the command's `TZ`: setting `process.env.TZ` in this file does
 * nothing.
 */
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const KNOWN = new Set([
  '_id',
  'weekly_threshold',
  'alert_enabled',
  'updated_by',
  'createdAt',
  'updatedAt',
]);

function table(schema: string): string {
  return `"${schema}".${TABLE}`;
}

/** A row the contract planted. Unknown keys live in `extra`. */
async function plant(
  pool: Pool,
  schema: string,
  row: Record<string, unknown>,
): Promise<void> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (!KNOWN.has(key)) extra[key] = value;
  }
  const id = String(row._id);
  const created = row.createdAt instanceof Date ? row.createdAt : PAST;
  const updated = row.updatedAt instanceof Date ? row.updatedAt : created;
  const qualified = table(schema);
  if (id !== SINGLETON) {
    await pool.query(
      `ALTER TABLE ${qualified} DROP CONSTRAINT IF EXISTS ${CHECK}`,
    );
  }
  await pool.query(
    `INSERT INTO ${qualified}
       (id, weekly_threshold, alert_enabled, updated_by, created_at, updated_at, extra)
     VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::jsonb)`,
    [
      id,
      row.weekly_threshold,
      row.alert_enabled,
      row.updated_by ?? null,
      created.toISOString(),
      updated.toISOString(),
      JSON.stringify(extra),
    ],
  );
  if (id !== SINGLETON) {
    await pool.query(
      `ALTER TABLE ${qualified}
         ADD CONSTRAINT ${CHECK} CHECK (id = 'singleton') NOT VALID`,
    );
  }
}

async function stored(
  pool: Pool,
  schema: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await pool.query(
    `SELECT id, weekly_threshold, alert_enabled, updated_by,
            created_at, updated_at, extra
     FROM ${table(schema)}
     ORDER BY row_id`,
  );
  return result.rows.map((row) => {
    const extra =
      row.extra !== null &&
      typeof row.extra === 'object' &&
      !Array.isArray(row.extra)
        ? (row.extra as Record<string, unknown>)
        : {};
    return {
      _id: row.id,
      weekly_threshold: row.weekly_threshold,
      alert_enabled: row.alert_enabled,
      ...(row.updated_by !== null ? { updated_by: row.updated_by } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...extra,
    };
  });
}

function harness(
  prisma: SpecPrismaClient,
  pool: Pool,
  schema: string,
  brokenSchema: string,
) {
  return {
    port: () => new PostgresUntaggedOrderAlertSettingsAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE ${table(schema)}`);
    },
    stored: () => stored(pool, schema),
    store: (row: Record<string, unknown>) => plant(pool, schema, row),
    brokenPort: () =>
      new PostgresUntaggedOrderAlertSettingsAdapter(prisma, brokenSchema),
  };
}

const WRITE: UntaggedOrderAlertSettingsWrite = {
  weekly_threshold: 7,
  alert_enabled: true,
  updated_by: 'admin-1',
};

describePostgres(
  'PostgresUntaggedOrderAlertSettingsAdapter on PostgreSQL (#6416)',
  () => {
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
      await applyMigrationFile(
        pool,
        '0015_untagged_order_alert_settings.sql',
        schema,
      );
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLE} AS
         SELECT 1 / 0 AS row_id, ''::text AS id, 0::float8 AS weekly_threshold,
           false AS alert_enabled, ''::text AS updated_by,
           now() AS created_at, now() AS updated_at, '{}'::jsonb AS extra`,
      );
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await server?.stop();
    });

    it('refuses a schema name that is not lowercase letters, digits and _', () => {
      const client = {} as SpecPrismaClient;
      expect(
        () => new PostgresUntaggedOrderAlertSettingsAdapter(client, 'a"; DROP'),
      ).toThrow(/schema name/);
    });

    it('keeps the singleton CHECK and the unique id', async () => {
      const result = await pool.query<{
        conname: string;
        definition: string;
      }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS definition
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = $1 AND t.relname = $2
           AND c.contype IN ('c', 'u')
         ORDER BY c.conname`,
        [schema, TABLE],
      );
      expect(result.rows).toEqual([
        {
          conname: 'uniq_untagged_order_alert_settings_id',
          definition: 'UNIQUE (id)',
        },
        {
          conname: CHECK,
          definition: "CHECK ((id = 'singleton'::text))",
        },
      ]);
    });

    it('refuses a second id, and the table stays empty', async () => {
      const fence = await server.createSchema('fence');
      await applyMigrationFile(
        pool,
        '0015_untagged_order_alert_settings.sql',
        fence,
      );
      const error = await pool
        .query(
          `INSERT INTO "${fence}".${TABLE}
             (id, weekly_threshold, alert_enabled, created_at, updated_at)
           VALUES ('other-settings', 2, false,
             '2026-11-01T00:00:00.000Z'::timestamptz,
             '2026-11-01T00:00:00.000Z'::timestamptz)`,
        )
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(sqlStateOf(error)).toBe('23514');
      const count = await pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM "${fence}".${TABLE}`,
      );
      expect(count.rows[0]?.n).toBe('0');
    });

    it('serves the id equality from the unique index', async () => {
      const result = await pool.query<{ indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = $1 AND tablename = $2
         ORDER BY indexname`,
        [schema, TABLE],
      );
      expect(result.rows).toEqual([
        {
          indexname: 'uniq_untagged_order_alert_settings_id',
          indexdef: `CREATE UNIQUE INDEX uniq_untagged_order_alert_settings_id ON ${schema}.${TABLE} USING btree (id)`,
        },
        {
          indexname: `${TABLE}_pkey`,
          indexdef: `CREATE UNIQUE INDEX ${TABLE}_pkey ON ${schema}.${TABLE} USING btree (row_id)`,
        },
      ]);
    });

    describeUntaggedOrderAlertSettingsPortContract('PostgreSQL', () =>
      harness(prisma, pool, schema, brokenSchema),
    );

    describe('the singleton, a patch, and the last write', () => {
      const port = () =>
        new PostgresUntaggedOrderAlertSettingsAdapter(prisma, schema);

      beforeEach(async () => {
        await pool.query(`TRUNCATE ${table(schema)}`);
      });

      it('two writes keep one row, and the second write is the one read returns', async () => {
        await port().update(WRITE);
        await port().update({
          weekly_threshold: 9,
          alert_enabled: false,
          updated_by: 'admin-2',
        });
        const rows = await stored(pool, schema);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            _id: SINGLETON,
            weekly_threshold: 9,
            alert_enabled: false,
            updated_by: 'admin-2',
          }),
        );
        await expect(port().read()).resolves.toEqual(
          expect.objectContaining({
            weekly_threshold: 9,
            alert_enabled: false,
          }),
        );
      });

      it('a patch of weekly_threshold leaves alert_enabled, updated_by, created_at and note', async () => {
        await plant(pool, schema, {
          _id: SINGLETON,
          weekly_threshold: 7,
          alert_enabled: true,
          updated_by: 'admin-1',
          note: 'kept',
          createdAt: PAST,
          updatedAt: PAST,
        });
        await port().update({
          weekly_threshold: 9,
          alert_enabled: true,
          updated_by: 'admin-1',
        });
        const [row] = await stored(pool, schema);
        expect(row).toEqual({
          _id: SINGLETON,
          weekly_threshold: 9,
          alert_enabled: true,
          updated_by: 'admin-1',
          note: 'kept',
          createdAt: PAST,
          updatedAt: expect.any(Date),
        });
        const updatedAt = row?.updatedAt;
        expect(updatedAt).toBeInstanceOf(Date);
        expect(
          updatedAt instanceof Date && updatedAt.getTime() > PAST.getTime(),
        ).toBe(true);
      });

      it('an equal updated_at and an earlier updated_at both win', async () => {
        const times = [T1, T1, T0];
        let step = 0;
        const clocked = new PostgresUntaggedOrderAlertSettingsAdapter(
          prisma,
          schema,
          () => times[step++] ?? T0,
        );
        await clocked.update(WRITE);
        await clocked.update({
          weekly_threshold: 8,
          alert_enabled: false,
          updated_by: 'equal',
        });
        const afterEqual = await stored(pool, schema);
        expect(afterEqual).toHaveLength(1);
        expect(afterEqual[0]).toEqual(
          expect.objectContaining({
            weekly_threshold: 8,
            alert_enabled: false,
            updated_by: 'equal',
            updatedAt: T1,
            createdAt: T1,
          }),
        );
        await clocked.update({
          weekly_threshold: 3,
          alert_enabled: true,
          updated_by: 'earlier',
        });
        const afterEarlier = await stored(pool, schema);
        expect(afterEarlier).toHaveLength(1);
        expect(afterEarlier[0]).toEqual(
          expect.objectContaining({
            weekly_threshold: 3,
            alert_enabled: true,
            updated_by: 'earlier',
            updatedAt: T0,
            createdAt: T1,
          }),
        );
      });
    });

    describe('missing-field and scope-widening', () => {
      const port = () =>
        new PostgresUntaggedOrderAlertSettingsAdapter(prisma, schema);

      beforeEach(async () => {
        await pool.query(`TRUNCATE ${table(schema)}`);
      });

      // updated_by may be absent. extra has a default. Every other column the
      // adapter reads is NOT NULL, and a row that lacks it is refused. The
      // singleton stays unread.
      it.each([
        'id',
        'weekly_threshold',
        'alert_enabled',
        'created_at',
        'updated_at',
      ])(
        'refuses a row that lacks %s, and the singleton stays unread',
        async (column) => {
          const columns = [
            'id',
            'weekly_threshold',
            'alert_enabled',
            'created_at',
            'updated_at',
          ];
          const values: Record<string, string> = {
            id: `'singleton'`,
            weekly_threshold: '7',
            alert_enabled: 'true',
            created_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
            updated_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
          };
          const kept = columns.filter((name) => name !== column);
          const error = await pool
            .query(
              `INSERT INTO ${table(schema)} (${kept.join(', ')})
               VALUES (${kept.map((name) => values[name]).join(', ')})`,
            )
            .then(
              () => undefined,
              (caught: unknown) => caught,
            );
          expect(sqlStateOf(error)).toBe('23502');
          await expect(port().read()).resolves.toBeNull();
        },
      );

      it('reads a row whose updated_by was never stored', async () => {
        await pool.query(
          `INSERT INTO ${table(schema)}
             (id, weekly_threshold, alert_enabled, created_at, updated_at)
           VALUES ('singleton', 7, true,
             '2026-11-01T01:02:03.004Z'::timestamptz,
             '2026-11-01T01:02:03.004Z'::timestamptz)`,
        );
        const row = await port().read();
        expect(row).toEqual(
          expect.objectContaining({
            _id: SINGLETON,
            weekly_threshold: 7,
            alert_enabled: true,
          }),
        );
        expect(row).not.toHaveProperty('updated_by');
      });

      // The decoy is stored first. A predicate that was dropped, with
      // `ORDER BY row_id` kept, returns this row. The singleton does not.
      it('read returns the singleton, not the other id stored first', async () => {
        await plant(pool, schema, {
          _id: 'zz-other',
          weekly_threshold: 2,
          alert_enabled: false,
          updated_by: 'decoy',
          createdAt: PAST,
          updatedAt: PAST,
        });
        await plant(pool, schema, {
          _id: SINGLETON,
          weekly_threshold: 7,
          alert_enabled: true,
          updated_by: 'wanted',
          createdAt: T1,
          updatedAt: T1,
        });
        await expect(port().read()).resolves.toEqual(
          expect.objectContaining({
            _id: SINGLETON,
            weekly_threshold: 7,
            updated_by: 'wanted',
          }),
        );
      });

      // A prefix match (`id LIKE 'singleton%'`) returns the longer id stored
      // first. The exact id does not.
      it('read returns the singleton, not the longer id stored first', async () => {
        await plant(pool, schema, {
          _id: 'singleton-extra',
          weekly_threshold: 11,
          alert_enabled: false,
          updated_by: 'prefix',
          createdAt: PAST,
          updatedAt: PAST,
        });
        await plant(pool, schema, {
          _id: SINGLETON,
          weekly_threshold: 7,
          alert_enabled: true,
          updated_by: 'wanted',
          createdAt: T1,
          updatedAt: T1,
        });
        await expect(port().read()).resolves.toEqual(
          expect.objectContaining({
            weekly_threshold: 7,
            updated_by: 'wanted',
          }),
        );
      });

      // Case folding (`lower(id) = 'singleton'`) returns `Singleton`, stored
      // first. COLLATE "C" keeps it distinct.
      it('read returns the singleton, not the other case stored first', async () => {
        await plant(pool, schema, {
          _id: 'Singleton',
          weekly_threshold: 12,
          alert_enabled: false,
          updated_by: 'INVOLVE',
          createdAt: new Date('2026-10-01T00:00:00.000Z'),
          updatedAt: PAST,
        });
        await plant(pool, schema, {
          _id: SINGLETON,
          weekly_threshold: 7,
          alert_enabled: true,
          updated_by: 'wanted',
          createdAt: T1,
          updatedAt: T1,
        });
        await expect(port().read()).resolves.toEqual(
          expect.objectContaining({
            weekly_threshold: 7,
            updated_by: 'wanted',
          }),
        );
        await expect(port().read()).resolves.not.toEqual(
          expect.objectContaining({ updated_by: 'INVOLVE' }),
        );
      });

      it('an update changes the singleton and leaves every decoy row as it was stored', async () => {
        const decoys = [
          {
            _id: 'singleton-extra',
            weekly_threshold: 11,
            alert_enabled: false,
            updated_by: 'involve',
            note: 'prefix',
            createdAt: new Date('2026-10-02T00:00:00.000Z'),
            updatedAt: PAST,
          },
          {
            _id: 'Singleton',
            weekly_threshold: 12,
            alert_enabled: true,
            updated_by: 'INVOLVE',
            note: 'case',
            createdAt: new Date('2026-10-01T00:00:00.000Z'),
            updatedAt: PAST,
          },
          {
            _id: 'other-settings',
            weekly_threshold: 2,
            alert_enabled: false,
            updated_by: 'someone-else',
            note: 'leave-me',
            createdAt: PAST,
            updatedAt: PAST,
          },
        ];
        for (const decoy of decoys) await plant(pool, schema, decoy);
        await plant(pool, schema, {
          _id: SINGLETON,
          weekly_threshold: 7,
          alert_enabled: true,
          updated_by: 'admin-1',
          note: 'kept',
          createdAt: PAST,
          updatedAt: PAST,
        });
        await port().update({
          weekly_threshold: 9,
          alert_enabled: false,
          updated_by: 'admin-2',
        });
        const rows = await stored(pool, schema);
        expect(rows.filter((row) => row._id !== SINGLETON)).toEqual(decoys);
        expect(rows.find((row) => row._id === SINGLETON)).toEqual(
          expect.objectContaining({
            weekly_threshold: 9,
            alert_enabled: false,
            updated_by: 'admin-2',
            note: 'kept',
            createdAt: PAST,
          }),
        );
      });
    });

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let zonePrisma: SpecPrismaClient;
      let database: string;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        zonePool = server.newPool();
        zonePrisma = await prismaOnPool(server.newPool(2));
      });

      afterAll(async () => {
        await zonePrisma?.$disconnect().catch(() => undefined);
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeUntaggedOrderAlertSettingsPortContract(
        `PostgreSQL, ${ZONE}`,
        () => harness(zonePrisma, zonePool, schema, brokenSchema),
      );
    });
  },
);
