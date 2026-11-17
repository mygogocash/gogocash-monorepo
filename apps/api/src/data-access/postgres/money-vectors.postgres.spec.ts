import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { raw, sqltag as sql } from '@prisma/client/runtime/client';
import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { generatePrismaClient } from './generate-prisma-client';
import {
  applyAllMigrations,
  insertRow,
  MONEY_CORE_TABLES,
  NEW_ROW,
  type MoneyCoreTable,
} from './money-core.testing';

/**
 * #6409 (Neon S2.2), D11 rule 1 (docs/migration/money-rule.md): each stored
 * amount is copied as the exact decimal it prints as, nothing rounded or cut.
 *
 * Every vector of packages/contracts/src/money-vectors.json goes into every
 * amount column of the money core and comes back as the same text, through
 * the client the adapters will use (Prisma 7 over @prisma/adapter-pg, raw
 * SQL, read as `::text`: Prisma's Decimal drops the scale). The catalog check
 * below also names every amount column and its type, because the vectors are
 * all values a JavaScript double prints: most of them would also survive a
 * `double precision` column, so only the type check sees that mistake for
 * certain.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[money vectors] skipped: ${skipReason}`);
}

/**
 * The exact-decimal columns: every amount, fee, cap, rate and percent of the
 * money core, and the credit score. Each is a Mongoose Number (a
 * Decimal128 for payout_records.amount). A new one must be added here, or
 * the catalog test below fails.
 */
const EXACT_COLUMNS: Record<MoneyCoreTable, readonly string[]> = {
  users: ['credit_score'],
  user_mycashback_links: [],
  conversions: [
    'catalog_max_cap',
    'upsize_max_cap_snapshot',
    'terms_fee_percent',
    'terms_max_cap',
    'terms_member_rate',
    'locked_cashback',
    'locked_payout',
    'sale_amount',
    'payout',
    'base_payout',
    'bonus_payout',
    'original_sale_amount',
    'original_payout',
    'original_base_payout',
    'original_bonus_payout',
    'ingest_fx_rate',
    'referral_bonus_dispatch_percent',
    'legacy_point_amount',
  ],
  withdraws: [
    'amount_total',
    'amount_net',
    'percent_fee',
    'mycashback_companion_amount',
    'rate',
    'withdraw_fee_base',
    'withdraw_fee_discount',
    'withdraw_fee_final',
    'gogopass_fee_waiver',
  ],
  wallet_adjustments: ['amount'],
  payout_records: ['amount'],
  withdraw_methods: [],
  scheduled_rewards: ['amount_minor'],
  reward_key_refusals: [],
  reward_key_releases: [],
  withdraw_fee_coupons: ['discount_value', 'min_withdraw_amount'],
  withdraw_fee_coupon_redemptions: ['base_fee', 'discount_amount', 'final_fee'],
  gogopass_benefit_redemptions: ['base_fee', 'discount_amount', 'final_fee'],
};

const EXACT_TYPE = 'exact_decimal';

interface Vector {
  input: string;
}
interface VectorFile {
  groups: Array<{ name: string; vectors: Vector[] }>;
}

const VECTOR_FILE = path.resolve(
  __dirname,
  '../../../../../packages/contracts/src/money-vectors.json',
);
const VECTORS = (
  JSON.parse(readFileSync(VECTOR_FILE, 'utf8')) as VectorFile
).groups.flatMap((group) =>
  group.vectors.map((vector) => ({ group: group.name, input: vector.input })),
);

/** The generated client is loaded at run time, as the other Prisma specs do. */
interface PrismaHandle {
  $queryRaw<T>(query: unknown): Promise<T>;
  $disconnect(): Promise<void>;
}

const API_DIR = path.resolve(__dirname, '../../..');

const AMOUNT_CASES = MONEY_CORE_TABLES.flatMap((table) =>
  EXACT_COLUMNS[table].map((column) => ({ table, column })),
);

describeLive('the money amounts on PostgreSQL (#6409, D11)', () => {
  jest.setTimeout(180_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let prisma: PrismaHandle;
  /** One stored row per table, whose amount columns the tests rewrite. */
  const ids = new Map<MoneyCoreTable, string>();

  beforeAll(async () => {
    generatePrismaClient();
    server = await startTestPostgres();
    schema = await server.createSchema('moneyamounts');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    for (const table of MONEY_CORE_TABLES) {
      if (EXACT_COLUMNS[table].length === 0) continue;
      const row = NEW_ROW[table]();
      await insertRow(pool, schema, table, row);
      ids.set(table, row.id as string);
    }
    // @prisma/adapter-pg types its pool from its own @types/pg (see
    // prisma-client.spec.ts), hence the cast.
    const generated = (await import(
      path.join(API_DIR, 'node_modules', '.generated', 'prisma', 'client.ts')
    )) as {
      PrismaClient: new (options: { adapter: unknown }) => PrismaHandle;
    };
    prisma = new generated.PrismaClient({
      adapter: new PrismaPg(server.newPool(2) as never),
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  it('reads 74 vectors from the D11 file', () => {
    expect(VECTORS).toHaveLength(74);
  });

  it('gives every amount column the exact type, and no column of the money core a type that rounds', async () => {
    const result = await pool.query(
      `SELECT t.relname AS table, a.attname AS column,
              -- format_type names a domain with its schema, which is not on
              -- this session's search_path: compare the bare name, and only
              -- for the domain of this schema.
              CASE WHEN ty.typtype = 'd' AND ty.typnamespace = n.oid
                   THEN ty.typname::text
                   ELSE format_type(a.atttypid, a.atttypmod) END AS type,
              coalesce(base.typname, ty.typname) AS base,
              CASE WHEN ty.typtype = 'd' THEN ty.typtypmod ELSE a.atttypmod END
                AS typmod
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_type base ON base.oid = ty.typbasetype AND ty.typtype = 'd'
        WHERE n.nspname = $1 AND t.relname::text = ANY($2::text[])
          AND a.attnum > 0 AND NOT a.attisdropped`,
      [schema, [...MONEY_CORE_TABLES]],
    );
    const columns = result.rows as Array<{
      table: string;
      column: string;
      type: string;
      base: string;
      typmod: number;
    }>;
    const exact = columns
      .filter((column) => column.type === EXACT_TYPE)
      .map((column) => `${column.table}.${column.column}`)
      .sort();
    expect(exact).toEqual(
      AMOUNT_CASES.map((amount) => `${amount.table}.${amount.column}`).sort(),
    );
    const rounding = columns.filter(
      (column) =>
        ['float4', 'float8', 'money'].includes(column.base) ||
        (column.base === 'numeric' && column.typmod !== -1),
    );
    expect(rounding).toEqual([]);
  });

  it('defines exact_decimal as numeric with no precision or scale', async () => {
    const result = await pool.query(
      `SELECT format_type(ty.typbasetype, ty.typtypmod) AS base, ty.typnotnull
         FROM pg_type ty JOIN pg_namespace n ON n.oid = ty.typnamespace
        WHERE n.nspname = $1 AND ty.typname = $2 AND ty.typtype = 'd'`,
      [schema, EXACT_TYPE],
    );
    expect(result.rows).toEqual([{ base: 'numeric', typnotnull: false }]);
  });

  describe.each(AMOUNT_CASES)('$table: $column', ({ table, column }) => {
    it('stores every D11 vector and reads it back as the same text', async () => {
      const id = ids.get(table) as string;
      const target = raw(`"${schema}"."${table}"`);
      const name = raw(`"${column}"`);
      const back: Array<{ input: string; stored: string }> = [];
      for (const vector of VECTORS) {
        const rows = await prisma.$queryRaw<Array<{ stored: string }>>(
          sql`UPDATE ${target} SET ${name} = ${vector.input}::numeric
               WHERE id = ${id} RETURNING ${name}::text AS stored`,
        );
        back.push({ input: vector.input, stored: rows[0].stored });
      }
      expect(back).toEqual(
        VECTORS.map((vector) => ({
          input: vector.input,
          stored: vector.input,
        })),
      );
    });

    it.each(['NaN', 'Infinity', '-Infinity'])(
      'refuses %s, which is not a decimal',
      async (value) => {
        await expect(
          pool.query(
            `UPDATE "${schema}"."${table}" SET "${column}" = $1::numeric WHERE id = $2`,
            [value, ids.get(table)],
          ),
        ).rejects.toMatchObject({
          code: '23514',
          constraint: 'exact_decimal_finite',
        });
      },
    );
  });
});
