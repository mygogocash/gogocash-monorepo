import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import {
  postgresExecutorOf,
  PostgresTransactionAdapter,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeFloatingWidgetPortContract,
  type FloatingWidgetContractHarness,
} from './floating-widget.port.contract';
import { PostgresFloatingWidgetAdapter } from './floating-widget.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[floating-widget postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const AUDIT_TABLE = 'fw_contract_audit';

function reviveWidget(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {
    widget_id: raw.widget_id,
    enabled: raw.enabled,
    priority: raw.priority,
    label: raw.label,
    image_static_url: raw.image_static_url,
    image_animated_url:
      raw.image_animated_url === undefined ? null : raw.image_animated_url,
    motion: raw.motion,
    link_kind: raw.link_kind,
    link: raw.link,
    starts_at: new Date(String(raw.starts_at)),
    ends_at: new Date(String(raw.ends_at)),
  };
  if (Object.prototype.hasOwnProperty.call(raw, 'appearance')) {
    out.appearance = raw.appearance;
  }
  return out;
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
  useDirectTx = false,
): FloatingWidgetContractHarness {
  const txPort = useDirectTx
    ? new DirectPgTransactionAdapter(pool)
    : new PostgresTransactionAdapter(pool);
  const auditTable = pgTable(AUDIT_TABLE, schema);

  return {
    port: () => new PostgresFloatingWidgetAdapter(pool, schema),
    brokenPort: () => new PostgresFloatingWidgetAdapter(pool, brokenSchema),
    transactions: () => txPort,
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".floating_widget_sets,
                        "${schema}".${AUDIT_TABLE}
         RESTART IDENTITY`,
      );
    },
    async stored() {
      const res = await pool.query<{
        key: string;
        market: string | null;
        widgets: unknown;
      }>(
        `SELECT key, market, widgets
         FROM "${schema}".floating_widget_sets
         ORDER BY key COLLATE "C" ASC`,
      );
      return res.rows.map((row) => ({
        key: row.key,
        ...(row.market !== null ? { market: row.market } : {}),
        widgets: Array.isArray(row.widgets)
          ? row.widgets.map((w) => reviveWidget(w as Record<string, unknown>))
          : [],
      }));
    },
    async appendAudit(tx, market) {
      const exec = postgresExecutorOf(tx);
      await exec.execute(
        pgSql`INSERT INTO ${auditTable} (id, market)
              VALUES (${new Types.ObjectId().toHexString()}, ${market})`,
      );
    },
    async auditedMarkets() {
      const res = await pool.query<{ market: string }>(
        `SELECT market FROM "${schema}".${AUDIT_TABLE} ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => row.market);
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  await pool.query(
    `CREATE OR REPLACE VIEW "${brokenSchema}".floating_widget_sets AS
     SELECT * FROM "${schema}".floating_widget_sets WHERE 1 / 0 = 0
     WITH LOCAL CHECK OPTION`,
  );
}

describePostgres('PostgresFloatingWidgetAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('floatingwidget');
    brokenSchema = await server.createSchema('floatingwidgetbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE TABLE IF NOT EXISTS "${schema}".${AUDIT_TABLE} (
         id text COLLATE "C" PRIMARY KEY,
         market text COLLATE "C" NOT NULL
       )`,
    );
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeFloatingWidgetPortContract('PostgreSQL 19', () =>
    createHarness(pool, schema, brokenSchema, false),
  );

  describeFloatingWidgetPortContract(
    'PostgreSQL 19 (DirectPgTransactionAdapter)',
    () => createHarness(pool, schema, brokenSchema, true),
  );

  describeZones(`non-UTC TimeZone (${ZONE})`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(4);
      const { rows } = await zonedPool.query<{ TimeZone: string }>(
        'SHOW TimeZone',
      );
      expect(rows[0]?.TimeZone).toBe(ZONE);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeFloatingWidgetPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema, false),
    );
  });
});
