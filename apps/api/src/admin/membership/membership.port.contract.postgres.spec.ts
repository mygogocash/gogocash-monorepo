import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeMembershipPortContract } from './membership.port.contract';
import { PostgresMembershipAdapter } from './membership.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[membership postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

const TIER_KNOWN_KEYS = new Set([
  '_id',
  'name',
  'price',
  'currency',
  'benefits',
  'cashback_bonus_percent',
  'is_active',
  'sort_order',
  'assignment_fence',
  'createdAt',
  'updatedAt',
  '__v',
]);

const MEMBERSHIP_KNOWN_KEYS = new Set([
  '_id',
  'user_id',
  'tier_id',
  'tier_assignment_started_at',
  'status',
  'start_date',
  'end_date',
  'cancelled_at',
  'cancellation_reason',
  'source',
  'provider_app_user_id',
  'provider_entitlement_id',
  'provider_product_id',
  'provider_store',
  'provider_management_url',
  'provider_environment',
  'provider_status',
  'will_renew',
  'original_purchase_at',
  'last_verified_at',
  'provider_observed_at',
  'benefits_terminated_at',
  'provider_entitlement_periods',
  'provider_snapshot_sha256',
  'createdAt',
  'updatedAt',
  '__v',
]);

const STORED_NULL_ALLOWED = new Set([
  'end_date',
  'original_purchase_at',
  'provider_store',
  'will_renew',
]);

type StoredTierSqlRow = {
  id: string;
  name: string | null;
  price: string | null;
  currency: string | null;
  benefits: string[] | null;
  cashback_bonus_percent: string | null;
  is_active: boolean | null;
  sort_order: number | null;
  assignment_fence: number | null;
  extra: unknown;
  created_at: string | null;
  updated_at: string | null;
};

type StoredMembershipSqlRow = {
  id: string;
  user_id: string | null;
  tier_id: string | null;
  tier_assignment_started_at: string | null;
  status: string | null;
  start_date: string | null;
  end_date: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  source: string | null;
  provider_app_user_id: string | null;
  provider_entitlement_id: string | null;
  provider_product_id: string | null;
  provider_store: string | null;
  provider_management_url: string | null;
  provider_environment: string | null;
  provider_status: string | null;
  will_renew: boolean | null;
  original_purchase_at: string | null;
  last_verified_at: string | null;
  provider_observed_at: string | null;
  benefits_terminated_at: string | null;
  provider_entitlement_periods: unknown;
  provider_snapshot_sha256: string | null;
  stored_null_keys: string[] | null;
  extra: unknown;
  created_at: string | null;
  updated_at: string | null;
};

function toStoredDate(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function toStoredTierRow(row: StoredTierSqlRow): Row {
  const out: Row = { _id: row.id };
  if (row.name !== null) out.name = row.name;
  if (row.price !== null) out.price = Number(row.price);
  if (row.currency !== null) out.currency = row.currency;
  if (row.benefits !== null) out.benefits = row.benefits;
  if (row.cashback_bonus_percent !== null) {
    out.cashback_bonus_percent = Number(row.cashback_bonus_percent);
  }
  if (row.is_active !== null) out.is_active = row.is_active;
  if (row.sort_order !== null) out.sort_order = Number(row.sort_order);
  if (row.assignment_fence !== null) {
    out.assignment_fence = Number(row.assignment_fence);
  }
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    Object.assign(out, row.extra);
  }
  return out;
}

function toStoredMembershipRow(row: StoredMembershipSqlRow): Row {
  const nullKeys = new Set(row.stored_null_keys ?? []);
  const out: Row = { _id: row.id };
  if (row.user_id !== null) out.user_id = row.user_id;
  if (row.tier_id !== null) out.tier_id = row.tier_id;
  if (row.tier_assignment_started_at !== null) {
    out.tier_assignment_started_at = new Date(row.tier_assignment_started_at);
  }
  if (row.status !== null) out.status = row.status;
  if (row.start_date !== null) out.start_date = new Date(row.start_date);
  if (row.end_date !== null) {
    out.end_date = new Date(row.end_date);
  } else if (nullKeys.has('end_date')) {
    out.end_date = null;
  }
  out.cancelled_at =
    row.cancelled_at !== null ? new Date(row.cancelled_at) : null;
  out.cancellation_reason = row.cancellation_reason ?? null;
  if (row.source !== null) out.source = row.source;
  if (row.provider_app_user_id !== null) {
    out.provider_app_user_id = row.provider_app_user_id;
  }
  if (row.provider_entitlement_id !== null) {
    out.provider_entitlement_id = row.provider_entitlement_id;
  }
  if (row.provider_product_id !== null) {
    out.provider_product_id = row.provider_product_id;
  }
  if (row.provider_store !== null) {
    out.provider_store = row.provider_store;
  } else if (nullKeys.has('provider_store')) {
    out.provider_store = null;
  }
  if (row.provider_management_url !== null) {
    out.provider_management_url = row.provider_management_url;
  }
  if (row.provider_environment !== null) {
    out.provider_environment = row.provider_environment;
  }
  if (row.provider_status !== null) {
    out.provider_status = row.provider_status;
  }
  if (row.will_renew !== null) {
    out.will_renew = row.will_renew;
  } else if (nullKeys.has('will_renew')) {
    out.will_renew = null;
  }
  if (row.original_purchase_at !== null) {
    out.original_purchase_at = new Date(row.original_purchase_at);
  } else if (nullKeys.has('original_purchase_at')) {
    out.original_purchase_at = null;
  }
  if (row.last_verified_at !== null) {
    out.last_verified_at = new Date(row.last_verified_at);
  }
  if (row.provider_observed_at !== null) {
    out.provider_observed_at = new Date(row.provider_observed_at);
  }
  if (row.benefits_terminated_at !== null) {
    out.benefits_terminated_at = new Date(row.benefits_terminated_at);
  }
  if (row.provider_entitlement_periods !== null) {
    out.provider_entitlement_periods = row.provider_entitlement_periods;
  }
  if (row.provider_snapshot_sha256 !== null) {
    out.provider_snapshot_sha256 = row.provider_snapshot_sha256;
  }
  if (row.created_at !== null) out.createdAt = new Date(row.created_at);
  if (row.updated_at !== null) out.updatedAt = new Date(row.updated_at);
  if (row.extra && typeof row.extra === 'object' && !Array.isArray(row.extra)) {
    Object.assign(out, row.extra);
  }
  return out;
}

async function seedTier(pool: Pool, schema: string, row: Row): Promise<void> {
  const extraObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!TIER_KNOWN_KEYS.has(k) && v !== undefined) {
      extraObj[k] = v;
    }
  }
  await pool.query(
    `INSERT INTO "${schema}".membership_tiers (
       id, name, price, currency, benefits,
       cashback_bonus_percent, is_active, sort_order, assignment_fence,
       extra, created_at, updated_at
     ) VALUES ($1, $2, $3::numeric, $4, $5::text[], $6::numeric, $7, $8, $9, $10::jsonb, $11::timestamptz, $12::timestamptz)`,
    [
      String(row._id),
      row.name ?? null,
      row.price !== undefined && row.price !== null ? String(row.price) : null,
      row.currency ?? null,
      Array.isArray(row.benefits) ? row.benefits : null,
      row.cashback_bonus_percent !== undefined &&
      row.cashback_bonus_percent !== null
        ? String(row.cashback_bonus_percent)
        : null,
      row.is_active ?? null,
      row.sort_order ?? null,
      row.assignment_fence ?? null,
      Object.keys(extraObj).length > 0 ? JSON.stringify(extraObj) : null,
      toStoredDate(row.createdAt),
      toStoredDate(row.updatedAt),
    ],
  );
}

async function seedMember(pool: Pool, schema: string, row: Row): Promise<void> {
  const id = String(row._id);
  await pool.query(
    `INSERT INTO "${schema}".users (id, id_firebase, email, username, market)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      id,
      typeof row.id_firebase === 'string' ? row.id_firebase : `firebase_${id}`,
      row.email ?? null,
      row.username ?? null,
      'market' in row ? (row.market ?? null) : null,
    ],
  );
}

async function seedMembership(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const nullKeys: string[] = [];
  for (const key of STORED_NULL_ALLOWED) {
    if (key in row && row[key] === null) {
      nullKeys.push(key);
    }
  }
  const extraObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!MEMBERSHIP_KNOWN_KEYS.has(k) && v !== undefined) {
      extraObj[k] = v;
    }
  }
  await pool.query(
    `INSERT INTO "${schema}".memberships (
       id, user_id, tier_id, tier_assignment_started_at, status,
       start_date, end_date, cancelled_at, cancellation_reason, source,
       provider_app_user_id, provider_entitlement_id, provider_product_id,
       provider_store, provider_management_url, provider_environment,
       provider_status, will_renew, original_purchase_at,
       last_verified_at, provider_observed_at, benefits_terminated_at,
       provider_entitlement_periods, provider_snapshot_sha256,
       stored_null_keys, extra, created_at, updated_at
     ) VALUES (
       $1, $2, $3, $4::timestamptz, $5,
       $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10,
       $11, $12, $13,
       $14, $15, $16,
       $17, $18, $19::timestamptz,
       $20::timestamptz, $21::timestamptz, $22::timestamptz,
       $23::jsonb, $24,
       $25::text[], $26::jsonb, $27::timestamptz, $28::timestamptz
     )`,
    [
      String(row._id),
      row.user_id !== undefined && row.user_id !== null
        ? String(row.user_id)
        : null,
      row.tier_id !== undefined && row.tier_id !== null
        ? String(row.tier_id)
        : null,
      toStoredDate(row.tier_assignment_started_at),
      row.status ?? null,
      toStoredDate(row.start_date),
      toStoredDate(row.end_date),
      toStoredDate(row.cancelled_at),
      row.cancellation_reason ?? null,
      row.source ?? null,
      row.provider_app_user_id ?? null,
      row.provider_entitlement_id ?? null,
      row.provider_product_id ?? null,
      row.provider_store ?? null,
      row.provider_management_url ?? null,
      row.provider_environment ?? null,
      row.provider_status ?? null,
      row.will_renew ?? null,
      toStoredDate(row.original_purchase_at),
      toStoredDate(row.last_verified_at),
      toStoredDate(row.provider_observed_at),
      toStoredDate(row.benefits_terminated_at),
      row.provider_entitlement_periods !== undefined &&
      row.provider_entitlement_periods !== null
        ? JSON.stringify(row.provider_entitlement_periods)
        : null,
      row.provider_snapshot_sha256 ?? null,
      nullKeys.length > 0 ? nullKeys : null,
      Object.keys(extraObj).length > 0 ? JSON.stringify(extraObj) : null,
      toStoredDate(row.createdAt),
      toStoredDate(row.updatedAt),
    ],
  );
}

describePostgres('PostgresMembershipAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyMigrationFile(pool, '0005_core_users.sql', schema);
    await applyMigrationFile(pool, '0021_memberships.sql', schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".membership_tiers AS
         SELECT ''::text AS id, ''::text AS name,
                0::numeric AS price, 'THB'::text AS currency,
                ARRAY[]::text[] AS benefits, 0::numeric AS cashback_bonus_percent,
                true AS is_active, 0::double precision AS sort_order,
                0::integer AS assignment_fence, NULL::jsonb AS extra,
                now() AS created_at, now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".memberships AS
         SELECT ''::text AS id, ''::text AS user_id, ''::text AS tier_id,
                now() AS tier_assignment_started_at, ''::text AS status,
                now() AS start_date, now() AS end_date,
                now() AS cancelled_at, ''::text AS cancellation_reason,
                ''::text AS source, ''::text AS provider_app_user_id,
                ''::text AS provider_entitlement_id, ''::text AS provider_product_id,
                ''::text AS provider_store, ''::text AS provider_management_url,
                ''::text AS provider_environment, ''::text AS provider_status,
                false AS will_renew, now() AS original_purchase_at,
                now() AS last_verified_at, now() AS provider_observed_at,
                now() AS benefits_terminated_at,
                NULL::jsonb AS provider_entitlement_periods,
                ''::text AS provider_snapshot_sha256,
                NULL::text[] AS stored_null_keys,
                NULL::jsonb AS extra, now() AS created_at, now() AS updated_at
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".users AS
         SELECT ''::text AS id, ''::text AS email, ''::text AS username, ''::text AS market
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeMembershipPortContract('PostgreSQL', () => ({
    port: () => new PostgresMembershipAdapter(pool, schema),
    transactions: () => new DirectPgTransactionAdapter(pool),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".memberships, "${schema}".membership_tiers, "${schema}".users CASCADE`,
      );
    },
    insert: async ({ tiers = [], members = [], memberships = [] }) => {
      for (const row of tiers) await seedTier(pool, schema, row);
      for (const row of members) await seedMember(pool, schema, row);
      for (const row of memberships) await seedMembership(pool, schema, row);
    },
    storedTier: async (hex) => {
      const result = await pool.query<StoredTierSqlRow>(
        `SELECT id, name, price, currency, benefits, cashback_bonus_percent,
                is_active, sort_order, assignment_fence, extra,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
         FROM "${schema}".membership_tiers
         WHERE id = $1`,
        [hex],
      );
      return result.rows[0] ? toStoredTierRow(result.rows[0]) : null;
    },
    storedTierIds: async () => {
      const result = await pool.query<{ id: string }>(
        `SELECT id FROM "${schema}".membership_tiers ORDER BY id`,
      );
      return result.rows.map((r) => r.id);
    },
    storedMembership: async (hex) => {
      const result = await pool.query<StoredMembershipSqlRow>(
        `SELECT id, user_id, tier_id,
                to_char(tier_assignment_started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS tier_assignment_started_at,
                status,
                to_char(start_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS start_date,
                to_char(end_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS end_date,
                to_char(cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS cancelled_at,
                cancellation_reason, source,
                provider_app_user_id, provider_entitlement_id, provider_product_id,
                provider_store, provider_management_url, provider_environment,
                provider_status, will_renew,
                to_char(original_purchase_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS original_purchase_at,
                to_char(last_verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_verified_at,
                to_char(provider_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS provider_observed_at,
                to_char(benefits_terminated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS benefits_terminated_at,
                provider_entitlement_periods, provider_snapshot_sha256,
                stored_null_keys, extra,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
         FROM "${schema}".memberships
         WHERE id = $1`,
        [hex],
      );
      return result.rows[0] ? toStoredMembershipRow(result.rows[0]) : null;
    },
    idOf: (hex) => hex.toLowerCase(),
    hexOf: (id) => String(id),
    idAt: (n) => n.toString(16).padStart(24, '0'),
    brokenPort: () => new PostgresMembershipAdapter(pool, brokenSchema),
    isStoreDownError: (error) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000';
    },
    omitVersion: true,
  }));

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgPoolConnection;
    expect(
      () => new PostgresMembershipAdapter(connection, 'Bad-Schema'),
    ).toThrow(/schema/);
  });
});
