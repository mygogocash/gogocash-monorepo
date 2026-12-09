import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeInvolveMintReservationPortContract,
  type ReservationSeedRow,
} from './involve-mint-reservation.port.contract';
import { PostgresInvolveMintReservationAdapter } from './involve-mint-reservation.postgres.adapter';
import { isTextMemberId } from './testing/mint-reservation-rows';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[involve-mint-reservation postgres spec] skipped: ${skipReason}`,
  );
}

const PRESENCE_FIELDS = [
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

const TIME_FIELDS = new Set([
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
]);

async function createBrokenView(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".affiliate_mint_reservations AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source,
           (1 / 0)::text AS source_kind,
           'null'::jsonb AS source_raw,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           'null'::jsonb AS user_id_raw,
           (1 / 0)::numeric AS offer_id,
           (1 / 0)::text AS offer_id_kind,
           'null'::jsonb AS offer_id_raw,
           (1 / 0)::numeric AS merchant_id,
           (1 / 0)::text AS merchant_id_kind,
           'null'::jsonb AS merchant_id_raw,
           (1 / 0)::text AS destination_hash,
           (1 / 0)::text AS destination_hash_kind,
           'null'::jsonb AS destination_hash_raw,
           (1 / 0)::text AS destination_url,
           (1 / 0)::text AS destination_url_kind,
           'null'::jsonb AS destination_url_raw,
           (1 / 0)::text AS status,
           (1 / 0)::text AS owner_token,
           (1 / 0)::text AS attempt_token,
           now() AS lease_expires_at,
           (1 / 0)::text AS lease_expires_at_kind,
           'null'::jsonb AS lease_expires_at_raw,
           now() AS provider_started_at,
           (1 / 0)::text AS provider_started_at_kind,
           'null'::jsonb AS provider_started_at_raw,
           now() AS provider_succeeded_at,
           now() AS provider_rejected_at,
           0::int AS provider_status_code,
           (1 / 0)::text AS provider_status_code_kind,
           'null'::jsonb AS provider_status_code_raw,
           now() AS committed_at,
           now() AS pre_mint_failed_at,
           (1 / 0)::text AS failure_code,
           (1 / 0)::text AS tracked_deeplink,
           (1 / 0)::text AS tracked_deeplink_kind,
           'null'::jsonb AS tracked_deeplink_raw,
           now() AS expires_at,
           now() AS created_at,
           now() AS updated_at,
           now() AS ops_alerted_at
    WHERE (1 / 0) = 0;
  `);
}

function encodePresence(
  cols: Record<string, unknown>,
  field: string,
  row: ReservationSeedRow,
): void {
  if (!(field in row)) return;
  const val = row[field];
  if (val === null) {
    cols[field] = null;
    cols[`${field}_kind`] = 'null';
    cols[`${field}_raw`] = 'null';
    return;
  }
  if (field === 'user_id' && isTextMemberId(val)) {
    cols.user_id = null;
    cols.user_id_kind = 'null';
    cols.user_id_raw = 'null';
    return;
  }
  cols[`${field}_kind`] = 'value';
  cols[`${field}_raw`] = null;
  if (TIME_FIELDS.has(field)) {
    cols[field] = val instanceof Date ? val.toISOString() : String(val);
  } else if (field === 'offer_id' || field === 'merchant_id') {
    cols[field] = String(val);
  } else if (field === 'user_id') {
    cols[field] = String(val).toLowerCase();
  } else {
    cols[field] = val;
  }
}

describeLive('PostgresInvolveMintReservationAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let adapter: PostgresInvolveMintReservationAdapter;
  let brokenAdapter: PostgresInvolveMintReservationAdapter;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(4);
    schema = await server.createSchema('involvemintres');
    brokenSchema = await server.createSchema('involvemintresbroken');
    await applyAllMigrations(pool, schema);
    await createBrokenView(pool, brokenSchema);
    adapter = new PostgresInvolveMintReservationAdapter(pool, schema);
    brokenAdapter = new PostgresInvolveMintReservationAdapter(
      pool,
      brokenSchema,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const reset = async (): Promise<void> => {
    await pool.query(`TRUNCATE "${schema}".affiliate_mint_reservations`);
  };

  const seed = async (rows: readonly ReservationSeedRow[]): Promise<void> => {
    for (const row of rows) {
      const cols: Record<string, unknown> = { id: row._id };
      for (const field of PRESENCE_FIELDS) {
        encodePresence(cols, field, row);
      }
      for (const [k, v] of Object.entries(row)) {
        if (
          k === '_id' ||
          (PRESENCE_FIELDS as readonly string[]).includes(k) ||
          v === undefined
        ) {
          continue;
        }
        cols[k] = TIME_FIELDS.has(k) && v instanceof Date ? v.toISOString() : v;
      }
      const names = Object.keys(cols);
      const placeholders = names.map((name, i) => {
        const idx = `$${i + 1}`;
        if (name.endsWith('_raw')) return `${idx}::jsonb`;
        if (TIME_FIELDS.has(name)) return `${idx}::timestamptz`;
        if (name === 'offer_id' || name === 'merchant_id') {
          return `${idx}::numeric`;
        }
        return idx;
      });
      await pool.query(
        `INSERT INTO "${schema}".affiliate_mint_reservations (${names.join(', ')}) VALUES (${placeholders.join(', ')})`,
        names.map((name) => cols[name]),
      );
    }
  };

  const stored = async (): Promise<ReservationSeedRow[]> => {
    const ids = await pool.query<{ id: string }>(
      `SELECT id FROM "${schema}".affiliate_mint_reservations ORDER BY id ASC`,
    );
    const rows: ReservationSeedRow[] = [];
    for (const { id } of ids.rows) {
      const found = await adapter.findById(id);
      if (found) rows.push(found as unknown as ReservationSeedRow);
    }
    return rows;
  };

  describeInvolveMintReservationPortContract('PostgreSQL', () => ({
    port: () => adapter,
    brokenPort: () => brokenAdapter,
    reset,
    seed,
    stored,
  }));

  it("preserves exact UTC instants under non-UTC session TimeZone ('America/New_York')", async () => {
    await reset();
    const client = await pool.connect();
    try {
      await client.query(`SET TIME ZONE 'America/New_York'`);
      const tzAdapter = new PostgresInvolveMintReservationAdapter(
        client,
        schema,
      );
      const now = new Date('2026-07-15T12:34:56.789Z');
      const holder = { ownerToken: 'tz-owner', attemptToken: 'tz-attempt' };
      const acquired = await tzAdapter.acquire(
        'z'.repeat(64),
        {
          source: 'involve',
          userId: 'a1'.repeat(12),
          offerId: 7001,
          merchantId: 8001,
          destinationHash: 'h'.repeat(64),
          destinationUrl: 'https://shop.example.test/tz',
        },
        holder,
        now,
      );
      expect(acquired.outcome).toBe('inserted');
      const loaded = await tzAdapter.findById('z'.repeat(64));
      expect(loaded?.created_at?.toISOString()).toBe(now.toISOString());
      expect(loaded?.lease_expires_at?.toISOString()).toBe(
        new Date(now.getTime() + 120_000).toISOString(),
      );
    } finally {
      client.release();
    }
  });
});
