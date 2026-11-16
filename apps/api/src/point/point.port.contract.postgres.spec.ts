import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describePointPortContract } from './point.port.contract';
import { PointKeyTakenError, type NewPoint } from './point.port';
import {
  PointPostgresAdapter,
  uniqueViolationName,
  type PointPrisma,
} from './point.postgres.adapter';

/**
 * #6602 Part 4: the Point port on a PostgreSQL 18, running the same contract
 * as the MongoDB adapter, unchanged. The server is the throwaway one the
 * helper starts; without PostgreSQL 18 binaries the spec skips.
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

describePostgres('PointPostgresAdapter on PostgreSQL (#6602)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  let reads: Pool;
  let prisma: PrismaHandle;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(4);
    reads = server.newPool(1);
    // @prisma/adapter-pg types its pool from its own @types/pg (see
    // prisma-client.spec.ts), hence the cast.
    const generated = (await import(
      path.join(API_DIR, 'prisma', 'generated', 'client.ts')
    )) as {
      PrismaClient: new (options: { adapter: unknown }) => PrismaHandle;
    };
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

    it("KNOWN DIFFERENCE: -0 comes back as 0, because the number goes in as its JS text, '0'", async () => {
      const saved = await put(row({ point: -0 }));
      expect(Object.is(saved.point, 0)).toBe(true);
    });

    it('refuses NaN, as Mongoose does, and leaves no row', async () => {
      await expect(put(row({ point: NaN }))).rejects.toThrow();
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
      await expect(nul).rejects.toThrow();
      await expect(nul).rejects.not.toBeInstanceOf(PointKeyTakenError);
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
});

describe('PointPostgresAdapter without a server', () => {
  it('reads the constraint name from each shape a unique violation arrives in', () => {
    // A driver error converted by @prisma/adapter-pg (its source builds
    // `constraint: { index }` from the pg error's `constraint`), as Prisma
    // puts it at meta.driverAdapterError of a P2010.
    const real = Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: {
            originalCode: '23505',
            kind: 'UniqueConstraintViolation',
            constraint: { index: 'uniq_point_idempotency_key' },
          },
        },
      },
    });
    expect(uniqueViolationName(real)).toBe('uniq_point_idempotency_key');
    expect(
      uniqueViolationName(
        Object.assign(new Error('x'), {
          constraint: 'uniq_point_idempotency_key',
        }),
      ),
    ).toBe('uniq_point_idempotency_key');
    expect(
      uniqueViolationName(
        new Error(
          'a statement failed: 23505 (class 23), constraint uniq_point_idempotency_key',
        ),
      ),
    ).toBe('uniq_point_idempotency_key');
  });

  it("gives no name for an error that names none, so it is not taken as this table's duplicate", () => {
    expect(uniqueViolationName(new Error('boom'))).toBeUndefined();
    expect(uniqueViolationName(undefined)).toBeUndefined();
    expect(
      uniqueViolationName('constraint uniq_point_idempotency_key'),
    ).toBeUndefined();
    const fields = {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          cause: { constraint: { fields: ['user_id', 'day_key'] } },
        },
      },
    };
    expect(uniqueViolationName(fields)).toBeUndefined();
  });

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
