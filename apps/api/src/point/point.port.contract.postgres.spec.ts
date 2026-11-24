import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { raw, sqltag as sql } from '@prisma/client/runtime/client';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { generatePrismaClient } from 'src/data-access/postgres/generate-prisma-client';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  SESSION_TIME_ZONES,
  withSessionTimeZone,
} from 'src/test-support/session-time-zone';

import { describePointPortContract } from './point.port.contract';
import { PointKeyTakenError, type NewPoint } from './point.port';
import {
  PointPostgresAdapter,
  type PointPrisma,
} from './point.postgres.adapter';

/**
 * #6602 Part 4: the Point port on a PostgreSQL 19, running the same contract
 * as the MongoDB adapter, unchanged. The server is the throwaway one the
 * helper starts; without PostgreSQL 19 binaries the spec skips.
 */
const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[point postgres spec] skipped: ${skipReason}`);
}

const MIGRATION = '0003_points.sql';
const TABLE = 'points';
const API_DIR = path.resolve(__dirname, '../..');

/** The generated client is loaded at run time, as the base branch's specs do. */
interface PrismaHandle extends PointPrisma {
  $disconnect(): Promise<void>;
}

/**
 * Runs one migration file in one transaction with the tables created in
 * `schema` (the transaction's `search_path`, `set_config(..., true)`).
 */
async function applyMigration(
  pool: Pool,
  file: string,
  schema: string,
): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('bad schema name');
  const text = readFileSync(
    path.join(__dirname, '../data-access/postgres/migrations', file),
    'utf8',
  );
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    await client.query(text);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * What the server said, as Prisma's wrapped driver error carries it. The
 * SQLSTATE is read the way the transaction adapter reads it. A CHECK
 * violation has no constraint field on the error (only a unique violation
 * does, see `uniqueViolationName`): the constraint name is in the redacted
 * driver message, which keeps it on purpose (`redacted-driver-error.ts`).
 */
function driverMessageOf(error: unknown): string | undefined {
  const message = (
    error as {
      meta?: { driverAdapterError?: { cause?: { message?: unknown } } };
    }
  )?.meta?.driverAdapterError?.cause?.message;
  return typeof message === 'string' ? message : undefined;
}

describePostgres('PointPostgresAdapter on PostgreSQL (#6602)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let reads: Pool;
  let prisma: PrismaHandle;
  let PrismaClientCtor: new (options: { adapter: unknown }) => PrismaHandle;

  beforeAll(async () => {
    generatePrismaClient();
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(4);
    reads = server.newPool(1);
    // @prisma/adapter-pg types its pool from its own @types/pg (see
    // prisma-client.spec.ts), hence the cast.
    const generated = (await import(
      path.join(API_DIR, 'node_modules', '.generated', 'prisma', 'client.ts')
    )) as {
      PrismaClient: new (options: { adapter: unknown }) => PrismaHandle;
    };
    PrismaClientCtor = generated.PrismaClient;
    prisma = new generated.PrismaClient({
      adapter: new PrismaPg(server.newPool(4) as never),
    });
    await applyMigration(server.newPool(1), MIGRATION, schema);
    // A view every read of which fails (division by zero) and which takes no
    // write (a view like this is not updatable).
    await reads.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS SELECT 1 / 0 AS id, ''::text AS idempotency_key`,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  const port = () => new PointPostgresAdapter(prisma, schema);
  const transactions = () => new PostgresTransactionAdapter(pool);
  const asId = (id: unknown, kind: unknown) =>
    kind === 'objectid' ? new Types.ObjectId(String(id)) : id;

  describePointPortContract('PostgreSQL', () => ({
    port,
    transactions,
    reset: async () => {
      await reads.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    // Read with plain SQL, not through the adapter under test. A column with
    // no value is a field that is not stored, and an id is an ObjectId or a
    // string by its kind, as MongoDB stores it.
    stored: async () => {
      const result = await reads.query(
        `SELECT user_id, user_id_kind, referral_id, referral_id_kind,
           conversion_id, point, type, action, idempotency_key
         FROM "${schema}".${TABLE} ORDER BY id`,
      );
      return (result.rows as Array<Record<string, unknown>>).map((row) => {
        const {
          user_id_kind: userKind,
          referral_id_kind: referralKind,
          ...rest
        } = row;
        return Object.fromEntries(
          Object.entries({
            ...rest,
            user_id: asId(row.user_id, userKind),
            referral_id: asId(row.referral_id, referralKind),
          }).filter(([, value]) => value !== null),
        );
      });
    },
    storeRaw: async (row) => {
      const kindOf = (value: unknown) =>
        typeof value === 'string' ? 'string' : 'objectid';
      const text = (value: unknown) =>
        value === undefined || value === null ? null : String(value);
      await reads.query(
        `INSERT INTO "${schema}".${TABLE}
           (id, user_id, user_id_kind, referral_id, referral_id_kind,
            conversion_id, point, type, action, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          new Types.ObjectId().toHexString(),
          text(row.user_id),
          kindOf(row.user_id),
          text(row.referral_id),
          row.referral_id == null ? null : kindOf(row.referral_id),
          row.conversion_id ?? null,
          row.point,
          row.type,
          row.action,
          row.idempotency_key ?? null,
        ],
      );
    },
    brokenPort: () => new PointPostgresAdapter(prisma, brokenSchema),
    transientError: () =>
      Object.assign(new Error('planned transient failure'), { code: '40001' }),
  }));

  describe('what the table keeps', () => {
    beforeEach(async () => {
      await reads.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    const row = (overrides: Partial<NewPoint> = {}): NewPoint => ({
      user_id: new Types.ObjectId(),
      point: 10,
      type: 'add',
      action: 'purchase',
      idempotency_key: 'key-a',
      ...overrides,
    });
    const put = (r: NewPoint) =>
      transactions().run((tx) => port().insert(r, tx));

    it('keeps the partial unique key index as MongoDB has it, in the C collation', async () => {
      const index = await reads.query(
        `SELECT indisunique, pg_get_expr(indpred, indrelid) AS predicate,
           (SELECT collname FROM pg_collation WHERE oid = indcollation[0]) AS collation
         FROM pg_index
         WHERE indexrelid = to_regclass('"${schema}".uniq_point_idempotency_key')`,
      );
      expect(index.rows).toEqual([
        {
          indisunique: true,
          predicate: "(idempotency_key > ''::text)",
          collation: 'C',
        },
      ]);
    });

    it('keeps the per-member index on the id, its kind and the type, not unique', async () => {
      // MongoDB tells an ObjectId from a string of the same 24 characters. The
      // table holds both as the same text and tells them apart by
      // user_id_kind, so a per-member read names the kind and the index
      // carries it. A query plan is not stable enough to assert: the key
      // columns, in order, are.
      const index = await reads.query(
        `SELECT i.indisunique,
                ARRAY(SELECT a.attname::text
                      FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                      JOIN pg_attribute a
                        ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                      ORDER BY k.ord) AS columns
         FROM pg_index i
         WHERE i.indexrelid = to_regclass('"${schema}".point_user_type_v1')`,
      );
      expect(index.rows).toEqual([
        { indisunique: false, columns: ['user_id', 'user_id_kind', 'type'] },
      ]);
    });

    it('returns an amount as a JS number, whole, fractional, negative, large and infinite', async () => {
      const amounts = [
        0,
        7,
        -7,
        1.5,
        0.1 + 0.2,
        2 ** 40,
        2 ** 53,
        1e300,
        5e-324,
        Number.MAX_VALUE,
        Infinity,
        -Infinity,
      ];
      for (const [i, point] of amounts.entries()) {
        const saved = await put(row({ point, idempotency_key: `k${i}` }));
        expect(typeof saved.point).toBe('number');
        expect(Object.is(saved.point, point)).toBe(true);
        const found = await port().findByKey(`k${i}`);
        expect(Object.is(found?.point, point)).toBe(true);
      }
    });

    it('hands amounts out as the shortest exact text, which a session that lowers extra_float_digits would round (the 0003 comment)', async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const text = async () =>
          (
            await client.query(
              `SELECT (0.1::float8 + 0.2::float8)::text AS sum`,
            )
          ).rows[0].sum;
        expect(await text()).toBe('0.30000000000000004');
        await client.query('SET LOCAL extra_float_digits = 0');
        expect(await text()).toBe('0.3');
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    });

    it('returns conversion_id as a JS number, exactly', async () => {
      for (const [i, conversion_id] of [0.1 + 0.2, 5e-324, 4242].entries()) {
        const saved = await put(
          row({ conversion_id, idempotency_key: `c${i}` }),
        );
        expect(Object.is(saved.conversion_id, conversion_id)).toBe(true);
        const found = await port().findByKey(`c${i}`);
        expect(Object.is(found?.conversion_id, conversion_id)).toBe(true);
      }
    });

    it("KNOWN DIFFERENCE: -0 comes back as 0, because the adapter binds the number as its JS text, and String(-0) is '0'", async () => {
      const saved = await put(row({ point: -0 }));
      expect(Object.is(saved.point, 0)).toBe(true);
      // What is stored is 0 too, so the adapter loses the sign on the way in,
      // not the read. The column itself keeps a negative zero.
      const stored = await reads.query(
        `SELECT point::text AS point,
                '-0'::float8::text AS column_keeps_it
         FROM "${schema}".${TABLE}`,
      );
      expect(stored.rows).toEqual([{ point: '0', column_keeps_it: '-0' }]);
    });

    it('refuses NaN with the CHECK point_point_not_nan (23514), as Mongoose refuses it, and leaves no row', async () => {
      // The adapter binds NaN as the text 'NaN' with a `::float8` cast, so it
      // reaches the table's CHECK. It is neither a NOT NULL violation (23502)
      // nor a cast error (22P02).
      const refused = await put(row({ point: NaN })).catch((e: unknown) => e);
      expect(sqlStateOf(refused)).toBe('23514');
      expect(driverMessageOf(refused)).toContain(
        'constraint point_point_not_nan',
      );
      const count = await reads.query(
        `SELECT count(*) FROM "${schema}".${TABLE}`,
      );
      expect(count.rows).toEqual([{ count: '0' }]);
    });

    it('keeps an optional referral_id and conversion_id, and leaves an unset one out', async () => {
      const referral = new Types.ObjectId();
      const full = await put(
        row({
          referral_id: referral,
          conversion_id: 4242,
          idempotency_key: 'f',
        }),
      );
      expect(full.referral_id).toEqual(referral);
      expect(full.conversion_id).toBe(4242);
      const bare = await put(row({ idempotency_key: 'b' }));
      expect(Object.keys(bare).sort()).toEqual(
        [
          '_id',
          'action',
          'createdAt',
          'idempotency_key',
          'point',
          'type',
          'updatedAt',
          'user_id',
        ].sort(),
      );
      const asString = await put(
        row({
          referral_id: 'not-an-object-id' as unknown as Types.ObjectId,
          idempotency_key: 's',
        }),
      );
      expect(asString.referral_id as unknown).toBe('not-an-object-id');
    });

    it('stamps createdAt and updatedAt from one clock reading', async () => {
      const saved = await put(row());
      expect(saved.createdAt).toBeInstanceOf(Date);
      expect(saved.updatedAt).toEqual(saved.createdAt);
    });

    it('refuses an id that is neither an ObjectId nor a string, and a key with a NUL character', async () => {
      await expect(
        put(row({ user_id: 5 as unknown as Types.ObjectId })),
      ).rejects.toBeInstanceOf(TypeError);
      const nul = put(row({ idempotency_key: 'a\u0000b' }));
      // 22021, character_not_in_repertoire: the server refuses the NUL byte.
      const refused = await nul.catch((e: unknown) => e);
      expect(sqlStateOf(refused)).toBe('22021');
      expect(refused).not.toBeInstanceOf(PointKeyTakenError);
    });

    it('lets rows with no key or an empty key coexist, outside the partial index', async () => {
      for (const key of [null, null, '', '']) {
        await reads.query(
          `INSERT INTO "${schema}".${TABLE}
             (id, user_id, user_id_kind, point, type, action, idempotency_key)
           VALUES ($1, $2, 'objectid', 1, 'add', 'signup', $3)`,
          [
            new Types.ObjectId().toHexString(),
            new Types.ObjectId().toHexString(),
            key,
          ],
        );
      }
      const count = await reads.query(
        `SELECT count(*) FROM "${schema}".${TABLE}`,
      );
      expect(count.rows).toEqual([{ count: '4' }]);
    });
  });

  describe('stored instants, independent of the session time zone', () => {
    const FIXED = '2026-11-01T05:00:00.123Z';
    const FIXED_MS = Date.parse(FIXED);

    beforeEach(async () => {
      await reads.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    /**
     * Runs `run` with an adapter whose connections (the Prisma client's and
     * the transaction adapter's) start in `zone`, checked with `SHOW`.
     */
    async function onZone(
      zone: string,
      run: (ctx: {
        adapter: PointPostgresAdapter;
        transactions: PostgresTransactionAdapter;
      }) => Promise<void>,
    ): Promise<void> {
      await withSessionTimeZone(zone, async () => {
        const txPool = server.newPool(1);
        const client = new PrismaClientCtor({
          adapter: new PrismaPg(server.newPool(1) as never),
        });
        try {
          const shown = await txPool.query('SHOW TimeZone');
          expect(shown.rows).toEqual([{ TimeZone: zone }]);
          expect(await client.$queryRaw(sql`SHOW TimeZone`)).toEqual([
            { TimeZone: zone },
          ]);
          await run({
            adapter: new PointPostgresAdapter(client, schema),
            transactions: new PostgresTransactionAdapter(txPool),
          });
        } finally {
          await client.$disconnect().catch(() => undefined);
          await txPool.end().catch(() => undefined);
        }
      });
    }

    /** Writes a row through `pg` with the instants as explicit timestamptz literals. */
    const storeAt = (key: string, created: string, updated: string) =>
      reads.query(
        `INSERT INTO "${schema}".${TABLE}
           (id, user_id, user_id_kind, point, type, action, idempotency_key,
            created_at, updated_at)
         VALUES ($1, $2, 'objectid', 1, 'add', 'signup', $3,
                 $4::timestamptz, $5::timestamptz)`,
        [
          new Types.ObjectId().toHexString(),
          new Types.ObjectId().toHexString(),
          key,
          created,
          updated,
        ],
      );

    it.each(SESSION_TIME_ZONES)(
      'stores the instant the adapter stamps in created_at and updated_at, whatever the session zone (%s)',
      async (zone) => {
        await onZone(zone, async ({ adapter, transactions }) => {
          const before = Date.now();
          const saved = await transactions.run((tx) =>
            adapter.insert(
              {
                user_id: new Types.ObjectId(),
                point: 10,
                type: 'add',
                action: 'purchase',
                idempotency_key: `tz-${zone}`,
              },
              tx,
            ),
          );
          const after = Date.now();
          // Read independently of the adapter, as epoch milliseconds.
          const result = await reads.query(
            `SELECT floor(extract(epoch from created_at) * 1000)::float8 AS created,
                    floor(extract(epoch from updated_at) * 1000)::float8 AS updated
             FROM "${schema}".${TABLE} WHERE idempotency_key = $1`,
            [`tz-${zone}`],
          );
          const { created, updated } = (
            result.rows as Array<{ created: number; updated: number }>
          )[0];
          expect(typeof created).toBe('number');
          expect(created).toBeGreaterThanOrEqual(before);
          expect(created).toBeLessThanOrEqual(after);
          expect(updated).toBe(created);
          // And what the adapter returned and reads back is the same instant.
          expect(saved.createdAt?.getTime()).toBe(created);
          expect(saved.updatedAt?.getTime()).toBe(created);
          const found = await adapter.findByKey(`tz-${zone}`);
          expect(found?.createdAt?.getTime()).toBe(created);
          expect(found?.updatedAt?.getTime()).toBe(created);
        });
      },
    );

    it.each(SESSION_TIME_ZONES)(
      'reads an instant written through pg as an explicit timestamptz literal exactly, whatever the session zone (%s)',
      async (zone) => {
        await onZone(zone, async ({ adapter }) => {
          await storeAt('utc', FIXED.replace('Z', '+00'), FIXED);
          // The same instant written with another offset.
          await storeAt(
            'bkk',
            '2026-11-01 12:00:00.123+07',
            '2026-10-31 19:00:00.123-10',
          );
          for (const key of ['utc', 'bkk']) {
            const found = await adapter.findByKey(key);
            expect(found?.createdAt?.getTime()).toBe(FIXED_MS);
            expect(found?.updatedAt?.getTime()).toBe(FIXED_MS);
          }
        });
      },
    );

    it.each(SESSION_TIME_ZONES)(
      'floors a microsecond instant to the millisecond on read (%s)',
      async (zone) => {
        await onZone(zone, async ({ adapter }) => {
          await storeAt(
            'micro',
            '2026-11-01T05:00:00.123999+00',
            '2026-11-01T05:00:00.123999+00',
          );
          const found = await adapter.findByKey('micro');
          // KNOWN DIFFERENCE from `timestamptz` (microseconds): a JS Date has
          // milliseconds, and the driver drops the rest (floor, not round).
          expect(found?.createdAt?.getTime()).toBe(FIXED_MS);
          expect(found?.updatedAt?.getTime()).toBe(FIXED_MS);
        });
      },
    );
  });

  describe('a real unique violation', () => {
    it("reaches the adapter as the driver's own error, with the index at meta.driverAdapterError, and is this table's duplicate", async () => {
      await reads.query(`TRUNCATE "${schema}".${TABLE}`);
      const insertRow = () =>
        prisma.$queryRaw(
          sql`INSERT INTO ${raw(`"${schema}".${TABLE}`)}
                (id, user_id, user_id_kind, point, type, action, idempotency_key)
              VALUES (${new Types.ObjectId().toHexString()}, 'u', 'string',
                      1, 'add', 'signup', 'same-key')`,
        );
      await insertRow();
      const error = await insertRow().then(
        () => undefined,
        (e: unknown) => e,
      );
      // Shape 1, not the bare `constraint` field of the second shape.
      expect(
        (
          error as {
            meta?: {
              driverAdapterError?: {
                cause?: { constraint?: { index?: string } };
              };
            };
          }
        ).meta?.driverAdapterError?.cause?.constraint?.index,
      ).toBe('uniq_point_idempotency_key');
      expect(uniqueViolationName(error)).toBe('uniq_point_idempotency_key');
    });
  });
});

describe('PointPostgresAdapter without a server', () => {
  it('refuses a schema name that is not a plain lowercase identifier', () => {
    const client = {} as never;
    for (const bad of ['', 'A', 'a"b', 'a; DROP TABLE x', '1a', 'a b']) {
      expect(() => new PointPostgresAdapter(client, bad)).toThrow(
        /schema name/,
      );
    }
    expect(
      () => new PointPostgresAdapter(client, 'app_chrome_test_ab12_main'),
    ).not.toThrow();
  });
});
