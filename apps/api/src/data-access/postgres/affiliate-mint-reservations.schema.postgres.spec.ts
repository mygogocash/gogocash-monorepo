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
 * Every CHECK refusal, the primary key, the partial expiry index, the
 * stuck-sweep index, each column type and each presence triple is pinned by
 * a SQLSTATE, a constraint or index name, and the rows left in the table.
 * There is no adapter.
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
const USER_CHECK = 'affiliate_mint_reservations_user_id_objectid';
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

/** Paths that keep a stored null apart from a missing field. */
const PRESENCE = [
  'source',
  'user_id',
  'offer_id',
  'merchant_id',
  'destination_hash',
  'destination_url',
  'lease_expires_at',
  'provider_started_at',
  'provider_status_code',
  'tracked_deeplink',
] as const;

type PresenceField = (typeof PRESENCE)[number];

interface CatalogColumn {
  name: string;
  type: string;
  collation: 'C' | null;
  notNull: boolean;
}

const text = (name: string): CatalogColumn => ({
  name,
  type: 'text',
  collation: 'C',
  notNull: false,
});
const jsonb = (name: string): CatalogColumn => ({
  name,
  type: 'jsonb',
  collation: null,
  notNull: false,
});
const time = (name: string): CatalogColumn => ({
  name,
  type: 'timestamp with time zone',
  collation: null,
  notNull: false,
});

const CATALOG: CatalogColumn[] = [
  { name: 'id', type: 'text', collation: 'C', notNull: true },
  text('source'),
  text('source_kind'),
  jsonb('source_raw'),
  text('user_id'),
  text('user_id_kind'),
  jsonb('user_id_raw'),
  {
    name: 'offer_id',
    type: 'exact_decimal',
    collation: null,
    notNull: false,
  },
  text('offer_id_kind'),
  jsonb('offer_id_raw'),
  {
    name: 'merchant_id',
    type: 'exact_decimal',
    collation: null,
    notNull: false,
  },
  text('merchant_id_kind'),
  jsonb('merchant_id_raw'),
  text('destination_hash'),
  text('destination_hash_kind'),
  jsonb('destination_hash_raw'),
  text('destination_url'),
  text('destination_url_kind'),
  jsonb('destination_url_raw'),
  text('status'),
  text('owner_token'),
  text('attempt_token'),
  time('lease_expires_at'),
  text('lease_expires_at_kind'),
  jsonb('lease_expires_at_raw'),
  time('provider_started_at'),
  text('provider_started_at_kind'),
  jsonb('provider_started_at_raw'),
  time('provider_succeeded_at'),
  time('provider_rejected_at'),
  {
    name: 'provider_status_code',
    type: 'integer',
    collation: null,
    notNull: false,
  },
  text('provider_status_code_kind'),
  jsonb('provider_status_code_raw'),
  time('committed_at'),
  time('pre_mint_failed_at'),
  text('failure_code'),
  text('tracked_deeplink'),
  text('tracked_deeplink_kind'),
  jsonb('tracked_deeplink_raw'),
  time('expires_at'),
  time('created_at'),
  time('updated_at'),
  time('ops_alerted_at'),
  jsonb('extra'),
];

const TIME_COLUMNS = new Set(
  CATALOG.filter((column) => column.type === 'timestamp with time zone').map(
    (column) => column.name,
  ),
);

const OWNER_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const OWNER_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

const INSTANTS = {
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

const SAMPLES: Record<PresenceField, string | number> = {
  source: 'involve',
  user_id: OWNER_A,
  offer_id: '101',
  merchant_id: '202',
  destination_hash: 'hash-delta',
  destination_url: 'https://dest.example/delta',
  lease_expires_at: INSTANTS.lease_expires_at,
  provider_started_at: INSTANTS.provider_started_at,
  provider_status_code: 418,
  tracked_deeplink: 'https://track.example/golf',
};

type Row = Record<string, string | number | null>;

const SELECT_LIST = CATALOG.map((column) => {
  if (column.type === 'bigint' || column.type === 'exact_decimal') {
    return `${column.name}::text AS ${column.name}`;
  }
  if (column.type === 'timestamp with time zone') {
    return `to_char(${column.name} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${column.name}`;
  }
  if (column.type === 'jsonb') {
    return `${column.name}::text AS ${column.name}`;
  }
  return column.name;
}).join(',\n  ');

function shaped(over: Row = {}): Row {
  const row: Row = {};
  for (const column of CATALOG) row[column.name] = null;
  Object.assign(row, over);
  for (const field of PRESENCE) {
    const kind = `${field}_kind`;
    const raw = `${field}_raw`;
    if (kind in over || raw in over) continue;
    if (row[field] != null) {
      row[kind] = 'value';
      row[raw] = null;
    }
  }
  return row;
}

function presenceName(field: PresenceField): string {
  return `affiliate_mint_reservations_${field}_presence`;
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

    async function insert(row: Row): Promise<void> {
      const written: Row = { ...row };
      for (const field of PRESENCE) {
        const kind = `${field}_kind`;
        if (kind in row) continue;
        if (written[field] != null) {
          written[kind] = 'value';
          written[`${field}_raw`] = null;
        }
      }
      const columns = Object.keys(written);
      const values = columns.map((column, index) => {
        const token = `$${index + 1}`;
        if (column.endsWith('_raw')) return `${token}::jsonb`;
        if (TIME_COLUMNS.has(column)) return `${token}::timestamptz`;
        if (column === 'offer_id' || column === 'merchant_id') {
          return `${token}::"${schema}".exact_decimal`;
        }
        return token;
      });
      await pool.query(
        `INSERT INTO "${schema}".${TABLE} (${columns.join(', ')})
       VALUES (${values.join(', ')})`,
        columns.map((column) => written[column]),
      );
    }

    async function count(): Promise<number> {
      const result = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "${schema}".${TABLE}`,
      );
      return result.rows[0].n;
    }

    async function rows(): Promise<Row[]> {
      const result = await pool.query<Row>(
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
        definition: string;
      }>
    > {
      const result = await pool.query<{
        name: string;
        is_unique: boolean;
        columns: string[];
        predicate: string | null;
        definition: string;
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
              pg_get_expr(i.indpred, i.indrelid) AS predicate,
              pg_get_indexdef(i.indexrelid) AS definition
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
      expected.sort((left, right) =>
        left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0,
      );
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
        shaped({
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
        shaped({
          id: 'decoy-code',
          user_id: OWNER_B,
          failure_code: 'provider_rejected',
        }),
      ]);
    });

    it('stores involve, Involve and involve_xtra_click, and a missing source', async () => {
      await insert({ id: 'src-missing', user_id: OWNER_A });
      expect(await count()).toBe(1);
      await insert({ id: 'src-case', user_id: OWNER_B, source: 'Involve' });
      await insert({ id: 'src-involve', user_id: OWNER_B, source: 'involve' });
      await insert({
        id: 'src-xtra',
        user_id: OWNER_A,
        source: 'involve_xtra_click',
      });
      await insert({
        id: 'src-null',
        user_id: OWNER_A,
        source: null,
        source_kind: 'null',
        source_raw: 'null',
      });
      expect(await count()).toBe(5);
      const byId = Object.fromEntries(
        (await rows()).map((row) => [row.id, row]),
      );
      expect(byId['src-case'].source).toBe('Involve');
      expect(byId['src-case'].source_kind).toBe('value');
      expect(byId['src-involve'].source).toBe('involve');
      expect(byId['src-xtra'].source).toBe('involve_xtra_click');
      expect(byId['src-missing'].source).toBeNull();
      expect(byId['src-missing'].source_kind).toBeNull();
      expect(byId['src-missing'].source_raw).toBeNull();
      expect(byId['src-null'].source).toBeNull();
      expect(byId['src-null'].source_kind).toBe('null');
      expect(byId['src-null'].source_raw).toBe('null');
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

    it('stores a missing user_id as null', async () => {
      await insert({ id: 'no-user', status: 'provider_started' });
      expect(await count()).toBe(1);
      const row = (await rows())[0];
      expect(row.user_id).toBeNull();
      expect(row.user_id_kind).toBeNull();
      expect(row.user_id_raw).toBeNull();
      expect(row.status).toBe('provider_started');
    });

    it('keeps a stored null apart from a missing field', async () => {
      const outcomes: Array<{ field: string; code: string | null }> = [];
      for (const field of PRESENCE) {
        const absent = await insert({ id: `${field}-absent` }).then(
          () => null,
          (caught: { code?: string }) => caught,
        );
        const storedNull = await insert({
          id: `${field}-null`,
          [field]: null,
          [`${field}_kind`]: 'null',
          [`${field}_raw`]: 'null',
        }).then(
          () => null,
          (caught: { code?: string }) => caught,
        );
        const value = await insert({
          id: `${field}-value`,
          [field]: SAMPLES[field],
        }).then(
          () => null,
          (caught: { code?: string }) => caught,
        );
        outcomes.push(
          { field: `${field}-absent`, code: absent?.code ?? null },
          { field: `${field}-null`, code: storedNull?.code ?? null },
          { field: `${field}-value`, code: value?.code ?? null },
        );
      }
      expect(outcomes).toEqual(
        PRESENCE.flatMap((field) => [
          { field: `${field}-absent`, code: null },
          { field: `${field}-null`, code: null },
          { field: `${field}-value`, code: null },
        ]),
      );
      expect(await count()).toBe(PRESENCE.length * 3);
      const byId = Object.fromEntries(
        (await rows()).map((row) => [row.id, row]),
      );
      for (const field of PRESENCE) {
        expect(byId[`${field}-absent`][field]).toBeNull();
        expect(byId[`${field}-absent`][`${field}_kind`]).toBeNull();
        expect(byId[`${field}-absent`][`${field}_raw`]).toBeNull();
        expect(byId[`${field}-null`][field]).toBeNull();
        expect(byId[`${field}-null`][`${field}_kind`]).toBe('null');
        expect(byId[`${field}-null`][`${field}_raw`]).toBe('null');
        expect(String(byId[`${field}-value`][field])).toBe(
          String(SAMPLES[field]),
        );
        expect(byId[`${field}-value`][`${field}_kind`]).toBe('value');
        expect(byId[`${field}-value`][`${field}_raw`]).toBeNull();
      }
    });

    it('refuses a presence triple that stores a value under the null kind', async () => {
      const outcomes: Array<{
        field: string;
        code: string | null;
        constraint: string | null;
      }> = [];
      for (const field of PRESENCE) {
        const error = await insert({
          id: `mix-${field}`,
          [field]: SAMPLES[field],
          [`${field}_kind`]: 'null',
          [`${field}_raw`]: 'null',
        }).then(
          () => null,
          (caught: { code?: string; constraint?: string }) => caught,
        );
        outcomes.push({
          field,
          code: error?.code ?? null,
          constraint: error?.constraint ?? null,
        });
      }
      expect(outcomes).toEqual(
        PRESENCE.map((field) => ({
          field,
          code: '23514',
          constraint: presenceName(field),
        })),
      );
      expect(await count()).toBe(0);
    });

    it('refuses a NULL kind and every other broken presence triple', async () => {
      const shapes: Array<{
        label: string;
        row: (field: PresenceField) => Row;
      }> = [
        {
          label: 'typed value with a NULL kind',
          row: (field) => ({
            [field]: SAMPLES[field],
            [`${field}_kind`]: null,
            [`${field}_raw`]: null,
          }),
        },
        {
          label: 'NULL kind beside a raw JSON null',
          row: (field) => ({
            [field]: null,
            [`${field}_kind`]: null,
            [`${field}_raw`]: 'null',
          }),
        },
        {
          label: 'null kind beside a SQL NULL raw',
          row: (field) => ({
            [field]: null,
            [`${field}_kind`]: 'null',
            [`${field}_raw`]: null,
          }),
        },
        {
          label: 'value kind beside a NULL column',
          row: (field) => ({
            [field]: null,
            [`${field}_kind`]: 'value',
            [`${field}_raw`]: null,
          }),
        },
        {
          label: 'value kind beside a raw JSON null',
          row: (field) => ({
            [field]: SAMPLES[field],
            [`${field}_kind`]: 'value',
            [`${field}_raw`]: 'null',
          }),
        },
        {
          label: 'kind set',
          row: (field) => ({
            [field]: SAMPLES[field],
            [`${field}_kind`]: 'set',
            [`${field}_raw`]: null,
          }),
        },
      ];
      const outcomes: Array<{
        field: string;
        label: string;
        code: string | null;
        constraint: string | null;
      }> = [];
      for (const field of PRESENCE) {
        for (const shape of shapes) {
          const error = await insert({
            id: `bad-${field}-${shape.label}`,
            ...shape.row(field),
          }).then(
            () => null,
            (caught: { code?: string; constraint?: string }) => caught,
          );
          outcomes.push({
            field,
            label: shape.label,
            code: error?.code ?? null,
            constraint: error?.constraint ?? null,
          });
        }
      }
      expect(outcomes).toEqual(
        PRESENCE.flatMap((field) =>
          shapes.map((shape) => ({
            field,
            label: shape.label,
            code: '23514',
            constraint: presenceName(field),
          })),
        ),
      );
      expect(await count()).toBe(0);
    });

    it('stores an empty id and an empty destination_url', async () => {
      await insert({ id: '', destination_url: '' });
      expect(await count()).toBe(1);
      const row = (await rows())[0];
      expect(row.id).toBe('');
      expect(row.destination_url).toBe('');
      expect(row.destination_url_kind).toBe('value');
    });

    it('stores the fractional and out-of-range ids the AI mint route can send', async () => {
      await insert({
        id: 'ai-fraction',
        offer_id: '7001.5',
        merchant_id: '1e20',
      });
      expect(await count()).toBe(1);
      const compared = await pool.query<{
        offer_id: string;
        merchant_id: string;
        offer_same: boolean;
        merchant_same: boolean;
      }>(
        `SELECT offer_id::text AS offer_id,
                merchant_id::text AS merchant_id,
                offer_id = '7001.5'::"${schema}".exact_decimal AS offer_same,
                merchant_id = '1e20'::"${schema}".exact_decimal AS merchant_same
           FROM "${schema}".${TABLE}
          WHERE id = 'ai-fraction'`,
      );
      expect(compared.rows).toEqual([
        {
          offer_id: '7001.5',
          merchant_id: '100000000000000000000',
          offer_same: true,
          merchant_same: true,
        },
      ]);
    });

    it('refuses a null id', async () => {
      const error = await insert({ id: null }).then(
        () => null,
        (caught: { code?: string }) => caught,
      );
      expect(error?.code).toBe('23502');
      expect(await count()).toBe(0);
      const named = await pool.query<{ conname: string }>(
        `SELECT c.conname
           FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1
            AND t.relname = $2
            AND c.conname = 'affiliate_mint_reservations_id_not_null'`,
        [schema, TABLE],
      );
      expect(named.rows).toEqual([
        { conname: 'affiliate_mint_reservations_id_not_null' },
      ]);
    });

    it('refuses a duplicate id and keeps the first owner', async () => {
      await insert({ id: 'same-id', user_id: OWNER_A, status: 'reserved' });
      expect(await count()).toBe(1);
      await expect(
        insert({ id: 'same-id', user_id: OWNER_B, status: 'committed' }),
      ).rejects.toMatchObject({ code: '23505', constraint: PRIMARY_KEY });
      expect(await count()).toBe(1);
      expect(await rows()).toEqual([
        shaped({ id: 'same-id', user_id: OWNER_A, status: 'reserved' }),
      ]);
    });

    it('keeps two ids that differ only by letter case', async () => {
      await insert({ id: 'Mint-Key', user_id: OWNER_A, status: 'reserved' });
      expect(await count()).toBe(1);
      await insert({ id: 'mint-key', user_id: OWNER_B, status: 'committed' });
      expect(await count()).toBe(2);
      expect(await rows()).toEqual([
        shaped({ id: 'Mint-Key', user_id: OWNER_A, status: 'reserved' }),
        shaped({ id: 'mint-key', user_id: OWNER_B, status: 'committed' }),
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
      const written: Row = {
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
        shaped({
          id: 'decoy-other-owner',
          user_id: OWNER_B,
          status: 'provider_started',
          offer_id: '7',
          expires_at: '2026-01-02T03:04:05.006Z',
        }),
        shaped(written),
      ]);
      const present = Object.entries(stored[1])
        .filter(
          ([name, value]) =>
            value != null && !name.endsWith('_kind') && !name.endsWith('_raw'),
        )
        .map(([, value]) => String(value));
      expect(new Set(present).size).toBe(present.length);
    });

    it('stores a row with only an id as nulls, with no defaults', async () => {
      await insert({ id: 'only-id' });
      expect(await count()).toBe(1);
      expect(await rows()).toEqual([shaped({ id: 'only-id' })]);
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
        shaped({
          id: 'decoy-provider-started',
          user_id: OWNER_B,
          status: 'provider_started',
          expires_at: '2026-01-02T03:04:05.006Z',
          offer_id: '7',
        }),
        shaped({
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
      expect(expiry).toMatchObject({
        name: EXPIRY_INDEX,
        is_unique: false,
        columns: ['expires_at'],
        predicate: EXPIRY_PREDICATE,
      });
      expect(expiry?.definition).toContain('expires_at');
      expect(expiry?.definition).not.toContain('provider_started');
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
      expect(stuck).toMatchObject({
        name: STUCK_INDEX,
        is_unique: false,
        columns: ['status', 'lease_expires_at', 'ops_alerted_at'],
        predicate: null,
      });
      expect(stuck?.definition).toContain('lease_expires_at NULLS FIRST');
    });

    it('pins each column type, collation, nullability and the absence of a default', async () => {
      const result = await pool.query<{
        name: string;
        type: string;
        collation: string | null;
        not_null: boolean;
        column_default: string | null;
      }>(
        `SELECT a.attname AS name,
              CASE WHEN ty.typtype = 'd' THEN ty.typname::text
                   ELSE format_type(a.atttypid, a.atttypmod) END AS type,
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
      expect(result.rows).toEqual(
        CATALOG.map((column) => ({
          name: column.name,
          type: column.type,
          collation: column.collation,
          not_null: column.notNull,
          column_default: null,
        })),
      );
      const unique = (await indexes()).filter((index) => index.is_unique);
      expect(unique.map((index) => index.name)).toEqual([PRIMARY_KEY]);
    });
  },
);
