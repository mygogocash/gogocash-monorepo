import { asIsoOrNull } from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeMembershipSummaryPortContract,
  type LedgerState,
} from './membership-summary.port.contract';
import { PostgresMembershipSummaryAdapter } from './membership-summary.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[membership-summary postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

async function setPgLedgerState(
  pool: Pool,
  schema: string,
  state: LedgerState,
  without?: string,
): Promise<void> {
  await pool.query(
    `DROP TABLE IF EXISTS "${schema}".gogopass_billing_events CASCADE`,
  );
  if (state === 'absent') return;

  await pool.query(`
    CREATE TABLE "${schema}".gogopass_billing_events (
      id text COLLATE "C" PRIMARY KEY,
      provider text COLLATE "C",
      verification text COLLATE "C",
      event_id text COLLATE "C" NOT NULL,
      provider_event_type text COLLATE "C",
      event_type text COLLATE "C",
      store text COLLATE "C",
      store_transaction_id text COLLATE "C",
      original_transaction_id text COLLATE "C",
      product_id text COLLATE "C",
      new_product_id text COLLATE "C",
      period_type text COLLATE "C",
      environment text COLLATE "C",
      price_minor "${schema}".exact_decimal,
      currency text COLLATE "C",
      reason text COLLATE "C",
      is_family_share boolean,
      purchased_at timestamptz,
      expires_at timestamptz,
      observed_at timestamptz,
      received_at timestamptz,
      app_user_id text COLLATE "C",
      user_id text COLLATE "C",
      created_at timestamptz,
      version integer,
      user_id_is_null boolean,
      price_minor_is_null boolean,
      environment_is_null boolean,
      purchased_at_is_null boolean
    )
  `);

  if (state === 'bare') return;

  const indexStatements: Array<[string, string]> = [
    [
      'uniq_gogopass_billing_event_id',
      `CREATE UNIQUE INDEX uniq_gogopass_billing_event_id
       ON "${schema}".gogopass_billing_events (event_id) NULLS NOT DISTINCT`,
    ],
    [
      'uniq_gogopass_billing_store_transaction_event',
      `CREATE UNIQUE INDEX uniq_gogopass_billing_store_transaction_event
       ON "${schema}".gogopass_billing_events (store, store_transaction_id, event_type)
       NULLS NOT DISTINCT
       WHERE event_type IN ('initial', 'renewal', 'refund', 'refund_reversed')`,
    ],
    [
      'gogopass_billing_user_events',
      `CREATE INDEX gogopass_billing_user_events
       ON "${schema}".gogopass_billing_events (user_id, event_type, observed_at ASC NULLS FIRST)
       WHERE user_id IS NOT NULL`,
    ],
    [
      'gogopass_billing_app_user',
      `CREATE INDEX gogopass_billing_app_user
       ON "${schema}".gogopass_billing_events (app_user_id)
       WHERE app_user_id IS NOT NULL`,
    ],
  ];

  for (const [name, ddl] of indexStatements) {
    if (name !== without) {
      await pool.query(ddl);
    }
  }
}

async function seedMembership(
  pool: Pool,
  schema: string,
  row: Row,
): Promise<void> {
  const endDateIsDate = row.end_date instanceof Date;
  const endDateText = typeof row.end_date === 'string' ? row.end_date : null;
  const cancelledAtIsDate = row.cancelled_at instanceof Date;
  const cancelledAtText =
    typeof row.cancelled_at === 'string' ? row.cancelled_at : null;

  await pool.query(
    `INSERT INTO "${schema}".memberships (
       id, user_id, tier_id, source, status, will_renew,
       start_date, end_date, end_date_text,
       cancelled_at, cancelled_at_text
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7::timestamptz, $8::timestamptz, $9,
       $10::timestamptz, $11
     )`,
    [
      String(row._id).toLowerCase(),
      row.user_id !== undefined && row.user_id !== null
        ? String(row.user_id).toLowerCase()
        : null,
      row.tier_id !== undefined && row.tier_id !== null
        ? String(row.tier_id).toLowerCase()
        : null,
      row.source ?? null,
      row.status ?? null,
      typeof row.will_renew === 'boolean' ? row.will_renew : null,
      row.start_date instanceof Date ? asIsoOrNull(row.start_date) : null,
      endDateIsDate ? asIsoOrNull(row.end_date) : null,
      endDateText,
      cancelledAtIsDate ? asIsoOrNull(row.cancelled_at) : null,
      cancelledAtText,
    ],
  );
}

async function seedLedger(pool: Pool, schema: string, row: Row): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".gogopass_billing_events (
       id, event_id, event_type, store, store_transaction_id,
       environment, price_minor, currency, purchased_at, observed_at, user_id
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9::timestamptz, $10::timestamptz, $11
     )`,
    [
      String(row._id).toLowerCase(),
      String(row.event_id),
      row.event_type ?? null,
      row.store ?? null,
      row.store_transaction_id ?? null,
      row.environment ?? null,
      row.price_minor !== undefined && row.price_minor !== null
        ? String(row.price_minor)
        : null,
      row.currency ?? null,
      row.purchased_at instanceof Date ? asIsoOrNull(row.purchased_at) : null,
      row.observed_at instanceof Date ? asIsoOrNull(row.observed_at) : null,
      row.user_id !== undefined && row.user_id !== null
        ? String(row.user_id).toLowerCase()
        : null,
    ],
  );
}

describePostgres('PostgresMembershipSummaryAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('memsum');
    brokenSchema = await server.createSchema('memsumbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".memberships AS
         SELECT ''::text AS id, ''::text AS user_id, ''::text AS tier_id,
                ''::text AS status, false AS will_renew,
                now() AS end_date, ''::text AS end_date_text,
                now() AS cancelled_at, ''::text AS cancelled_at_text
         WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".gogopass_billing_events AS
         SELECT ''::text AS id, ''::text AS event_type,
                0::numeric AS price_minor, ''::text AS environment,
                now() AS purchased_at, now() AS observed_at,
                ''::text AS user_id
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeMembershipSummaryPortContract('PostgreSQL', () => ({
    port: () => new PostgresMembershipSummaryAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".memberships CASCADE`);
      await setPgLedgerState(pool, schema, 'built');
    },
    insert: async ({ memberships = [], ledger = [] }) => {
      for (const row of memberships) await seedMembership(pool, schema, row);
      for (const row of ledger) await seedLedger(pool, schema, row);
    },
    setLedger: async (state, without) => {
      await setPgLedgerState(pool, schema, state, without);
    },
    idOf: (hex) => hex.toLowerCase(),
    idAt: (n) => n.toString(16).padStart(24, '0'),
    brokenPort: () => new PostgresMembershipSummaryAdapter(pool, brokenSchema),
    isStoreDownError: (error) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000';
    },
  }));

  it('preserves UTC month boundaries under a non-UTC session TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresMembershipSummaryAdapter(tzPool, schema);
    await pool.query(`TRUNCATE "${schema}".memberships CASCADE`);
    await setPgLedgerState(pool, schema, 'built');

    const monthStart = new Date('2026-10-31T17:00:00.000Z');
    const nextMonthStart = new Date('2026-11-30T17:00:00.000Z');
    await seedMembership(pool, schema, {
      _id: '000000000000000000000301',
      user_id: '000000000000000000000201',
      status: 'expired',
      end_date: monthStart,
    });
    await expect(
      tzAdapter.countLeftInMonth({}, { monthStart, nextMonthStart }),
    ).resolves.toBe(1);
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresMembershipSummaryAdapter(
          {} as PgPoolConnection,
          'Bad-Schema',
        ),
    ).toThrow(/schema/);
  });
});
