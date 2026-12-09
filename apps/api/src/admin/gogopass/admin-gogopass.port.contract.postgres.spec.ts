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

import {
  describeAdminGoGoPassPortContract,
  type StoreKind,
} from './admin-gogopass.port.contract';
import { PostgresAdminGoGoPassAdapter } from './admin-gogopass.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-gogopass postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

const STORED_NULL_KEYS = new Set([
  'end_date',
  'original_purchase_at',
  'provider_store',
  'will_renew',
]);

function hexId(value: unknown, fallback: string): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string') return value.toLowerCase();
  return fallback;
}

function isoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return null;
}

async function seedMemberships(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const storedNullKeys: string[] = [];
    for (const key of STORED_NULL_KEYS) {
      if (Object.prototype.hasOwnProperty.call(row, key) && row[key] === null) {
        storedNullKeys.push(key);
      }
    }
    await pool.query(
      `INSERT INTO "${schema}".memberships (
        id, user_id, tier_id, tier_assignment_started_at,
        status, start_date, end_date,
        source, provider_app_user_id, provider_entitlement_id,
        provider_product_id, provider_store, provider_environment,
        provider_status, will_renew, original_purchase_at,
        stored_null_keys, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4::timestamptz,
        $5, $6::timestamptz, $7::timestamptz,
        $8, $9, $10,
        $11, $12, $13,
        $14, $15, $16::timestamptz,
        $17::text[], $18::timestamptz, $19::timestamptz
      )`,
      [
        hexId(row._id, `9b020000000000000000${String(i).padStart(4, '0')}`),
        row.user_id === null ? null : hexId(row.user_id, ''),
        row.tier_id == null ? null : hexId(row.tier_id, ''),
        isoOrNull(row.tier_assignment_started_at),
        (row.status as string | undefined) ?? null,
        isoOrNull(row.start_date),
        isoOrNull(row.end_date),
        (row.source as string | undefined) ?? null,
        (row.provider_app_user_id as string | undefined) ?? null,
        (row.provider_entitlement_id as string | undefined) ?? null,
        (row.provider_product_id as string | undefined) ?? null,
        (row.provider_store as string | undefined) ?? null,
        (row.provider_environment as string | undefined) ?? null,
        (row.provider_status as string | undefined) ?? null,
        typeof row.will_renew === 'boolean' ? row.will_renew : null,
        isoOrNull(row.original_purchase_at),
        storedNullKeys.length > 0 ? storedNullKeys : null,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

async function seedAccounts(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    await pool.query(
      `INSERT INTO "${schema}".users (
        id, id_firebase, username, email, market,
        anonymized_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6::timestamptz, $7::timestamptz, $8::timestamptz
      )`,
      [
        hexId(row._id, `9b010000000000000000${String(i).padStart(4, '0')}`),
        (row.id_firebase as string | undefined) ?? `firebase-${i}`,
        (row.username as string | undefined) ?? null,
        (row.email as string | undefined) ?? null,
        (row.market as string | undefined) ?? null,
        isoOrNull(row.anonymized_at),
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

async function seedWaivers(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    await pool.query(
      `INSERT INTO "${schema}".gogopass_benefit_redemptions (
        id, user_id, membership_id, withdraw_id,
        benefit_key, period_start, period_end, slot,
        base_fee, discount_amount, final_fee, policy_version,
        created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6::timestamptz, $7::timestamptz, $8,
        $9::numeric, $10::numeric, $11::numeric, $12,
        $13::timestamptz, $14::timestamptz
      )`,
      [
        hexId(row._id, `9b030000000000000000${String(i).padStart(4, '0')}`),
        hexId(row.user_id, ''),
        hexId(row.membership_id, ''),
        hexId(row.withdraw_id, ''),
        row.benefit_key as string,
        isoOrNull(row.period_start),
        isoOrNull(row.period_end),
        row.slot as number,
        String(row.base_fee),
        String(row.discount_amount),
        String(row.final_fee),
        row.policy_version as string,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

async function seedPoints(
  pool: Pool,
  schema: string,
  rows: Row[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const userIdKind =
      row.user_id instanceof Types.ObjectId ? 'objectid' : 'string';
    await pool.query(
      `INSERT INTO "${schema}".points (
        id, user_id, user_id_kind, point,
        type, action, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4::float8,
        $5, $6, $7::timestamptz, $8::timestamptz
      )`,
      [
        hexId(row._id, `9b050000000000000000${String(i).padStart(4, '0')}`),
        hexId(row.user_id, ''),
        userIdKind,
        Number(row.point),
        row.type as string,
        row.action as string,
        isoOrNull(row.createdAt),
        isoOrNull(row.updatedAt),
      ],
    );
  }
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".memberships AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS provider_status,
           (1 / 0)::text AS provider_store,
           now() AS start_date,
           now() AS end_date,
           now() AS original_purchase_at,
           false AS will_renew,
           ARRAY[]::text[] AS stored_null_keys,
           (1 / 0)::text AS source,
           (1 / 0)::text AS provider_entitlement_id,
           (1 / 0)::text AS provider_environment
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS username,
           (1 / 0)::text AS market,
           now() AS anonymized_at
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}".gogopass_benefit_redemptions AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS benefit_key,
           now() AS period_start,
           (1 / 0)::int AS slot,
           (1 / 0)::numeric AS discount_amount
    WHERE (1 / 0) = 0
  `);
  await pool.query(`
    CREATE VIEW "${brokenSchema}".points AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           (1 / 0)::text AS type,
           (1 / 0)::text AS action,
           (1 / 0)::float8 AS point
    WHERE (1 / 0) = 0
  `);
}

describe('PostgresAdminGoGoPassAdapter (no server)', () => {
  it('refuses an unsafe schema name', () => {
    const conn = {} as PgPoolConnection;
    expect(() => new PostgresAdminGoGoPassAdapter(conn, 'bad"; DROP')).toThrow(
      /schema name/,
    );
  });
});

describePostgres('PostgresAdminGoGoPassAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('admingogopass');
    brokenSchema = await server.createSchema('admingogopassbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = () => ({
    port: () => new PostgresAdminGoGoPassAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".points, "${schema}".gogopass_benefit_redemptions, "${schema}".memberships, "${schema}".user_mycashback_links, "${schema}".users CASCADE`,
      );
    },
    store: async (kind: StoreKind, ...rows: Row[]) => {
      if (rows.length === 0) return;
      if (kind === 'memberships') return seedMemberships(pool, schema, rows);
      if (kind === 'accounts') return seedAccounts(pool, schema, rows);
      if (kind === 'waivers') return seedWaivers(pool, schema, rows);
      return seedPoints(pool, schema, rows);
    },
    brokenPort: () => new PostgresAdminGoGoPassAdapter(pool, brokenSchema),
    supportsNullUsername: () => false,
    supportsMissingDiscountAmount: () => false,
    supportsMissingPointAmount: () => false,
  });

  describeAdminGoGoPassPortContract('PostgreSQL', makeHarness);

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

    describeAdminGoGoPassPortContract(`PostgreSQL, ${ZONE}`, () => ({
      ...makeHarness(),
      port: () => new PostgresAdminGoGoPassAdapter(zonedPool, schema),
      brokenPort: () =>
        new PostgresAdminGoGoPassAdapter(zonedPool, brokenSchema),
    }));
  });
});
