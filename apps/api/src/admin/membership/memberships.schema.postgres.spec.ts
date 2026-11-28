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
         created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4::timestamptz, $5,
         $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10,
         $11, $12, $13,
         $14, $15, $16,
         $17, $18, $19::timestamptz, $20::timestamptz,
         $21::timestamptz, $22::timestamptz,
         $23::jsonb, $24,
         $25::timestamptz, $26::timestamptz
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

    it('refuses a membership with no user_id (23502) and a tier with no name (23502)', async () => {
      await seedAndRead();
      // A not-null violation carries no constraint field (only a unique
      // violation does). The name is the catalog's; the refusal is the SQLSTATE
      // and the rows that stay.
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
        { name: 'membership_tiers_name_not_null' },
        { name: 'memberships_id_not_null' },
        { name: 'memberships_user_id_not_null' },
      ]);
      const membership = await refused(
        `INSERT INTO ${memberships()} (id) VALUES ($1)`,
        [id('a', 4)],
      );
      expect(sqlStateOf(membership)).toBe('23502');
      expect(uniqueViolationName(membership)).toBeUndefined();
      const tier = await refused(`INSERT INTO ${tiers()} (id) VALUES ($1)`, [
        id('d', 4),
      ]);
      expect(sqlStateOf(tier)).toBe('23502');
      expect(uniqueViolationName(tier)).toBeUndefined();
      await expectSeedUnchanged();
    });

    it('stores Cancelled and cancelled as two statuses, and refuses source Revenuecat', async () => {
      await seedAndRead();
      expect(SEEDED_MEMBERSHIPS.map((row) => row.status)).toEqual([
        'expired',
        'Cancelled',
      ]);
      const error = await refused(
        `INSERT INTO ${memberships()} (id, user_id, source) VALUES ($1, $2, $3)`,
        [id('a', 4), id('b', 4), 'Revenuecat'],
      );
      expectRefusal(error, '23514', 'memberships_source_known');
      await expectSeedUnchanged();
    });

    it('refuses provider_environment Production and stores production, sandbox and null', async () => {
      await seedAndRead();
      expect(SEEDED_MEMBERSHIPS.map((row) => row.provider_environment)).toEqual(
        ['sandbox', null],
      );
      const bad = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_environment)
       VALUES ($1, $2, 'Production')`,
        [id('a', 4), id('b', 4)],
      );
      expectRefusal(bad, '23514', 'memberships_provider_environment_known');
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
        'production',
      ]);
    });

    it('refuses a management url that does not start with https://', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_management_url)
       VALUES ($1, $2, $3)`,
        [id('a', 4), id('b', 4), 'http://manage.example.test/path'],
      );
      expectRefusal(
        error,
        '23514',
        'memberships_provider_management_url_https',
      );
      await expectSeedUnchanged();
    });

    it('refuses a snapshot sha256 that is not 64 lowercase hex, including must-not-export', async () => {
      await seedAndRead();
      const error = await refused(
        `INSERT INTO ${memberships()} (id, user_id, provider_snapshot_sha256)
       VALUES ($1, $2, $3)`,
        [id('a', 4), id('b', 4), 'must-not-export'],
      );
      expectRefusal(error, '23514', 'memberships_provider_snapshot_sha256_hex');
      await expectSeedUnchanged();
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
            '(source, provider_environment, provider_entitlement_id, provider_product_id, last_verified_at, id)',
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
      expect(refresh?.definition).not.toMatch(/UNIQUE/i);
      expect(
        defs.find((row) => row.name === 'uniq_membership_user_id')?.definition,
      ).not.toContain('WHERE');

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
  },
);
