import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Pool, PoolClient } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

/**
 * #6413 Part 1a: the `tracking_taps` table, DDL only. No port and no adapter.
 * The spec applies `0022_tracking_taps.sql` on a throwaway PostgreSQL 19 and
 * pins each CHECK, key and default by the SQLSTATE, the constraint name and
 * the rows that remain. It needs no MongoDB.
 *
 * Times are bound as `toISOString()::timestamptz` and read with
 * `to_char(... AT TIME ZONE 'UTC')`, never as a `Date` from node-pg.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[tracking_taps schema] skipped: ${skipReason}`);
}

const MIGRATION = path.join(
  __dirname,
  '../data-access/postgres/migrations/0022_tracking_taps.sql',
);
const TIME_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const ID_FULL = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const ID_CLEARED = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const ID_FALSE = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const ID_GUEST = 'aaaaaaaaaaaaaaaaaaaaaaa4';
const ID_PREFIX_A = 'ccccccccccccccc0aaaaaaa1';
const ID_PREFIX_B = 'ccccccccccccccc0aaaaaaa2';
const ID_LOWER = 'aaaaaaaaaaaaaaaaaaaaaaa5';
const ID_UPPER = 'aaaaaaaaaaaaaaaaaaaaaaa6';
const ID_SAME_KEY = 'aaaaaaaaaaaaaaaaaaaaaaa7';
const ID_PAST = 'aaaaaaaaaaaaaaaaaaaaaaa8';
const ID_OPEN = 'aaaaaaaaaaaaaaaaaaaaaaa9';
const USER = 'bbbbbbbbbbbbbbbbbbbbbbb1';
const USER_OTHER = 'bbbbbbbbbbbbbbbbbbbbbbb2';

const OCCURRED = '2026-03-15T17:30:00.123Z';
const EXPIRES = '2026-06-13T17:30:00.456Z';
const ORDER_AT = '2026-07-04T12:34:56.789Z';
const PAST = '2020-01-01T00:00:00.000Z';

const FULL_ORDER = {
  key: 'order-key-1',
  state: 'confirmed',
  at: ORDER_AT,
};

interface Stored {
  id: string;
  occurred_at: string | null;
  flow: string | null;
  partner: string | null;
  user_id: string | null;
  offer_id: number | null;
  merchant_id: number | null;
  shop_id: string | null;
  countries: string[] | null;
  result: string | null;
  failure_code: string | null;
  http_status: number | null;
  upstream_status: number | null;
  latency_ms: number | null;
  client_platform: string | null;
  client_version: string | null;
  expires_at: string | null;
  retention_orders: unknown;
  retention_hold: boolean | null;
  retention_version: number | null;
}

interface Refusal {
  code?: string;
  constraint?: string;
}

const READ_SQL = `
  SELECT id,
         to_char(occurred_at AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS occurred_at,
         flow,
         partner,
         user_id,
         offer_id,
         merchant_id,
         shop_id,
         countries,
         result,
         failure_code,
         http_status,
         upstream_status,
         latency_ms,
         client_platform,
         client_version,
         to_char(expires_at AT TIME ZONE 'UTC', '${TIME_FORMAT}') AS expires_at,
         retention_orders,
         retention_hold,
         retention_version
    FROM tracking_taps
   ORDER BY id
`;

function insertSql(columns: string[]): string {
  const values = columns.map((column, index) => {
    const slot = `$${index + 1}`;
    if (column === 'occurred_at' || column === 'expires_at') {
      return `${slot}::timestamptz`;
    }
    if (column === 'retention_orders') return `${slot}::jsonb`;
    return slot;
  });
  return `INSERT INTO tracking_taps (${columns.join(', ')}) VALUES (${values.join(', ')})`;
}

function fullRow(over: Partial<Stored> = {}): Stored {
  return {
    id: ID_FULL,
    occurred_at: OCCURRED,
    flow: 'involve_create_affiliate',
    partner: 'involve',
    user_id: USER,
    offer_id: 501,
    merchant_id: 88001,
    shop_id: 'shop-xs-9',
    countries: ['TH', 'MY'],
    result: 'failure',
    failure_code: 'OFFER_NOT_AVAILABLE',
    http_status: 502,
    upstream_status: 418,
    latency_ms: 37,
    client_platform: 'android',
    client_version: '1.0.10',
    expires_at: EXPIRES,
    retention_orders: [FULL_ORDER],
    retention_hold: true,
    retention_version: 4,
    ...over,
  };
}

/** `id` is COLLATE "C", so the table's `ORDER BY id` is byte order. */
function byId(rows: Stored[]): Stored[] {
  return [...rows].sort((left, right) => {
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });
}

function clearedRow(id: string): Stored {
  return {
    id,
    occurred_at: null,
    flow: null,
    partner: null,
    user_id: null,
    offer_id: null,
    merchant_id: null,
    shop_id: null,
    countries: null,
    result: null,
    failure_code: null,
    http_status: null,
    upstream_status: null,
    latency_ms: null,
    client_platform: null,
    client_version: null,
    expires_at: null,
    retention_orders: null,
    retention_hold: null,
    retention_version: null,
  };
}

describeLive('tracking_taps on PostgreSQL (#6413 Part 1a)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let client: PoolClient;
  let schema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('taps');
    pool = server.newPool(1);
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    await client.query(`SELECT set_config('TimeZone', $1, true)`, [
      process.env.TZ || 'UTC',
    ]);
    await client.query(readFileSync(MIGRATION, 'utf8'));
  });

  afterAll(async () => {
    await client?.query('ROLLBACK').catch(() => undefined);
    client?.release();
    await pool?.end().catch(() => undefined);
    await server?.stop();
  });

  beforeEach(async () => {
    await client.query('DELETE FROM tracking_taps');
  });

  async function stored(): Promise<Stored[]> {
    const result = await client.query(READ_SQL);
    return result.rows as Stored[];
  }

  async function put(row: Partial<Stored> & { id: string }): Promise<void> {
    const columns = Object.keys(row);
    const values = columns.map((column) => {
      const value = row[column as keyof Stored];
      if (column === 'retention_orders') {
        return value === undefined || value === null
          ? null
          : JSON.stringify(value);
      }
      return value === undefined ? null : value;
    });
    await client.query(insertSql(columns), values);
  }

  async function refuse(
    row: Partial<Stored> & { id: string },
  ): Promise<Refusal> {
    await client.query('SAVEPOINT attempt');
    try {
      await put(row);
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT attempt');
      const refusal = error as Refusal;
      return { code: refusal.code, constraint: refusal.constraint };
    }
    await client.query('RELEASE SAVEPOINT attempt');
    return {};
  }

  it('pins the session zone, the columns, COLLATE "C" and no defaults', async () => {
    const zone = await client.query('SHOW TimeZone');
    expect(zone.rows[0].TimeZone).toBe(process.env.TZ || 'UTC');

    const columns = await client.query<{
      name: string;
      type: string;
      not_null: boolean;
      default: string | null;
      collation: string | null;
    }>(
      `SELECT a.attname AS name,
              format_type(a.atttypid, a.atttypmod) AS type,
              a.attnotnull AS not_null,
              pg_get_expr(d.adbin, d.adrelid) AS default,
              CASE WHEN a.attcollation <> 0 AND a.attcollation <> ty.typcollation
                   THEN co.collname END AS collation
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_type ty ON ty.oid = a.atttypid
         LEFT JOIN pg_collation co ON co.oid = a.attcollation
         LEFT JOIN pg_attrdef d
           ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE n.nspname = current_schema()
          AND c.relname = 'tracking_taps'
          AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY a.attnum`,
    );
    const text = (name: string) => ({
      name,
      type: 'text',
      not_null: false,
      default: null,
      collation: 'C',
    });
    const number = (name: string) => ({
      name,
      type: 'double precision',
      not_null: false,
      default: null,
      collation: null,
    });
    expect(columns.rows).toEqual([
      {
        name: 'id',
        type: 'text',
        not_null: true,
        default: null,
        collation: 'C',
      },
      {
        name: 'occurred_at',
        type: 'timestamp with time zone',
        not_null: false,
        default: null,
        collation: null,
      },
      text('flow'),
      text('partner'),
      text('user_id'),
      number('offer_id'),
      number('merchant_id'),
      text('shop_id'),
      {
        name: 'countries',
        type: 'text[]',
        not_null: false,
        default: null,
        collation: 'C',
      },
      text('result'),
      text('failure_code'),
      number('http_status'),
      number('upstream_status'),
      number('latency_ms'),
      text('client_platform'),
      text('client_version'),
      {
        name: 'expires_at',
        type: 'timestamp with time zone',
        not_null: false,
        default: null,
        collation: null,
      },
      {
        name: 'retention_orders',
        type: 'jsonb',
        not_null: false,
        default: null,
        collation: null,
      },
      {
        name: 'retention_hold',
        type: 'boolean',
        not_null: false,
        default: null,
        collation: null,
      },
      number('retention_version'),
    ]);
  });

  it('stores one row of every column, then a row whose other columns are null, and counts after each insert', async () => {
    await put(fullRow());
    expect(await stored()).toEqual([fullRow()]);

    await put(clearedRow(ID_CLEARED));
    expect(await stored()).toEqual([fullRow(), clearedRow(ID_CLEARED)]);

    await put({
      ...clearedRow(ID_FALSE),
      retention_hold: false,
      countries: [],
    });
    expect(await stored()).toEqual([
      fullRow(),
      clearedRow(ID_CLEARED),
      {
        ...clearedRow(ID_FALSE),
        retention_hold: false,
        countries: [],
        retention_orders: null,
      },
    ]);
  });

  it('refuses result Success with tracking_taps_result_known and keeps the stored rows', async () => {
    const kept = fullRow({ id: ID_GUEST, user_id: null, result: 'success' });
    await put(kept);
    expect(await stored()).toEqual([kept]);

    const refusal = await refuse(fullRow({ id: ID_FULL, result: 'Success' }));

    expect(refusal).toEqual({
      code: '23514',
      constraint: 'tracking_taps_result_known',
    });
    expect(await stored()).toEqual([kept]);
  });

  it('keeps a tap with no member out of tracking_tap_member_offer_time_v1', async () => {
    const guest = fullRow({
      id: ID_GUEST,
      user_id: null,
      offer_id: 501,
      occurred_at: OCCURRED,
    });
    const member = fullRow({
      id: ID_FULL,
      user_id: USER,
      offer_id: 501,
      occurred_at: OCCURRED,
    });
    const sameKey = fullRow({
      id: ID_SAME_KEY,
      user_id: USER,
      offer_id: 501,
      occurred_at: OCCURRED,
      partner: 'accesstrade',
    });
    await put(guest);
    await put(member);
    await put(sameKey);
    expect(await stored()).toEqual(byId([guest, member, sameKey]));

    const indexes = await indexDefs();
    expect(indexes.get('tracking_tap_member_offer_time_v1')).toContain(
      'WHERE (user_id IS NOT NULL)',
    );
    expect(indexes.get('tracking_tap_member_offer_time_v1')).toContain(
      '(user_id, offer_id, occurred_at DESC)',
    );
    const covered = await client.query<{ id: string }>(
      `SELECT id FROM tracking_taps
        WHERE user_id IS NOT NULL
        ORDER BY id`,
    );
    expect(covered.rows.map((row) => row.id)).toEqual([ID_FULL, ID_SAME_KEY]);
  });

  it('refuses a user_id that is not 24 lowercase hex with tracking_taps_user_id_objectid', async () => {
    const kept = clearedRow(ID_GUEST);
    await put(kept);

    const uppercase = await refuse(
      fullRow({ id: ID_FULL, user_id: USER.toUpperCase() }),
    );
    const prefix = await refuse(
      fullRow({ id: ID_CLEARED, user_id: USER.slice(0, 23) }),
    );
    const other = await refuse(
      fullRow({ id: ID_FALSE, user_id: 'member-never-read' }),
    );

    expect(uppercase).toEqual({
      code: '23514',
      constraint: 'tracking_taps_user_id_objectid',
    });
    expect(prefix).toEqual({
      code: '23514',
      constraint: 'tracking_taps_user_id_objectid',
    });
    expect(other).toEqual({
      code: '23514',
      constraint: 'tracking_taps_user_id_objectid',
    });
    await put(fullRow({ id: ID_FULL, user_id: USER_OTHER }));
    expect(await stored()).toEqual(
      byId([kept, fullRow({ id: ID_FULL, user_id: USER_OTHER })]),
    );
  });

  it('refuses a flow, a client platform and a client version outside the schema', async () => {
    const kept = fullRow();
    await put(kept);

    const flow = await refuse(fullRow({ id: ID_CLEARED, flow: 'shop_now' }));
    const folded = await refuse(
      fullRow({ id: ID_FALSE, flow: 'Involve_create_affiliate' }),
    );
    const platform = await refuse(
      fullRow({ id: ID_GUEST, client_platform: 'desktop' }),
    );
    const shape = await refuse(
      fullRow({ id: ID_LOWER, client_version: '1.x' }),
    );
    const length = await refuse(
      fullRow({ id: ID_UPPER, client_version: '123456789012345678901' }),
    );
    const blank = await refuse(fullRow({ id: ID_PAST, partner: '' }));

    expect(flow).toEqual({
      code: '23514',
      constraint: 'tracking_taps_flow_known',
    });
    expect(folded).toEqual({
      code: '23514',
      constraint: 'tracking_taps_flow_known',
    });
    expect(platform).toEqual({
      code: '23514',
      constraint: 'tracking_taps_client_platform_known',
    });
    expect(shape).toEqual({
      code: '23514',
      constraint: 'tracking_taps_client_version_shape',
    });
    expect(length).toEqual({
      code: '23514',
      constraint: 'tracking_taps_client_version_shape',
    });
    expect(blank).toEqual({
      code: '23514',
      constraint: 'tracking_taps_partner_present',
    });
    expect(await stored()).toEqual([kept]);
  });

  it('refuses a short or uppercase id with tracking_taps_id_objectid, and equality does not match a shared prefix', async () => {
    await put(clearedRow(ID_PREFIX_A));
    await put(clearedRow(ID_PREFIX_B));
    expect((await stored()).map((row) => row.id)).toEqual([
      ID_PREFIX_A,
      ID_PREFIX_B,
    ]);

    const short = await refuse(clearedRow(ID_PREFIX_A.slice(0, 23)));
    const upper = await refuse(clearedRow(ID_PREFIX_A.toUpperCase()));
    expect(short).toEqual({
      code: '23514',
      constraint: 'tracking_taps_id_objectid',
    });
    expect(upper).toEqual({
      code: '23514',
      constraint: 'tracking_taps_id_objectid',
    });

    const match = await client.query<{ id: string }>(
      'SELECT id FROM tracking_taps WHERE id = $1',
      [ID_PREFIX_A],
    );
    const prefix = await client.query<{ id: string }>(
      'SELECT id FROM tracking_taps WHERE id = $1',
      [ID_PREFIX_A.slice(0, 23)],
    );
    expect(match.rows.map((row) => row.id)).toEqual([ID_PREFIX_A]);
    expect(prefix.rows).toEqual([]);
    expect(await stored()).toEqual([
      clearedRow(ID_PREFIX_A),
      clearedRow(ID_PREFIX_B),
    ]);
  });

  it('keeps partner Involve and involve as two rows, and equality returns one', async () => {
    const lower = fullRow({ id: ID_LOWER, partner: 'involve' });
    const upper = fullRow({ id: ID_UPPER, partner: 'Involve' });
    await put(lower);
    await put(upper);
    expect(await stored()).toEqual([lower, upper]);

    const match = await client.query<{ id: string }>(
      `SELECT id FROM tracking_taps WHERE partner = 'involve' ORDER BY id`,
    );
    expect(match.rows.map((row) => row.id)).toEqual([ID_LOWER]);
  });

  it('keeps occurred_at, expires_at and retention_orders.at as the UTC instant, with no default clock', async () => {
    await put(fullRow());
    await put(clearedRow(ID_CLEARED));
    const rows = await stored();
    expect(rows).toEqual([fullRow(), clearedRow(ID_CLEARED)]);
    expect(rows[0].occurred_at).toBe(OCCURRED);
    expect(rows[0].expires_at).toBe(EXPIRES);
    expect(rows[0].retention_orders).toEqual([FULL_ORDER]);
    expect(rows[1].occurred_at).toBeNull();
    expect(rows[1].expires_at).toBeNull();
    expect(rows[1].retention_orders).toBeNull();
  });

  it('refuses a second row with the same id with tracking_taps_pkey', async () => {
    await put(fullRow());
    const refusal = await refuse(
      fullRow({ id: ID_FULL, partner: 'accesstrade', result: 'success' }),
    );
    expect(refusal).toEqual({
      code: '23505',
      constraint: 'tracking_taps_pkey',
    });
    expect(await stored()).toEqual([fullRow()]);
  });

  it('keeps a past expires_at, and a missing expires_at stays out of tracking_tap_expires_at_v1', async () => {
    const past = fullRow({ id: ID_PAST, expires_at: PAST });
    const open = fullRow({ id: ID_OPEN, expires_at: null });
    await put(past);
    await put(open);
    expect(await stored()).toEqual([past, open]);

    const indexes = await indexDefs();
    expect(indexes.get('tracking_tap_expires_at_v1')).toContain(
      'WHERE (expires_at IS NOT NULL)',
    );
    expect([...indexes.keys()].sort()).toEqual([
      'tracking_tap_expires_at_v1',
      'tracking_tap_member_offer_time_v1',
      'tracking_tap_result_time_v1',
      'tracking_taps_pkey',
    ]);
    expect(indexes.get('tracking_tap_result_time_v1')).toContain(
      '(result, occurred_at)',
    );
    expect(indexes.get('tracking_tap_result_time_v1')).not.toContain('WHERE');
    const covered = await client.query<{ id: string }>(
      `SELECT id FROM tracking_taps
        WHERE expires_at IS NOT NULL
        ORDER BY id`,
    );
    expect(covered.rows.map((row) => row.id)).toEqual([ID_PAST]);
  });

  it('refuses retention_orders that is not an array, and keeps null apart from an empty array', async () => {
    await put(clearedRow(ID_CLEARED));
    await put({
      ...clearedRow(ID_FALSE),
      retention_orders: [],
      countries: [],
    });
    const refusal = await refuse({
      ...clearedRow(ID_FULL),
      retention_orders: { key: 'order-key-1' },
    });
    expect(refusal).toEqual({
      code: '23514',
      constraint: 'tracking_taps_retention_orders_array',
    });
    expect(await stored()).toEqual([
      clearedRow(ID_CLEARED),
      { ...clearedRow(ID_FALSE), retention_orders: [], countries: [] },
    ]);
  });

  async function indexDefs(): Promise<Map<string, string>> {
    const result = await client.query<{ name: string; def: string }>(
      `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = current_schema()
          AND t.relname = 'tracking_taps'`,
    );
    return new Map(
      result.rows.map((row) => [
        row.name,
        row.def
          .replaceAll(`${schema}.`, '')
          .replaceAll(`"${schema}".`, '')
          .replaceAll(' COLLATE "C"', ''),
      ]),
    );
  }
});
