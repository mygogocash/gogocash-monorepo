import type { Pool } from 'pg';

import { uniqueViolationName } from 'src/data-access/postgres/unique-violation-name';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

/**
 * #6417 Part 6a: the `memberships` and `membership_tiers` tables on
 * PostgreSQL 19. DDL only: there is no port. Every answer is a stored row,
 * a SQLSTATE, or a constraint name.
 *
 * The server is the throwaway one `POSTGRES_TEST_BIN` names (`npm run
 * test:pg` sets it). Without it the spec skips. Under `GOGOCASH_TEST_PG=1`
 * a missing server fails the file. `TZ` is not set here: the Bangkok run and
 * the UTC run are two commands. Times are read with `to_char`, never as a
 * `Date`.
 *
 * `provider_entitlement_periods` is one jsonb array on the membership (NULL
 * when the field is absent, `[]` when it is stored empty). A child table
 * cannot tell those apart. Period instants are ISO-8601 text inside the
 * array: a period may omit them (the PDPA gather recording stores
 * `{ entitlement_id: 'gogopass' }` alone).
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[memberships schema] skipped: ${skipReason}`);
}

const UTC_INSTANT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

/** 24 lowercase hex characters: 22 of `prefix` and a two-digit tail. */
function id(prefix: string, n: number): string {
  const tail = n.toString(16).padStart(2, '0');
  if (!/^[a-f]$/.test(prefix) || tail.length !== 2) {
    throw new Error(`bad synthetic id ${prefix} ${n}`);
  }
  return prefix.repeat(22) + tail;
}

const SHA256 = 'ab'.repeat(32);
const PERIOD = {
  start_date: '2024-01-15T00:00:00.000Z',
  end_date: '2024-02-15T00:00:00.000Z',
  tier_id: id('c', 9),
  entitlement_id: ' entitlement-untrimmed ',
  product_id: ' Product-Untrimmed ',
  environment: 'sandbox',
};

interface MembershipRow {
  id: string;
  user_id: string;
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
  created_at: string | null;
  updated_at: string | null;
  stored_null_keys: string[] | null;
  extra: unknown;
}

interface TierRow {
  id: string;
  name: string;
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
}

const FULL_MEMBERSHIP: MembershipRow = {
  id: id('a', 1),
  user_id: id('b', 1),
  tier_id: id('c', 1),
  tier_assignment_started_at: '2026-03-04T05:06:07.008Z',
  status: 'expired',
  start_date: '2026-01-02T03:04:05.006Z',
  end_date: '2026-02-03T04:05:06.007Z',
  cancelled_at: '2026-04-05T06:07:08.009Z',
  cancellation_reason: 'reason-alpha',
  source: 'revenuecat',
  provider_app_user_id: 'AbC-User-1',
  provider_entitlement_id: 'entitlement-alpha',
  provider_product_id: 'product-alpha',
  provider_store: 'store-alpha',
  provider_management_url: 'https://manage.example.test/path',
  provider_environment: 'sandbox',
  provider_status: 'status-alpha',
  will_renew: false,
  original_purchase_at: '2026-05-06T07:08:09.010Z',
  last_verified_at: '2026-06-07T08:09:10.011Z',
  provider_observed_at: '2026-07-08T09:10:11.012Z',
  benefits_terminated_at: '2026-08-09T10:11:12.013Z',
  provider_entitlement_periods: [PERIOD],
  provider_snapshot_sha256: SHA256,
  created_at: '2026-09-10T11:12:13.014Z',
  updated_at: '2026-10-11T12:13:14.015Z',
  stored_null_keys: null,
  extra: null,
};

const DECOY_MEMBERSHIP: MembershipRow = {
  id: id('a', 2),
  user_id: id('b', 2),
  tier_id: id('c', 2),
  tier_assignment_started_at: '2020-03-04T00:00:00.108Z',
  status: 'Cancelled',
  start_date: '2020-01-02T00:00:00.106Z',
  end_date: '2020-02-03T00:00:00.107Z',
  cancelled_at: '2020-04-05T00:00:00.109Z',
  cancellation_reason: 'reason-decoy',
  source: 'admin',
  provider_app_user_id: null,
  provider_entitlement_id: null,
  provider_product_id: null,
  provider_store: null,
  provider_management_url: null,
  provider_environment: null,
  provider_status: null,
  will_renew: true,
  original_purchase_at: '2020-05-06T00:00:00.110Z',
  last_verified_at: '2020-06-07T00:00:00.111Z',
  provider_observed_at: '2020-07-08T00:00:00.112Z',
  benefits_terminated_at: '2020-08-09T00:00:00.113Z',
  provider_entitlement_periods: null,
  provider_snapshot_sha256: null,
  created_at: '2020-09-10T00:00:00.114Z',
  updated_at: '2020-10-11T00:00:00.115Z',
  stored_null_keys: null,
  extra: null,
};

const FULL_TIER: TierRow = {
  id: id('d', 1),
  name: 'Tier-zeta',
  price: '10.25',
  currency: 'USD',
  benefits: ['benefit-alpha', 'benefit-beta'],
  cashback_bonus_percent: '3.5',
  is_active: false,
  sort_order: 7,
  assignment_fence: 41,
  extra: { legacy_note: 'kept-note-9' },
  created_at: '2026-11-12T13:14:15.016Z',
  updated_at: '2026-11-12T13:14:15.017Z',
};

const DECOY_TIER: TierRow = {
  id: id('d', 2),
  name: 'Tier-other',
  price: '99',
  currency: 'THB',
  benefits: ['other-benefit'],
  cashback_bonus_percent: '0.5',
  is_active: true,
  sort_order: 0,
  assignment_fence: null,
  extra: null,
  created_at: '2019-01-01T00:00:00.201Z',
  updated_at: '2019-01-01T00:00:00.202Z',
};

const SEEDED_MEMBERSHIPS = [FULL_MEMBERSHIP, DECOY_MEMBERSHIP];
const SEEDED_TIERS = [FULL_TIER, DECOY_TIER];

const CATALOG_COLUMNS: unknown[] = [
  {
    table: 'membership_tiers',
    name: 'id',
    type: 'text',
    not_null: true,
  },
  {
    table: 'membership_tiers',
    name: 'name',
    type: 'text',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'price',
    type: 'exact_decimal',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'currency',
    type: 'text',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'benefits',
    type: 'text[]',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'cashback_bonus_percent',
    type: 'exact_decimal',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'is_active',
    type: 'boolean',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'sort_order',
    type: 'double precision',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'assignment_fence',
    type: 'integer',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'extra',
    type: 'jsonb',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'created_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'membership_tiers',
    name: 'updated_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'id',
    type: 'text',
    not_null: true,
  },
  {
    table: 'memberships',
    name: 'user_id',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'tier_id',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'tier_assignment_started_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'status',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'start_date',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'end_date',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'cancelled_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'cancellation_reason',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'source',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_app_user_id',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_entitlement_id',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_product_id',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_store',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_management_url',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_environment',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_status',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'will_renew',
    type: 'boolean',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'original_purchase_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'last_verified_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_observed_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'benefits_terminated_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_entitlement_periods',
    type: 'jsonb',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'provider_snapshot_sha256',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'created_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'updated_at',
    type: 'timestamp with time zone',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'stored_null_keys',
    type: 'text[]',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'extra',
    type: 'jsonb',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'end_date_text',
    type: 'text',
    not_null: false,
  },
  {
    table: 'memberships',
    name: 'cancelled_at_text',
    type: 'text',
    not_null: false,
  },
];
const CATALOG_CHECKS: unknown[] = [
  {
    table: 'membership_tiers',
    name: 'membership_tiers_extra_object',
    definition: "CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object'::text)",
  },
  {
    table: 'membership_tiers',
    name: 'membership_tiers_id_objectid',
    definition: "CHECK (id ~ '^[0-9a-f]{24}$'::text)",
  },
  {
    table: 'memberships',
    name: 'memberships_end_date_stored_null',
    definition:
      "CHECK (stored_null_keys IS NULL OR NOT ('end_date'::text = ANY (stored_null_keys)) OR end_date IS NULL)",
  },
  {
    table: 'memberships',
    name: 'memberships_extra_object',
    definition: "CHECK (extra IS NULL OR jsonb_typeof(extra) = 'object'::text)",
  },
  {
    table: 'memberships',
    name: 'memberships_id_objectid',
    definition: "CHECK (id ~ '^[0-9a-f]{24}$'::text)",
  },
  {
    table: 'memberships',
    name: 'memberships_original_purchase_at_stored_null',
    definition:
      "CHECK (stored_null_keys IS NULL OR NOT ('original_purchase_at'::text = ANY (stored_null_keys)) OR original_purchase_at IS NULL)",
  },
  {
    table: 'memberships',
    name: 'memberships_periods_array',
    definition:
      "CHECK (provider_entitlement_periods IS NULL OR jsonb_typeof(provider_entitlement_periods) = 'array'::text)",
  },
  {
    table: 'memberships',
    name: 'memberships_periods_elements',
    definition:
      'CHECK (provider_entitlement_periods IS NULL OR jsonb_typeof(provider_entitlement_periods) <> \'array\'::text OR NOT jsonb_path_exists(provider_entitlement_periods, \'$[*]?((@.type() != "object" || ((exists (@."environment") && @."environment".type() != "null") && @."environment" != "production") && @."environment" != "sandbox") || (exists (@."tier_id") && @."tier_id".type() != "null") && (@."tier_id".type() != "string" || !(@."tier_id" like_regex "^[a-f0-9]{24}$")))\'::jsonpath))',
  },
  {
    table: 'memberships',
    name: 'memberships_provider_store_stored_null',
    definition:
      "CHECK (stored_null_keys IS NULL OR NOT ('provider_store'::text = ANY (stored_null_keys)) OR provider_store IS NULL)",
  },
  {
    table: 'memberships',
    name: 'memberships_stored_null_keys_known',
    definition:
      "CHECK (stored_null_keys IS NULL OR stored_null_keys <@ ARRAY['end_date'::text, 'original_purchase_at'::text, 'provider_store'::text, 'will_renew'::text])",
  },
  {
    table: 'memberships',
    name: 'memberships_tier_id_objectid',
    definition: "CHECK (tier_id IS NULL OR tier_id ~ '^[0-9a-f]{24}$'::text)",
  },
  {
    table: 'memberships',
    name: 'memberships_user_id_objectid',
    definition: "CHECK (user_id IS NULL OR user_id ~ '^[0-9a-f]{24}$'::text)",
  },
  {
    table: 'memberships',
    name: 'memberships_will_renew_stored_null',
    definition:
      "CHECK (stored_null_keys IS NULL OR NOT ('will_renew'::text = ANY (stored_null_keys)) OR will_renew IS NULL)",
  },
];
const CATALOG_INDEXES: unknown[] = [
  {
    table: 'membership_tiers',
    name: 'membership_tiers_pkey',
    unique: true,
    primary: true,
    definition:
      'CREATE UNIQUE INDEX membership_tiers_pkey ON membership_tiers USING btree (id)',
  },
  {
    table: 'memberships',
    name: 'gogopass_revenuecat_refresh',
    unique: false,
    primary: false,
    definition:
      "CREATE INDEX gogopass_revenuecat_refresh ON memberships USING btree (source, provider_environment, provider_entitlement_id, provider_product_id, last_verified_at NULLS FIRST, id) WHERE ((source = 'revenuecat'::text) AND (provider_app_user_id IS NOT NULL))",
  },
  {
    table: 'memberships',
    name: 'memberships_pkey',
    unique: true,
    primary: true,
    definition:
      'CREATE UNIQUE INDEX memberships_pkey ON memberships USING btree (id)',
  },
  {
    table: 'memberships',
    name: 'uniq_membership_user_id',
    unique: true,
    primary: false,
    definition:
      'CREATE UNIQUE INDEX uniq_membership_user_id ON memberships USING btree (user_id) NULLS NOT DISTINCT',
  },
];

describeLive(
  'memberships and membership_tiers on PostgreSQL (#6417 Part 6a)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(2);
      schema = await server.createSchema('memberships');
      if (!/^[a-z0-9_]+$/.test(schema)) {
        throw new Error('schema name is not a safe identifier');
      }
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".memberships, "${schema}".membership_tiers`,
      );
    });

    function memberships(): string {
      return `"${schema}".memberships`;
    }

    function tiers(): string {
      return `"${schema}".membership_tiers`;
    }

    async function insertMembership(row: MembershipRow): Promise<void> {
      await pool.query(
        `INSERT INTO ${memberships()} (
         id, user_id, tier_id, tier_assignment_started_at, status,
         start_date, end_date, cancelled_at, cancellation_reason, source,
         provider_app_user_id, provider_entitlement_id, provider_product_id,
         provider_store, provider_management_url, provider_environment,
         provider_status, will_renew, original_purchase_at, last_verified_at,
         provider_observed_at, benefits_terminated_at,
         provider_entitlement_periods, provider_snapshot_sha256,
         created_at, updated_at, stored_null_keys, extra
       ) VALUES (
         $1, $2, $3, $4::timestamptz, $5,
         $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10,
         $11, $12, $13,
         $14, $15, $16,
         $17, $18, $19::timestamptz, $20::timestamptz,
         $21::timestamptz, $22::timestamptz,
         $23::jsonb, $24,
         $25::timestamptz, $26::timestamptz, $27::text[], $28::jsonb
       )`,
        [
          row.id,
          row.user_id,
          row.tier_id,
          row.tier_assignment_started_at,
          row.status,
          row.start_date,
          row.end_date,
          row.cancelled_at,
          row.cancellation_reason,
          row.source,
          row.provider_app_user_id,
          row.provider_entitlement_id,
          row.provider_product_id,
          row.provider_store,
          row.provider_management_url,
          row.provider_environment,
          row.provider_status,
          row.will_renew,
          row.original_purchase_at,
          row.last_verified_at,
          row.provider_observed_at,
          row.benefits_terminated_at,
          row.provider_entitlement_periods === null
            ? null
            : JSON.stringify(row.provider_entitlement_periods),
          row.provider_snapshot_sha256,
          row.created_at,
          row.updated_at,
          row.stored_null_keys,
          row.extra === null ? null : JSON.stringify(row.extra),
        ],
      );
    }

    async function insertTier(row: TierRow): Promise<void> {
      await pool.query(
        `INSERT INTO ${tiers()} (
         id, name, price, currency, benefits, cashback_bonus_percent,
         is_active, sort_order, assignment_fence, extra, created_at, updated_at
       ) VALUES (
         $1, $2, $3::"${schema}".exact_decimal, $4, $5, $6::"${schema}".exact_decimal,
         $7, $8, $9, $10::jsonb, $11::timestamptz, $12::timestamptz
       )`,
        [
          row.id,
          row.name,
          row.price,
          row.currency,
          row.benefits,
          row.cashback_bonus_percent,
          row.is_active,
          row.sort_order,
          row.assignment_fence,
          row.extra === null ? null : JSON.stringify(row.extra),
          row.created_at,
          row.updated_at,
        ],
      );
    }

    async function readMemberships(): Promise<MembershipRow[]> {
      const result = await pool.query(
        `SELECT id, user_id, tier_id, status, cancellation_reason, source,
              provider_app_user_id, provider_entitlement_id,
              provider_product_id, provider_store, provider_management_url,
              provider_environment, provider_status, will_renew,
              provider_entitlement_periods, provider_snapshot_sha256,
              stored_null_keys, extra,
              to_char(tier_assignment_started_at AT TIME ZONE 'UTC', '${UTC_INSTANT}')
                AS tier_assignment_started_at,
              to_char(start_date AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS start_date,
              to_char(end_date AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS end_date,
              to_char(cancelled_at AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS cancelled_at,
              to_char(original_purchase_at AT TIME ZONE 'UTC', '${UTC_INSTANT}')
                AS original_purchase_at,
              to_char(last_verified_at AT TIME ZONE 'UTC', '${UTC_INSTANT}')
                AS last_verified_at,
              to_char(provider_observed_at AT TIME ZONE 'UTC', '${UTC_INSTANT}')
                AS provider_observed_at,
              to_char(benefits_terminated_at AT TIME ZONE 'UTC', '${UTC_INSTANT}')
                AS benefits_terminated_at,
              to_char(created_at AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS created_at,
              to_char(updated_at AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS updated_at
         FROM ${memberships()}
        ORDER BY id`,
      );
      return result.rows as MembershipRow[];
    }

    async function readTiers(): Promise<TierRow[]> {
      const result = await pool.query(
        `SELECT id, name, price::text AS price, currency, benefits,
              cashback_bonus_percent::text AS cashback_bonus_percent,
              is_active, sort_order, assignment_fence, extra,
              to_char(created_at AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS created_at,
              to_char(updated_at AT TIME ZONE 'UTC', '${UTC_INSTANT}') AS updated_at
         FROM ${tiers()}
        ORDER BY id`,
      );
      return result.rows as TierRow[];
    }

    async function seed(): Promise<void> {
      await insertMembership(FULL_MEMBERSHIP);
      await insertMembership(DECOY_MEMBERSHIP);
      await insertTier(FULL_TIER);
      await insertTier(DECOY_TIER);
    }

    /** The full rows, read back, before a refusal. Both tables, decoys included. */
    async function seedAndRead(): Promise<void> {
      await seed();
      expect(await readMemberships()).toEqual(SEEDED_MEMBERSHIPS);
      expect(await readTiers()).toEqual(SEEDED_TIERS);
    }

    async function expectSeedUnchanged(): Promise<void> {
      expect(await readMemberships()).toEqual(SEEDED_MEMBERSHIPS);
      expect(await readTiers()).toEqual(SEEDED_TIERS);
    }

    async function refused(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<unknown> {
      try {
        await pool.query(sql, params as unknown[]);
        return null;
      } catch (error) {
        return error;
      }
    }

    function expectRefusal(
      error: unknown,
      code: string,
      constraint: string,
    ): void {
      expect(sqlStateOf(error)).toBe(code);
      expect(uniqueViolationName(error)).toBe(constraint);
    }

    it('stores every column of both tables with a value no neighbour holds, and reads it back', async () => {
      await seedAndRead();
    });

    it('refuses a second membership of the same member with 23505 uniq_membership_user_id, and the other member stays', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${memberships()} (id, user_id) VALUES ($1, $2)`,
        [id('a', 4), FULL_MEMBERSHIP.user_id],
      );
      expectRefusal(error, '23505', 'uniq_membership_user_id');
      await expectSeedUnchanged();
    });

    it('refuses a user id that differs only by letter case with the hex check, and the lowercase member stays', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${memberships()} (id, user_id) VALUES ($1, $2)`,
        [id('a', 4), FULL_MEMBERSHIP.user_id.toUpperCase()],
      );
      expectRefusal(error, '23514', 'memberships_user_id_objectid');
      await expectSeedUnchanged();
    });

    it('refuses a user id that is a prefix of a stored member with the hex check, and the stored member stays', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${memberships()} (id, user_id) VALUES ($1, $2)`,
        [id('a', 4), FULL_MEMBERSHIP.user_id.slice(0, 23)],
      );
      expectRefusal(error, '23514', 'memberships_user_id_objectid');
      await expectSeedUnchanged();
    });

    it('refuses a membership id that is not 24 lowercase hex', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${memberships()} (id, user_id) VALUES ($1, $2)`,
        [id('a', 4).toUpperCase(), id('b', 4)],
      );
      expectRefusal(error, '23514', 'memberships_id_objectid');
      await expectSeedUnchanged();
    });

    it('refuses a membership tier_id that is not 24 lowercase hex, and a tier id that is not', async () => {
      await seedAndRead();
      const membership = await refused(
        `INSERT INTO ${memberships()} (id, user_id, tier_id) VALUES ($1, $2, $3)`,
        [id('a', 4), id('b', 4), id('c', 4).toUpperCase()],
      );
      expectRefusal(membership, '23514', 'memberships_tier_id_objectid');
      const tier = await refused(
        `INSERT INTO ${tiers()} (id, name) VALUES ($1, $2)`,
        [id('d', 4).toUpperCase(), 'Named'],
      );
      expectRefusal(tier, '23514', 'membership_tiers_id_objectid');
      await expectSeedUnchanged();
    });

    it('stores one membership with a null user_id, refuses a second with 23505, and stores a tier with no name', async () => {
      await seedAndRead();
      const names = await pool.query(
        `SELECT c.conname AS name
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1
          AND c.contype = 'n'
          AND t.relname IN ('memberships', 'membership_tiers')
        ORDER BY c.conname`,
        [schema],
      );
      expect(names.rows).toEqual([
        { name: 'membership_tiers_id_not_null' },
        { name: 'memberships_id_not_null' },
      ]);
      await pool.query(`INSERT INTO ${memberships()} (id) VALUES ($1)`, [
        id('a', 4),
      ]);
      const second = await refused(
        `INSERT INTO ${memberships()} (id) VALUES ($1)`,
        [id('a', 5)],
      );
      expectRefusal(second, '23505', 'uniq_membership_user_id');
      await pool.query(`INSERT INTO ${tiers()} (id) VALUES ($1)`, [id('d', 4)]);
      const stored = await readMemberships();
      expect(stored.find((row) => row.id === id('a', 4))?.user_id).toBeNull();
      expect(stored.map((row) => row.id)).toEqual([
        id('a', 1),
        id('a', 2),
        id('a', 4),
      ]);
      expect((await readTiers()).find((row) => row.id === id('d', 4))).toEqual({
        id: id('d', 4),
        name: null,
        price: null,
        currency: null,
        benefits: null,
        cashback_bonus_percent: null,
        is_active: null,
        sort_order: null,
        assignment_fence: null,
        extra: null,
        created_at: null,
        updated_at: null,
      });
    });

    it('stores expired and Cancelled as two statuses, and stores source RevenueCat', async () => {
      await seedAndRead();
      expect(SEEDED_MEMBERSHIPS.map((row) => row.status)).toEqual([
        'expired',
        'Cancelled',
      ]);
      const accepted = await refused(
        `INSERT INTO ${memberships()} (id, user_id, source) VALUES ($1, $2, 'RevenueCat')`,
        [id('a', 4), id('b', 4)],
      );
      expect(sqlStateOf(accepted)).toBeUndefined();
      const stored = await readMemberships();
      expect(stored.find((row) => row.id === id('a', 4))?.source).toBe(
        'RevenueCat',
      );
      expect(stored.filter((row) => row.id !== id('a', 4))).toEqual(
        SEEDED_MEMBERSHIPS,
      );
    });

    it('stores provider_environment Production, production, sandbox and null', async () => {
      await seedAndRead();
      expect(SEEDED_MEMBERSHIPS.map((row) => row.provider_environment)).toEqual(
        ['sandbox', null],
      );
      const accepted = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_environment)
         VALUES ($1, $2, 'Production')`,
        [id('a', 4), id('b', 4)],
      );
      expect(sqlStateOf(accepted)).toBeUndefined();
      await insertMembership({
        ...DECOY_MEMBERSHIP,
        id: id('a', 5),
        user_id: id('b', 5),
        provider_environment: 'production',
      });
      const stored = await readMemberships();
      expect(stored.map((row) => row.provider_environment)).toEqual([
        'sandbox',
        null,
        'Production',
        'production',
      ]);
    });

    it('stores an http management url and an empty one', async () => {
      await seedAndRead();
      const httpUrl = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_management_url)
         VALUES ($1, $2, 'http://manage.example.test/path')`,
        [id('a', 4), id('b', 4)],
      );
      expect(sqlStateOf(httpUrl)).toBeUndefined();
      const emptyUrl = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_management_url)
         VALUES ($1, $2, '')`,
        [id('a', 5), id('b', 5)],
      );
      expect(sqlStateOf(emptyUrl)).toBeUndefined();
      const stored = await readMemberships();
      expect(
        stored.find((row) => row.id === id('a', 4))?.provider_management_url,
      ).toBe('http://manage.example.test/path');
      expect(
        stored.find((row) => row.id === id('a', 5))?.provider_management_url,
      ).toBe('');
      expect(
        stored.filter((row) => row.id !== id('a', 4) && row.id !== id('a', 5)),
      ).toEqual(SEEDED_MEMBERSHIPS);
    });

    it('stores must-not-export, an empty sha256 and an upper-case digest', async () => {
      await seedAndRead();
      const plain = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_snapshot_sha256)
         VALUES ($1, $2, 'must-not-export')`,
        [id('a', 4), id('b', 4)],
      );
      expect(sqlStateOf(plain)).toBeUndefined();
      await insertMembership({
        ...DECOY_MEMBERSHIP,
        id: id('a', 5),
        user_id: id('b', 5),
        provider_snapshot_sha256: '',
      });
      await insertMembership({
        ...DECOY_MEMBERSHIP,
        id: id('a', 6),
        user_id: id('b', 6),
        provider_snapshot_sha256: SHA256.toUpperCase(),
      });
      const stored = await readMemberships();
      expect(
        stored.find((row) => row.id === id('a', 4))?.provider_snapshot_sha256,
      ).toBe('must-not-export');
      expect(
        stored.find((row) => row.id === id('a', 5))?.provider_snapshot_sha256,
      ).toBe('');
      expect(
        stored.find((row) => row.id === id('a', 6))?.provider_snapshot_sha256,
      ).toBe(SHA256.toUpperCase());
    });

    it('refuses a periods value that is not an array', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_entitlement_periods)
       VALUES ($1, $2, $3::jsonb)`,
        [
          id('a', 4),
          id('b', 4),
          JSON.stringify({ entitlement_id: 'gogopass' }),
        ],
      );
      expectRefusal(error, '23514', 'memberships_periods_array');
      await expectSeedUnchanged();
    });

    it('refuses a period whose environment or tier_id is not one the schema allows, and stores a partial period', async () => {
      await seedAndRead();
      const staging = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_entitlement_periods)
       VALUES ($1, $2, $3::jsonb)`,
        [id('a', 4), id('b', 4), JSON.stringify([{ environment: 'staging' }])],
      );
      expectRefusal(staging, '23514', 'memberships_periods_elements');
      const badTier = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_entitlement_periods)
       VALUES ($1, $2, $3::jsonb)`,
        [
          id('a', 4),
          id('b', 4),
          JSON.stringify([{ tier_id: 'not-an-object-id' }]),
        ],
      );
      expectRefusal(badTier, '23514', 'memberships_periods_elements');
      await expectSeedUnchanged();

      await insertMembership({
        ...DECOY_MEMBERSHIP,
        id: id('a', 6),
        user_id: id('b', 6),
        tier_id: null,
        start_date: null,
        end_date: null,
        tier_assignment_started_at: null,
        provider_entitlement_periods: [{ entitlement_id: 'gogopass' }],
      });
      const stored = await readMemberships();
      expect(
        stored.find((row) => row.id === id('a', 6))
          ?.provider_entitlement_periods,
      ).toEqual([{ entitlement_id: 'gogopass' }]);
      expect(stored.filter((row) => row.id !== id('a', 6))).toEqual(
        SEEDED_MEMBERSHIPS,
      );
    });

    it('keeps an empty periods array apart from a missing one, and applies no SQL default', async () => {
      await seedAndRead();
      await pool.query(
        `INSERT INTO ${memberships()} (id, user_id, provider_entitlement_periods)
       VALUES ($1, $2, '[]'::jsonb)`,
        [id('a', 7), id('b', 7)],
      );
      await pool.query(
        `INSERT INTO ${memberships()} (id, user_id) VALUES ($1, $2)`,
        [id('a', 8), id('b', 8)],
      );
      const stored = await readMemberships();
      const empty = stored.find((row) => row.id === id('a', 7));
      const missing = stored.find((row) => row.id === id('a', 8));
      expect(empty?.provider_entitlement_periods).toEqual([]);
      expect(missing?.provider_entitlement_periods).toBeNull();
      expect(missing).toEqual({
        id: id('a', 8),
        user_id: id('b', 8),
        tier_id: null,
        tier_assignment_started_at: null,
        status: null,
        start_date: null,
        end_date: null,
        cancelled_at: null,
        cancellation_reason: null,
        source: null,
        provider_app_user_id: null,
        provider_entitlement_id: null,
        provider_product_id: null,
        provider_store: null,
        provider_management_url: null,
        provider_environment: null,
        provider_status: null,
        will_renew: null,
        original_purchase_at: null,
        last_verified_at: null,
        provider_observed_at: null,
        benefits_terminated_at: null,
        provider_entitlement_periods: null,
        provider_snapshot_sha256: null,
        created_at: null,
        updated_at: null,
        stored_null_keys: null,
        extra: null,
      });
      expect(stored.filter((row) => row.id < id('a', 7))).toEqual(
        SEEDED_MEMBERSHIPS,
      );
    });

    it('clears one optional column and leaves every other stored value, decoys included', async () => {
      await seedAndRead();
      await pool.query(
        `UPDATE ${memberships()} SET provider_status = NULL WHERE id = $1`,
        [FULL_MEMBERSHIP.id],
      );
      const stored = await readMemberships();
      expect(stored).toEqual([
        { ...FULL_MEMBERSHIP, provider_status: null },
        DECOY_MEMBERSHIP,
      ]);
      expect(await readTiers()).toEqual(SEEDED_TIERS);
    });

    it('stores a tier with only an id and a name: price, currency, benefits, cashback, is_active, sort_order and the fence stay null', async () => {
      await seedAndRead();
      await pool.query(`INSERT INTO ${tiers()} (id, name) VALUES ($1, $2)`, [
        id('d', 8),
        'Bare',
      ]);
      const stored = await readTiers();
      expect(stored.find((row) => row.id === id('d', 8))).toEqual({
        id: id('d', 8),
        name: 'Bare',
        price: null,
        currency: null,
        benefits: null,
        cashback_bonus_percent: null,
        is_active: null,
        sort_order: null,
        assignment_fence: null,
        extra: null,
        created_at: null,
        updated_at: null,
      });
      expect(stored.filter((row) => row.id !== id('d', 8))).toEqual(
        SEEDED_TIERS,
      );
    });

    it('refuses an extra value that is not an object', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${tiers()} (id, name, extra) VALUES ($1, $2, $3::jsonb)`,
        [id('d', 4), 'Named', JSON.stringify(['not-an-object'])],
      );
      expectRefusal(error, '23514', 'membership_tiers_extra_object');
      await expectSeedUnchanged();
    });

    it('refuses Infinity on price and on cashback_bonus_percent with exact_decimal_finite', async () => {
      await seedAndRead();
      const price = await refused(
        `INSERT INTO ${tiers()} (id, name, price) VALUES ($1, $2, $3::"${schema}".exact_decimal)`,
        [id('d', 4), 'Named', 'Infinity'],
      );
      expectRefusal(price, '23514', 'exact_decimal_finite');
      const bonus = await refused(
        `INSERT INTO ${tiers()} (id, name, cashback_bonus_percent)
       VALUES ($1, $2, $3::"${schema}".exact_decimal)`,
        [id('d', 4), 'Named', 'NaN'],
      );
      expectRefusal(bonus, '23514', 'exact_decimal_finite');
      await expectSeedUnchanged();
    });

    it('refuses a fractional assignment_fence (22P02) and stores the integer 41', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${tiers()} (id, name, assignment_fence)
       VALUES ($1, $2, $3::integer)`,
        [id('d', 4), 'Named', '1.5'],
      );
      expect(sqlStateOf(error)).toBe('22P02');
      expect(uniqueViolationName(error)).toBeUndefined();
      expect(
        (await readTiers()).find((row) => row.id === FULL_TIER.id)
          ?.assignment_fence,
      ).toBe(41);
      await expectSeedUnchanged();
    });

    it('keeps uniq_membership_user_id unique on user_id, and gogopass_revenuecat_refresh partial and not unique', async () => {
      await seedAndRead();
      const indexes = await pool.query(
        `SELECT c.relname AS name, i.indisunique AS unique,
              pg_get_indexdef(c.oid) AS definition
         FROM pg_class c
         JOIN pg_index i ON i.indexrelid = c.oid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1
          AND t.relname = 'memberships'
          AND c.relname IN ('uniq_membership_user_id', 'gogopass_revenuecat_refresh')
        ORDER BY c.relname`,
        [schema],
      );
      const defs = (
        indexes.rows as Array<{
          name: string;
          unique: boolean;
          definition: string;
        }>
      ).map((row) => ({
        name: row.name,
        unique: row.unique,
        definition: row.definition
          .replaceAll(`"${schema}".`, '')
          .replaceAll(`${schema}.`, ''),
      }));
      expect(defs).toEqual([
        {
          name: 'gogopass_revenuecat_refresh',
          unique: false,
          definition: expect.stringContaining(
            '(source, provider_environment, provider_entitlement_id, provider_product_id, last_verified_at NULLS FIRST, id)',
          ),
        },
        {
          name: 'uniq_membership_user_id',
          unique: true,
          definition: expect.stringContaining('(user_id)'),
        },
      ]);
      const refresh = defs.find(
        (row) => row.name === 'gogopass_revenuecat_refresh',
      );
      expect(refresh?.definition).toContain(`source = 'revenuecat'::text`);
      expect(refresh?.definition).toContain('provider_app_user_id IS NOT NULL');
      expect(refresh?.definition).toContain(' AND ');
      expect(refresh?.definition).not.toContain(' OR ');
      expect(refresh?.definition).not.toMatch(/UNIQUE/i);
      const memberKey = defs.find(
        (row) => row.name === 'uniq_membership_user_id',
      );
      expect(memberKey?.definition).toContain('NULLS NOT DISTINCT');
      expect(memberKey?.definition).not.toContain('WHERE');

      await insertMembership({
        ...FULL_MEMBERSHIP,
        id: id('a', 9),
        user_id: id('b', 9),
      });
      await insertMembership({
        ...FULL_MEMBERSHIP,
        id: id('a', 10),
        user_id: id('b', 10),
        provider_app_user_id: null,
      });
      await insertMembership({
        ...DECOY_MEMBERSHIP,
        id: id('a', 11),
        user_id: id('b', 11),
        source: 'revenuecat',
        provider_app_user_id: null,
      });
      const stored = await readMemberships();
      expect(stored.map((row) => row.id)).toEqual([
        id('a', 1),
        id('a', 2),
        id('a', 9),
        id('a', 10),
        id('a', 11),
      ]);
    });

    it('stores assignment_fence as a nullable integer with no default', async () => {
      await seedAndRead();
      const columns = await pool.query(
        `SELECT format_type(a.atttypid, a.atttypmod) AS type,
              a.attnotnull AS not_null,
              pg_get_expr(d.adbin, d.adrelid) AS default
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         LEFT JOIN pg_attrdef d
           ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1
          AND t.relname = 'membership_tiers'
          AND a.attname = 'assignment_fence'`,
        [schema],
      );
      expect(columns.rows).toEqual([
        { type: 'integer', not_null: false, default: null },
      ]);
    });

    it('stores price and cashback_bonus_percent as exact_decimal', async () => {
      await seedAndRead();
      const columns = await pool.query(
        `SELECT a.attname AS name, ty.typname AS type
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
        WHERE n.nspname = $1
          AND t.relname = 'membership_tiers'
          AND a.attname IN ('price', 'cashback_bonus_percent')
        ORDER BY a.attname`,
        [schema],
      );
      expect(columns.rows).toEqual([
        { name: 'cashback_bonus_percent', type: 'exact_decimal' },
        { name: 'price', type: 'exact_decimal' },
      ]);
    });

    it('collates every text column with C', async () => {
      await seedAndRead();
      const columns = await pool.query(
        `SELECT t.relname AS table, a.attname AS name, co.collname AS collation
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
        WHERE n.nspname = $1
          AND t.relname IN ('memberships', 'membership_tiers')
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND ty.typname = 'text'
        ORDER BY t.relname, a.attnum`,
        [schema],
      );
      expect(columns.rows.length).toBeGreaterThan(0);
      expect(
        (columns.rows as Array<{ collation: string }>).every(
          (row) => row.collation === 'C',
        ),
      ).toBe(true);
    });

    it('gives no column a SQL default', async () => {
      const defaults = await pool.query(
        `SELECT t.relname AS table, a.attname AS name,
              pg_get_expr(d.adbin, d.adrelid) AS default
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1
          AND t.relname IN ('memberships', 'membership_tiers')`,
        [schema],
      );
      expect(defaults.rows).toEqual([]);
    });

    it('refuses a second row with the same primary key on each table', async () => {
      await seedAndRead();
      const membership = await refused(
        `INSERT INTO ${memberships()} (id, user_id) VALUES ($1, $2)`,
        [FULL_MEMBERSHIP.id, id('b', 4)],
      );
      expectRefusal(membership, '23505', 'memberships_pkey');
      const tier = await refused(
        `INSERT INTO ${tiers()} (id, name) VALUES ($1, $2)`,
        [FULL_TIER.id, 'Other'],
      );
      expectRefusal(tier, '23505', 'membership_tiers_pkey');
      await expectSeedUnchanged();
    });

    it('refuses a 25-character user id, and a period tier_id that is not 24 lowercase hex', async () => {
      await seedAndRead();
      const longId = await refused(
        `INSERT INTO ${memberships()} (id, user_id) VALUES ($1, $2)`,
        [id('a', 4), `${id('b', 4)}a`],
      );
      expectRefusal(longId, '23514', 'memberships_user_id_objectid');
      const upper = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_entitlement_periods)
         VALUES ($1, $2, $3::jsonb)`,
        [
          id('a', 4),
          id('b', 4),
          JSON.stringify([{ tier_id: id('c', 4).toUpperCase() }]),
        ],
      );
      expectRefusal(upper, '23514', 'memberships_periods_elements');
      const numberTier = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_entitlement_periods)
         VALUES ($1, $2, $3::jsonb)`,
        [id('a', 4), id('b', 4), JSON.stringify([{ tier_id: 1 }])],
      );
      expectRefusal(numberTier, '23514', 'memberships_periods_elements');
      const longTier = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_entitlement_periods)
         VALUES ($1, $2, $3::jsonb)`,
        [
          id('a', 4),
          id('b', 4),
          JSON.stringify([{ tier_id: `${id('c', 4)}a` }]),
        ],
      );
      expectRefusal(longTier, '23514', 'memberships_periods_elements');
      await expectSeedUnchanged();
    });

    it('keeps a stored null apart from a missing field for the four GoGoPass answers', async () => {
      await seedAndRead();
      const keys = [
        'end_date',
        'original_purchase_at',
        'provider_store',
        'will_renew',
      ];
      await insertMembership({
        ...DECOY_MEMBERSHIP,
        id: id('a', 4),
        user_id: id('b', 4),
        end_date: null,
        original_purchase_at: null,
        provider_store: null,
        will_renew: null,
        stored_null_keys: keys,
      });
      await insertMembership({
        ...DECOY_MEMBERSHIP,
        id: id('a', 5),
        user_id: id('b', 5),
        end_date: null,
        original_purchase_at: null,
        provider_store: null,
        will_renew: null,
        stored_null_keys: null,
      });
      const stored = await readMemberships();
      const marked = stored.find((row) => row.id === id('a', 4));
      const missing = stored.find((row) => row.id === id('a', 5));
      expect(marked?.stored_null_keys).toEqual(keys);
      expect(marked?.end_date).toBeNull();
      expect(marked?.will_renew).toBeNull();
      expect(missing?.stored_null_keys).toBeNull();
      expect(missing?.provider_store).toBeNull();
      const clash = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_store, stored_null_keys)
         VALUES ($1, $2, 'app_store', ARRAY['provider_store'])`,
        [id('a', 6), id('b', 6)],
      );
      expectRefusal(clash, '23514', 'memberships_provider_store_stored_null');
      const unknown = await refused(
        `INSERT INTO ${memberships()} (id, user_id, stored_null_keys)
         VALUES ($1, $2, ARRAY['status'])`,
        [id('a', 7), id('b', 7)],
      );
      expectRefusal(unknown, '23514', 'memberships_stored_null_keys_known');
      expect(
        (await readMemberships()).filter(
          (row) => row.id !== id('a', 4) && row.id !== id('a', 5),
        ),
      ).toEqual(SEEDED_MEMBERSHIPS);
    });

    it('stores a membership extra environment and a fractional sort_order past int4', async () => {
      await seedAndRead();
      await insertMembership({
        ...DECOY_MEMBERSHIP,
        id: id('a', 4),
        user_id: id('b', 4),
        extra: { environment: 'production' },
      });
      const extra = await refused(
        `INSERT INTO ${memberships()} (id, user_id, extra) VALUES ($1, $2, $3::jsonb)`,
        [id('a', 5), id('b', 5), JSON.stringify(['not-an-object'])],
      );
      expectRefusal(extra, '23514', 'memberships_extra_object');
      await pool.query(
        `INSERT INTO ${tiers()} (id, name, sort_order) VALUES ($1, 'Fraction', $2)`,
        [id('d', 9), 1.5],
      );
      await pool.query(
        `INSERT INTO ${tiers()} (id, name, sort_order) VALUES ($1, 'Wide', $2)`,
        [id('d', 10), 2147483648],
      );
      const membershipsStored = await readMemberships();
      expect(
        membershipsStored.find((row) => row.id === id('a', 4))?.extra,
      ).toEqual({
        environment: 'production',
      });
      const tiersStored = await readTiers();
      expect(tiersStored.find((row) => row.id === id('d', 9))?.sort_order).toBe(
        1.5,
      );
      expect(
        tiersStored.find((row) => row.id === id('d', 10))?.sort_order,
      ).toBe(2147483648);
    });

    it('pins every column, check and index definition', async () => {
      const columns = await pool.query(
        `SELECT t.relname AS table, a.attname AS name,
                CASE WHEN ty.typtype = 'd' THEN ty.typname::text
                     ELSE format_type(a.atttypid, a.atttypmod) END AS type,
                a.attnotnull AS not_null
           FROM pg_attribute a
           JOIN pg_class t ON t.oid = a.attrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           JOIN pg_type ty ON ty.oid = a.atttypid
          WHERE n.nspname = $1
            AND t.relname IN ('memberships', 'membership_tiers')
            AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY t.relname, a.attnum`,
        [schema],
      );
      const checks = await pool.query(
        `SELECT t.relname AS table, c.conname AS name,
                pg_get_constraintdef(c.oid, true) AS definition
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1
            AND t.relname IN ('memberships', 'membership_tiers')
            AND c.contype = 'c'
          ORDER BY t.relname, c.conname`,
        [schema],
      );
      const indexes = await pool.query(
        `SELECT t.relname AS table, ic.relname AS name, i.indisunique AS unique,
                i.indisprimary AS primary,
                pg_get_indexdef(ic.oid) AS definition
           FROM pg_index i
           JOIN pg_class ic ON ic.oid = i.indexrelid
           JOIN pg_class t ON t.oid = i.indrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1
            AND t.relname IN ('memberships', 'membership_tiers')
          ORDER BY t.relname, ic.relname`,
        [schema],
      );
      const strip = (definition: string) =>
        definition.replaceAll(`"${schema}".`, '').replaceAll(`${schema}.`, '');
      const indexRows = (indexes.rows as Array<{ definition: string }>).map(
        (row) => ({ ...row, definition: strip(row.definition) }),
      );
      expect(columns.rows).toEqual(CATALOG_COLUMNS);
      expect(checks.rows).toEqual(CATALOG_CHECKS);
      expect(indexRows).toEqual(CATALOG_INDEXES);
    });
  },
);
