import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { applyAllMigrations } from './money-core.testing';

/**
 * #6413 Part 5b: the `affiliate_mint_reservations` table, DDL only.
 *
 * Every CHECK refusal, the primary key, the partial expiry index and the
 * stuck-sweep index is pinned by a SQLSTATE, a constraint or index name, and
 * the rows left in the table. There is no adapter.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[affiliate mint reservations schema] skipped: ${skipReason}`);
}

const TABLE = 'affiliate_mint_reservations';
const STATUS_CHECK = 'affiliate_mint_reservations_status';
const FAILURE_CHECK = 'affiliate_mint_reservations_failure_code';
const SOURCE_CHECK = 'affiliate_mint_reservations_source';
const USER_CHECK = 'affiliate_mint_reservations_user_id_objectid';
const ID_CHECK = 'affiliate_mint_reservations_id_present';
const USER_NULL = 'affiliate_mint_reservations_user_id_not_null';
const PRIMARY_KEY = 'affiliate_mint_reservations_pkey';
const EXPIRY_INDEX = 'affiliate_mint_reservation_safe_expiry_v3';
const STUCK_INDEX = 'affiliate_mint_reservation_stuck_sweep_v1';
const EXPIRY_PREDICATE =
  "(status = ANY (ARRAY['reserved'::text, 'committed'::text, 'pre_mint_failed'::text, 'provider_rejected'::text]))";

const STATUSES = [
  'reserved',
  'pre_mint_failed',
  'provider_started',
  'provider_rejected',
  'provider_succeeded',
  'committed',
] as const;

const FAILURE_CODES = [
  'upstream_auth_failed',
  'provider_program_unavailable',
  'provider_offer_not_found',
  'provider_rate_limited',
  'provider_rejected',
  'provider_untrusted_tracking_url',
] as const;

const OWNER_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const OWNER_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

const TIME_COLUMNS = [
  'lease_expires_at',
  'provider_started_at',
  'provider_succeeded_at',
  'provider_rejected_at',
  'committed_at',
  'pre_mint_failed_at',
  'expires_at',
  'created_at',
  'updated_at',
  'ops_alerted_at',
] as const;

const INSTANTS: Record<(typeof TIME_COLUMNS)[number], string> = {
  lease_expires_at: '2026-03-15T17:04:05.006Z',
  provider_started_at: '2026-03-15T17:04:05.107Z',
  provider_succeeded_at: '2026-03-15T17:04:05.208Z',
  provider_rejected_at: '2026-03-15T17:04:05.309Z',
  committed_at: '2026-03-15T17:04:05.410Z',
  pre_mint_failed_at: '2026-03-15T17:04:05.511Z',
  expires_at: '2026-06-13T17:04:05.612Z',
  created_at: '2026-03-15T17:04:05.713Z',
  updated_at: '2026-03-15T17:04:05.814Z',
  ops_alerted_at: '2026-03-15T17:04:05.915Z',
};

type TimeColumn = (typeof TIME_COLUMNS)[number];

interface StoredRow {
  id: string;
  source: string | null;
  user_id: string;
  offer_id: string | null;
  merchant_id: string | null;
  destination_hash: string | null;
  destination_url: string | null;
  status: string | null;
  owner_token: string | null;
  attempt_token: string | null;
  lease_expires_at: string | null;
  provider_started_at: string | null;
  provider_succeeded_at: string | null;
  provider_rejected_at: string | null;
  provider_status_code: number | null;
  committed_at: string | null;
  pre_mint_failed_at: string | null;
  failure_code: string | null;
  tracked_deeplink: string | null;
  expires_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  ops_alerted_at: string | null;
}

type InsertRow = {
  [K in keyof StoredRow]?: K extends TimeColumn
    ? string | null
    : StoredRow[K] | null;
};

const SELECT_LIST = `
  id,
  source,
  user_id,
  offer_id::text AS offer_id,
  merchant_id::text AS merchant_id,
  destination_hash,
  destination_url,
  status,
  owner_token,
  attempt_token,
  to_char(lease_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS lease_expires_at,
  to_char(provider_started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS provider_started_at,
  to_char(provider_succeeded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS provider_succeeded_at,
  to_char(provider_rejected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS provider_rejected_at,
  provider_status_code,
  to_char(committed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS committed_at,
  to_char(pre_mint_failed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS pre_mint_failed_at,
  failure_code,
  tracked_deeplink,
  to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
  to_char(ops_alerted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ops_alerted_at
`;

function blank(over: InsertRow = {}): StoredRow {
  const row: StoredRow = {
    id: 'row',
    source: null,
    user_id: OWNER_A,
    offer_id: null,
    merchant_id: null,
    destination_hash: null,
    destination_url: null,
    status: null,
    owner_token: null,
    attempt_token: null,
    lease_expires_at: null,
    provider_started_at: null,
    provider_succeeded_at: null,
    provider_rejected_at: null,
    provider_status_code: null,
    committed_at: null,
    pre_mint_failed_at: null,
    failure_code: null,
    tracked_deeplink: null,
    expires_at: null,
    created_at: null,
    updated_at: null,
    ops_alerted_at: null,
  };
  return { ...row, ...over } as StoredRow;
}

describeLive(
  'affiliate_mint_reservations on PostgreSQL (#6413 Part 5b)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(2);
      schema = await server.createSchema('mintreservations');
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    async function insert(row: InsertRow): Promise<void> {
      const columns = Object.keys(row);
      const values = columns.map((column, index) => {
        if ((TIME_COLUMNS as readonly string[]).includes(column)) {
          return `$${index + 1}::timestamptz`;
        }
        if (column === 'offer_id' || column === 'merchant_id') {
          return `$${index + 1}::bigint`;
        }
        return `$${index + 1}`;
      });
      await pool.query(
        `INSERT INTO "${schema}".${TABLE} (${columns.join(', ')})
       VALUES (${values.join(', ')})`,
        columns.map((column) => row[column as keyof InsertRow]),
      );
    }

    async function count(): Promise<number> {
      const result = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "${schema}".${TABLE}`,
      );
      return result.rows[0].n;
    }

    async function rows(): Promise<StoredRow[]> {
      const result = await pool.query<StoredRow>(
        `SELECT ${SELECT_LIST} FROM "${schema}".${TABLE} ORDER BY id`,
      );
      return result.rows;
    }

    async function indexes(): Promise<
      Array<{
        name: string;
        is_unique: boolean;
        columns: string[];
        predicate: string | null;
      }>
    > {
      const result = await pool.query<{
        name: string;
        is_unique: boolean;
        columns: string[];
        predicate: string | null;
      }>(
        `SELECT c.relname AS name,
              i.indisunique AS is_unique,
              (
                SELECT coalesce(
                         array_agg(a.attname::text ORDER BY cols.ordinality),
                         ARRAY[]::text[]
                       )
                  FROM unnest(i.indkey) WITH ORDINALITY AS cols(attnum, ordinality)
                  JOIN pg_attribute a
                    ON a.attrelid = t.oid AND a.attnum = cols.attnum
                 WHERE cols.attnum <> 0
              ) AS columns,
              pg_get_expr(i.indpred, i.indrelid) AS predicate
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = $2
        ORDER BY c.relname`,
        [schema, TABLE],
      );
      return result.rows;
    }

    it('stores each of the six statuses and counts the rows', async () => {
      const outcomes: Array<{ status: string; code: string | null }> = [];
      for (const status of STATUSES) {
        const error = await insert({
          id: `status-${status}`,
          user_id: OWNER_A,
          status,
        }).then(
          () => null,
          (caught: { code?: string }) => caught,
        );
        outcomes.push({ status, code: error?.code ?? null });
      }
      expect(outcomes).toEqual(
        STATUSES.map((status) => ({ status, code: null })),
      );
      expect(await count()).toBe(STATUSES.length);
      const stored = (await rows()).map((row) => [row.id, row.status]);
      const expected = STATUSES.map((status) => [`status-${status}`, status]);
      expected.sort((left, right) => (left[0] < right[0] ? -1 : 1));
      expect(stored).toEqual(expected);
    });

    it('refuses status Reserved and leaves the decoy', async () => {
      await insert({
        id: 'decoy-provider-started',
        user_id: OWNER_B,
        status: 'provider_started',
      });
      expect(await count()).toBe(1);
      await expect(
        insert({ id: 'case-status', user_id: OWNER_A, status: 'Reserved' }),
      ).rejects.toMatchObject({ code: '23514', constraint: STATUS_CHECK });
      expect(await count()).toBe(1);
      expect(await rows()).toEqual([
        blank({
          id: 'decoy-provider-started',
          user_id: OWNER_B,
          status: 'provider_started',
        }),
      ]);
    });

    it('refuses the status prefix reservedX', async () => {
      await insert({ id: 'kept', user_id: OWNER_A, status: 'reserved' });
      expect(await count()).toBe(1);
      await expect(
        insert({ id: 'prefix-status', user_id: OWNER_B, status: 'reservedX' }),
      ).rejects.toMatchObject({ code: '23514', constraint: STATUS_CHECK });
      expect(await count()).toBe(1);
      expect((await rows()).map((row) => row.id)).toEqual(['kept']);
    });

    it('stores each of the six failure codes and counts the rows', async () => {
      const outcomes: Array<{ code: string; sql: string | null }> = [];
      for (const failureCode of FAILURE_CODES) {
        const error = await insert({
          id: `fail-${failureCode}`,
          user_id: OWNER_A,
          failure_code: failureCode,
        }).then(
          () => null,
          (caught: { code?: string }) => caught,
        );
        outcomes.push({ code: failureCode, sql: error?.code ?? null });
      }
      expect(outcomes).toEqual(
        FAILURE_CODES.map((failureCode) => ({ code: failureCode, sql: null })),
      );
      expect(await count()).toBe(FAILURE_CODES.length);
      expect((await rows()).map((row) => row.failure_code).sort()).toEqual(
        [...FAILURE_CODES].sort(),
      );
    });

    it('refuses failure_code Provider_rejected and leaves the decoy', async () => {
      await insert({
        id: 'decoy-code',
        user_id: OWNER_B,
        failure_code: 'provider_rejected',
      });
      expect(await count()).toBe(1);
      await expect(
        insert({
          id: 'case-code',
          user_id: OWNER_A,
          failure_code: 'Provider_rejected',
        }),
      ).rejects.toMatchObject({ code: '23514', constraint: FAILURE_CHECK });
      expect(await count()).toBe(1);
      expect(await rows()).toEqual([
        blank({
          id: 'decoy-code',
          user_id: OWNER_B,
          failure_code: 'provider_rejected',
        }),
      ]);
    });

    it('refuses source Involve and stores a missing source as null', async () => {
      await insert({ id: 'src-missing', user_id: OWNER_A });
      expect(await count()).toBe(1);
      await expect(
        insert({ id: 'src-case', user_id: OWNER_B, source: 'Involve' }),
      ).rejects.toMatchObject({ code: '23514', constraint: SOURCE_CHECK });
      await insert({ id: 'src-involve', user_id: OWNER_B, source: 'involve' });
      expect(await count()).toBe(2);
      expect(await rows()).toEqual([
        blank({ id: 'src-involve', user_id: OWNER_B, source: 'involve' }),
        blank({ id: 'src-missing', user_id: OWNER_A, source: null }),
      ]);
    });

    it.each([
      ['uppercase hex', 'AAAAAAAAAAAAAAAAAAAAAAAA'],
      ['23 hex characters', 'aaaaaaaaaaaaaaaaaaaaaaa'],
      ['a longer prefix', `${OWNER_A}ff`],
    ])('refuses a user_id that is %s', async (label, userId) => {
      await expect(
        insert({ id: `bad-user-${label}`, user_id: userId }),
      ).rejects.toMatchObject({ code: '23514', constraint: USER_CHECK });
      expect(await count()).toBe(0);
    });

    it('refuses a null user_id', async () => {
      const error = await insert({ id: 'no-user', user_id: null }).then(
        () => null,
        (caught: { code?: string; constraint?: string }) => caught,
      );
      expect(error?.code).toBe('23502');
      if (error?.constraint !== undefined) {
        expect(error.constraint).toBe(USER_NULL);
      }
      expect(await count()).toBe(0);
      const named = await pool.query<{ conname: string }>(
        `SELECT c.conname
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = $2 AND c.conname = $3`,
        [schema, TABLE, USER_NULL],
      );
      expect(named.rows).toEqual([{ conname: USER_NULL }]);
    });

    it('refuses an empty id', async () => {
      await expect(insert({ id: '', user_id: OWNER_A })).rejects.toMatchObject({
        code: '23514',
        constraint: ID_CHECK,
      });
      expect(await count()).toBe(0);
    });

    it('refuses a duplicate id and keeps the first owner', async () => {
      await insert({ id: 'same-id', user_id: OWNER_A, status: 'reserved' });
      expect(await count()).toBe(1);
      await expect(
        insert({ id: 'same-id', user_id: OWNER_B, status: 'committed' }),
      ).rejects.toMatchObject({ code: '23505', constraint: PRIMARY_KEY });
      expect(await count()).toBe(1);
      expect(await rows()).toEqual([
        blank({ id: 'same-id', user_id: OWNER_A, status: 'reserved' }),
      ]);
    });

    it('keeps two ids that differ only by letter case', async () => {
      await insert({ id: 'Mint-Key', user_id: OWNER_A, status: 'reserved' });
      expect(await count()).toBe(1);
      await insert({ id: 'mint-key', user_id: OWNER_B, status: 'committed' });
      expect(await count()).toBe(2);
      expect(await rows()).toEqual([
        blank({ id: 'Mint-Key', user_id: OWNER_A, status: 'reserved' }),
        blank({ id: 'mint-key', user_id: OWNER_B, status: 'committed' }),
      ]);
    });

    it('keeps every lease and state time as the same UTC instant', async () => {
      await insert({ id: 'times', user_id: OWNER_A, ...INSTANTS });
      expect(await count()).toBe(1);
      const row = (await rows())[0];
      expect(row.lease_expires_at).toBe(INSTANTS.lease_expires_at);
      expect(row.provider_started_at).toBe(INSTANTS.provider_started_at);
      expect(row.provider_succeeded_at).toBe(INSTANTS.provider_succeeded_at);
      expect(row.provider_rejected_at).toBe(INSTANTS.provider_rejected_at);
      expect(row.committed_at).toBe(INSTANTS.committed_at);
      expect(row.pre_mint_failed_at).toBe(INSTANTS.pre_mint_failed_at);
      expect(row.expires_at).toBe(INSTANTS.expires_at);
      expect(row.created_at).toBe(INSTANTS.created_at);
      expect(row.updated_at).toBe(INSTANTS.updated_at);
      expect(row.ops_alerted_at).toBe(INSTANTS.ops_alerted_at);
    });

    it('stores every column with a value no other column holds', async () => {
      const written: InsertRow = {
        id: 'row-id-alpha',
        source: 'involve',
        user_id: OWNER_A,
        offer_id: '101',
        merchant_id: '202',
        destination_hash: 'hash-delta',
        destination_url: 'https://dest.example/delta',
        status: 'provider_succeeded',
        owner_token: 'owner-echo',
        attempt_token: 'attempt-foxtrot',
        provider_status_code: 418,
        failure_code: 'provider_rate_limited',
        tracked_deeplink: 'https://track.example/golf',
        ...INSTANTS,
      };
      await insert({
        id: 'decoy-other-owner',
        user_id: OWNER_B,
        status: 'provider_started',
        offer_id: '7',
        expires_at: '2026-01-02T03:04:05.006Z',
      });
      expect(await count()).toBe(1);
      await insert(written);
      expect(await count()).toBe(2);
      const stored = await rows();
      expect(stored).toEqual([
        blank({
          id: 'decoy-other-owner',
          user_id: OWNER_B,
          status: 'provider_started',
          offer_id: '7',
          expires_at: '2026-01-02T03:04:05.006Z',
        }),
        blank(written),
      ]);
      const values = Object.values(stored[1]).map((value) => String(value));
      expect(new Set(values).size).toBe(values.length);
    });

    it('stores a row with only id and user_id as nulls, with no defaults', async () => {
      await insert({ id: 'only-required', user_id: OWNER_A });
      expect(await count()).toBe(1);
      expect(await rows()).toEqual([
        blank({ id: 'only-required', user_id: OWNER_A }),
      ]);
    });

    it('keeps a provider_started row outside the expiry index', async () => {
      await insert({
        id: 'decoy-provider-started',
        user_id: OWNER_B,
        status: 'provider_started',
        expires_at: '2026-01-02T03:04:05.006Z',
        offer_id: '7',
      });
      expect(await count()).toBe(1);
      await insert({
        id: 'wanted-reserved',
        user_id: OWNER_A,
        status: 'reserved',
        expires_at: '2026-04-05T06:07:08.009Z',
        offer_id: '8',
      });
      expect(await count()).toBe(2);
      const inside = await pool.query<{ id: string }>(
        `SELECT id FROM "${schema}".${TABLE}
        WHERE status IN (
          'reserved', 'committed', 'pre_mint_failed', 'provider_rejected'
        )
        ORDER BY id`,
      );
      expect(inside.rows.map((row) => row.id)).toEqual(['wanted-reserved']);
      expect(await rows()).toEqual([
        blank({
          id: 'decoy-provider-started',
          user_id: OWNER_B,
          status: 'provider_started',
          expires_at: '2026-01-02T03:04:05.006Z',
          offer_id: '7',
        }),
        blank({
          id: 'wanted-reserved',
          user_id: OWNER_A,
          status: 'reserved',
          expires_at: '2026-04-05T06:07:08.009Z',
          offer_id: '8',
        }),
      ]);
      const expiry = (await indexes()).find(
        (index) => index.name === EXPIRY_INDEX,
      );
      expect(expiry).toEqual({
        name: EXPIRY_INDEX,
        is_unique: false,
        columns: ['expires_at'],
        predicate: EXPIRY_PREDICATE,
      });
    });

    it('builds the stuck-sweep index on status, lease_expires_at, ops_alerted_at', async () => {
      await insert({
        id: 'stuck-decoy',
        user_id: OWNER_B,
        status: 'reserved',
        lease_expires_at: '2026-02-02T02:02:02.002Z',
        ops_alerted_at: '2026-02-02T02:02:03.003Z',
      });
      expect(await count()).toBe(1);
      await insert({
        id: 'stuck-wanted',
        user_id: OWNER_A,
        status: 'provider_started',
        lease_expires_at: '2026-02-01T01:01:01.001Z',
      });
      expect(await count()).toBe(2);
      expect(await rows()).toHaveLength(2);
      const stuck = (await indexes()).find(
        (index) => index.name === STUCK_INDEX,
      );
      expect(stuck).toEqual({
        name: STUCK_INDEX,
        is_unique: false,
        columns: ['status', 'lease_expires_at', 'ops_alerted_at'],
        predicate: null,
      });
    });

    it('uses collation C on exact text and no column default', async () => {
      const result = await pool.query<{
        name: string;
        collation: string | null;
        not_null: boolean;
        column_default: string | null;
      }>(
        `SELECT a.attname AS name,
              CASE WHEN a.attcollation <> 0 AND a.attcollation <> ty.typcollation
                   THEN co.collname END AS collation,
              a.attnotnull AS not_null,
              pg_get_expr(d.adbin, d.adrelid) AS column_default
         FROM pg_attribute a
         JOIN pg_class t ON t.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
         LEFT JOIN pg_attrdef d
           ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND t.relname = $2
          AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`,
        [schema, TABLE],
      );
      expect(result.rows.map((column) => column.column_default)).toEqual(
        result.rows.map(() => null),
      );
      expect(
        result.rows
          .filter((column) => column.not_null)
          .map((column) => column.name),
      ).toEqual(['id', 'user_id']);
      expect(
        result.rows
          .filter((column) => column.collation !== null)
          .map((column) => [column.name, column.collation]),
      ).toEqual([
        ['id', 'C'],
        ['source', 'C'],
        ['user_id', 'C'],
        ['destination_hash', 'C'],
        ['destination_url', 'C'],
        ['status', 'C'],
        ['owner_token', 'C'],
        ['attempt_token', 'C'],
        ['failure_code', 'C'],
        ['tracked_deeplink', 'C'],
      ]);
      const unique = (await indexes()).filter((index) => index.is_unique);
      expect(unique.map((index) => index.name)).toEqual([PRIMARY_KEY]);
    });
  },
);
