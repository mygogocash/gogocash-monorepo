import { Types } from 'mongoose';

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

import { PostgresTrackingTestOrdersAdapter } from './tracking-test-orders.postgres.adapter';
import type { TrackingTestOrderResultUpdate } from './tracking-test-orders.port';
import { describeTrackingTestOrdersPortContract } from './tracking-test-orders.port.contract';

/**
 * #6417 Part 4a: the admin test-order log's port on PostgreSQL 19, running
 * the same contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the spec skips. Under
 * `GOGOCASH_TEST_PG=1` a missing server fails the file instead of skipping.
 *
 * Times are read with `to_char(... AT TIME ZONE 'UTC', ...)` and `new Date`.
 * A zone-less `timestamptz AT TIME ZONE 'UTC'` through node-pg becomes a
 * Date in the process zone, so the instant is wrong outside UTC.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[tracking-test-orders postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'tracking_test_orders';
const ZONE = 'America/New_York';
const UTC_TEXT = `to_char(tested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const RESULT_AT = `to_char(result_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const COLUMNS = [
  'id',
  'tested_at',
  'platform',
  'app_version',
  'device',
  'shop_name',
  'offer_id',
  'order_number',
  'result',
  'conversion_id',
  'note',
  'recorded_by_id',
  'recorded_by_label',
  'result_updated_at',
  'result_updated_by_id',
  'result_updated_by_label',
  'created_at',
  'updated_at',
] as const;

function iso(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function hexId(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value);
}

async function insertRow(pool: Pool, schema: string, row: Row): Promise<void> {
  const values = [
    hexId(row._id),
    iso(row.tested_at),
    row.platform ?? null,
    row.app_version ?? null,
    row.device ?? null,
    row.shop_name ?? null,
    row.offer_id ?? null,
    row.order_number ?? null,
    row.result ?? null,
    row.conversion_id ?? null,
    row.note ?? null,
    row.recorded_by_id ?? null,
    row.recorded_by_label ?? null,
    iso(row.result_updated_at),
    row.result_updated_by_id ?? null,
    row.result_updated_by_label ?? null,
    iso(row.createdAt),
    iso(row.updatedAt),
  ];
  const casts = values.map((_, index) => {
    const n = index + 1;
    if (n === 2 || n === 14 || n === 17 || n === 18)
      return `$${n}::timestamptz`;
    return `$${n}`;
  });
  await pool.query(
    `INSERT INTO "${schema}".${TABLE} (${COLUMNS.join(', ')})
     VALUES (${casts.join(', ')})`,
    values,
  );
}

function harness(
  prisma: SpecPrismaClient,
  pool: Pool,
  schema: string,
  brokenSchema: string,
) {
  return {
    port: () => new PostgresTrackingTestOrdersAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: async () => {
      const result = await pool.query(
        `SELECT id,
                ${UTC_TEXT} AS tested_at,
                platform, app_version, device, shop_name, offer_id,
                order_number, result, conversion_id, note,
                recorded_by_id, recorded_by_label,
                ${RESULT_AT} AS result_updated_at,
                result_updated_by_id, result_updated_by_label,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
         FROM "${schema}".${TABLE}
         ORDER BY id`,
      );
      return result.rows.map(storedRow);
    },
    store: async (...rows: Row[]) => {
      for (const row of rows) await insertRow(pool, schema, row);
    },
    brokenPort: () =>
      new PostgresTrackingTestOrdersAdapter(prisma, brokenSchema),
  };
}

function storedRow(row: Record<string, unknown>): Row {
  const out: Row = {
    _id: new Types.ObjectId(String(row.id)),
    tested_at: new Date(String(row.tested_at)),
    platform: row.platform,
    app_version: row.app_version,
    shop_name: row.shop_name,
    result: row.result,
    recorded_by_id: row.recorded_by_id,
    recorded_by_label: row.recorded_by_label,
  };
  const optional: Array<[string, string]> = [
    ['device', 'device'],
    ['offer_id', 'offer_id'],
    ['order_number', 'order_number'],
    ['conversion_id', 'conversion_id'],
    ['note', 'note'],
    ['result_updated_by_id', 'result_updated_by_id'],
    ['result_updated_by_label', 'result_updated_by_label'],
  ];
  for (const [column, key] of optional) {
    if (row[column] !== null && row[column] !== undefined)
      out[key] = row[column];
  }
  if (row.result_updated_at !== null) {
    out.result_updated_at = new Date(String(row.result_updated_at));
  }
  if (row.created_at !== null) out.createdAt = new Date(String(row.created_at));
  if (row.updated_at !== null) out.updatedAt = new Date(String(row.updated_at));
  return out;
}

const CHANGE: TrackingTestOrderResultUpdate = {
  result: 'not_tracked',
  updatedAt: new Date('2026-11-15T05:00:00.000Z'),
  updatedById: 'admin-3',
  updatedByLabel: 'Ops Three',
};

function seed(id: string, overrides: Row = {}): Row {
  return {
    _id: id,
    tested_at: new Date('2026-11-12T03:00:00.000Z'),
    platform: 'android',
    app_version: '1.0.13',
    shop_name: 'Synthetic Shop',
    result: 'waiting',
    recorded_by_id: 'admin-1',
    recorded_by_label: 'Ops One',
    ...overrides,
  };
}

describePostgres(
  'PostgresTrackingTestOrdersAdapter on PostgreSQL (#6417)',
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
      await applyMigrationFile(pool, '0010_tracking_test_orders.sql', schema);
      // Every read evaluates 1/0. A view like this takes no insert or update.
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLE} AS
         SELECT (1/0)::text AS id,
                (now() + (1/0) * interval '1 millisecond') AS tested_at,
                ''::text AS platform, ''::text AS app_version, ''::text AS device,
                ''::text AS shop_name, 0::float8 AS offer_id, ''::text AS order_number,
                ''::text AS result, ''::text AS conversion_id, ''::text AS note,
                ''::text AS recorded_by_id, ''::text AS recorded_by_label,
                now() AS result_updated_at, ''::text AS result_updated_by_id,
                ''::text AS result_updated_by_label, now() AS created_at,
                now() AS updated_at`,
      );
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
      await server?.stop();
    });

    describeTrackingTestOrdersPortContract('PostgreSQL', () =>
      harness(prisma, pool, schema, brokenSchema),
    );

    it('refuses a schema name that is not lowercase letters, digits and _', () => {
      const client = {} as SpecPrismaClient;
      expect(
        () => new PostgresTrackingTestOrdersAdapter(client, 'a"; DROP'),
      ).toThrow(/schema name/);
    });

    it('keeps id as the only unique key', async () => {
      const result = await pool.query(
        `SELECT c.contype, pg_get_constraintdef(c.oid) AS definition
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = $1 AND t.relname = $2
           AND c.contype IN ('p', 'u')
         ORDER BY c.contype`,
        [schema, TABLE],
      );
      expect(result.rows).toEqual([
        { contype: 'p', definition: 'PRIMARY KEY (id)' },
      ]);
    });

    describe('missing-field and scope-widening', () => {
      const port = () => new PostgresTrackingTestOrdersAdapter(prisma, schema);

      beforeEach(async () => {
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      });

      it.each([
        'tested_at',
        'platform',
        'app_version',
        'shop_name',
        'result',
        'recorded_by_id',
        'recorded_by_label',
      ])(
        'refuses a row that lacks %s, and the log stays empty',
        async (column) => {
          const present = COLUMNS.filter((name) => name !== column);
          const literals: Record<string, string> = {
            id: `'65a100000000000000000001'`,
            tested_at: `'2026-11-12T03:00:00.000Z'::timestamptz`,
            platform: `'android'`,
            app_version: `'1.0.13'`,
            device: `NULL`,
            shop_name: `'Synthetic Shop'`,
            offer_id: `NULL`,
            order_number: `NULL`,
            result: `'waiting'`,
            conversion_id: `NULL`,
            note: `NULL`,
            recorded_by_id: `'admin-1'`,
            recorded_by_label: `'Ops One'`,
            result_updated_at: `NULL`,
            result_updated_by_id: `NULL`,
            result_updated_by_label: `NULL`,
            created_at: `NULL`,
            updated_at: `NULL`,
          };
          const error = await pool
            .query(
              `INSERT INTO "${schema}".${TABLE} (${present.join(', ')})
             VALUES (${present.map((name) => literals[name]).join(', ')})`,
            )
            .then(
              () => undefined,
              (caught: unknown) => caught,
            );
          expect(sqlStateOf(error)).toBe('23502');
          await expect(port().list(10)).resolves.toEqual([]);
        },
      );

      it('updateResult changes the exact id, and the decoy stored first stays', async () => {
        const decoy = seed('65a100000000000000000001', {
          tested_at: new Date('2026-01-02T00:00:00.000Z'),
          shop_name: 'synthetic shop',
          platform: 'ios',
        });
        const target = seed('65a100000000000000000010', {
          shop_name: 'Synthetic Shop',
        });
        await insertRow(pool, schema, decoy);
        await insertRow(pool, schema, target);
        await port().updateResult('65a100000000000000000010', CHANGE);
        const rows = await pool.query<{
          id: string;
          result: string;
          shop_name: string;
        }>(
          `SELECT id, result, shop_name FROM "${schema}".${TABLE} ORDER BY id`,
        );
        expect(rows.rows).toEqual([
          {
            id: '65a100000000000000000001',
            result: 'waiting',
            shop_name: 'synthetic shop',
          },
          {
            id: '65a100000000000000000010',
            result: 'not_tracked',
            shop_name: 'Synthetic Shop',
          },
        ]);
      });

      it('a prefix of the id does not match the neighbour stored beside it', async () => {
        await insertRow(pool, schema, seed('65a100000000000000000010'));
        await insertRow(
          pool,
          schema,
          seed('65a100000000000000000011', { shop_name: 'synthetic shop' }),
        );
        await port().updateResult('65a100000000000000000010', {
          ...CHANGE,
          result: 'tracked',
        });
        const rows = await pool.query<{ id: string; result: string }>(
          `SELECT id, result FROM "${schema}".${TABLE} ORDER BY id`,
        );
        expect(rows.rows).toEqual([
          { id: '65a100000000000000000010', result: 'tracked' },
          { id: '65a100000000000000000011', result: 'waiting' },
        ]);
      });

      it('an id that differs only by case is a different row', async () => {
        await insertRow(pool, schema, seed('65a1000000000000000000aa'));
        await insertRow(
          pool,
          schema,
          seed('65A1000000000000000000AA', { shop_name: 'synthetic shop' }),
        );
        await port().updateResult('65A1000000000000000000AA', {
          ...CHANGE,
          result: 'tracked',
        });
        const rows = await pool.query<{ id: string; result: string }>(
          `SELECT id, result FROM "${schema}".${TABLE} ORDER BY id`,
        );
        expect(rows.rows).toEqual([
          { id: '65A1000000000000000000AA', result: 'waiting' },
          { id: '65a1000000000000000000aa', result: 'tracked' },
        ]);
      });

      it('refuses a note longer than the schema allows, and keeps the row', async () => {
        await insertRow(pool, schema, seed('65a100000000000000000001'));
        await expect(
          port().updateResult('65a100000000000000000001', {
            ...CHANGE,
            result: 'tracked',
            note: 'x'.repeat(501),
          }),
        ).rejects.toThrow(/note/);
        const rows = await pool.query<{ result: string; note: string | null }>(
          `SELECT result, note FROM "${schema}".${TABLE}`,
        );
        expect(rows.rows).toEqual([{ result: 'waiting', note: null }]);
      });

      it('refuses a row with no shop name, and stores nothing', async () => {
        const { shop_name: _shop, ...doc } = seed('65a100000000000000000001');
        await expect(port().record(doc)).rejects.toThrow(/shop_name/);
        const count = await pool.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM "${schema}".${TABLE}`,
        );
        expect(count.rows[0].n).toBe('0');
      });

      it('an equal result time and an earlier result time both replace the stored result', async () => {
        const late = new Date('2026-11-20T08:00:00.000Z');
        const early = new Date('2026-11-01T08:00:00.000Z');
        await insertRow(
          pool,
          schema,
          seed('65a100000000000000000010', {
            result: 'waiting',
            result_updated_at: late,
          }),
        );
        await insertRow(
          pool,
          schema,
          seed('65a100000000000000000001', { shop_name: 'synthetic shop' }),
        );
        await port().updateResult('65a100000000000000000010', {
          ...CHANGE,
          result: 'tracked',
          updatedAt: late,
        });
        await port().updateResult('65a100000000000000000010', {
          ...CHANGE,
          result: 'not_tracked',
          updatedAt: late,
        });
        await port().updateResult('65a100000000000000000010', {
          ...CHANGE,
          result: 'waiting',
          updatedAt: early,
        });
        const rows = await pool.query<{
          id: string;
          result: string;
          result_at: string | null;
        }>(
          `SELECT id, result, ${RESULT_AT} AS result_at
           FROM "${schema}".${TABLE}
           ORDER BY id`,
        );
        expect(rows.rows).toEqual([
          {
            id: '65a100000000000000000001',
            result: 'waiting',
            result_at: null,
          },
          {
            id: '65a100000000000000000010',
            result: 'waiting',
            result_at: '2026-11-01T08:00:00.000Z',
          },
        ]);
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

      describeTrackingTestOrdersPortContract(`PostgreSQL, ${ZONE}`, () =>
        harness(zonePrisma, zonePool, schema, brokenSchema),
      );
    });
  },
);
