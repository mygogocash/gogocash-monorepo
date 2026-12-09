import type { Pool } from 'pg';
import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeAffiliateCatalogPortContract } from './affiliate-catalog.port.contract';
import { PostgresAffiliateCatalogAdapter } from './affiliate-catalog.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[affiliate-catalog postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

function hexId(value: unknown, fallback: string): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string') return value.toLowerCase();
  return fallback;
}

function isoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return null;
}

async function seedProgrammes(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    await pool.query(
      `INSERT INTO "${schema}".offers (
        id, source, offer_id, merchant_id, offer_name,
        status, partner_last_synced_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3::bigint, $4::bigint, $5,
        $6, $7::timestamptz, $8::timestamptz, $9::timestamptz
      )`,
      [
        hexId(row._id, `64024105000000000000${String(i).padStart(4, '0')}`),
        (row.source as string | undefined) ?? null,
        row.offer_id == null ? null : String(row.offer_id),
        row.merchant_id == null ? null : String(row.merchant_id),
        (row.offer_name as string | undefined) ?? null,
        (row.status as string | undefined) ?? null,
        isoOrNull(row.partner_last_synced_at),
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS status,
           now() AS partner_last_synced_at
    WHERE (1 / 0) = 0
  `);
}

describe('PostgresAffiliateCatalogAdapter (no server)', () => {
  it('refuses an unsafe schema name', () => {
    const conn = {} as PgPoolConnection;
    expect(
      () => new PostgresAffiliateCatalogAdapter(conn, 'bad"; DROP'),
    ).toThrow(/schema name/);
  });
});

describePostgres('PostgresAffiliateCatalogAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('adminaffcatalog');
    brokenSchema = await server.createSchema('adminaffcatalogbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenView(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = () => ({
    port: () => new PostgresAffiliateCatalogAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".offers`);
    },
    storeProgrammes: async (...rows: Row[]) => {
      if (rows.length === 0) return;
      await seedProgrammes(pool, schema, rows);
    },
    brokenPort: () => new PostgresAffiliateCatalogAdapter(pool, brokenSchema),
    supportsNullSourceDistinction: () => false,
  });

  describeAffiliateCatalogPortContract('PostgreSQL', makeHarness);

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let database = '';
    let previousTz: string | undefined;
    let zonedPool: Pool;

    beforeAll(async () => {
      previousTz = process.env.TZ;
      process.env.TZ = ZONE;
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      zonedPool = server.newPool(2);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      if (database) {
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      }
    });

    describeAffiliateCatalogPortContract(`PostgreSQL, ${ZONE}`, () => ({
      ...makeHarness(),
      port: () => new PostgresAffiliateCatalogAdapter(zonedPool, schema),
      brokenPort: () =>
        new PostgresAffiliateCatalogAdapter(zonedPool, brokenSchema),
    }));
  });
});
