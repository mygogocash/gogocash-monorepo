import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  toPgPoolExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeRevenueCatWebhookInboxPortContract,
  type RevenueCatWebhookInboxContractHarness,
} from './revenuecat-webhook-inbox.port.contract';
import { PostgresRevenueCatWebhookInboxAdapter } from './revenuecat-webhook-inbox.postgres.adapter';

/**
 * PostgreSQL 19 contract spec for `RevenueCatWebhookInboxPort`
 * (`0050_involve_offer_support_and_billing_gaps.sql`: `revenuecat_webhook_inbox`),
 * plus `America/New_York` TimeZone parity.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[revenuecat-webhook-inbox postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function asIsoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function observeErrorConnection(
  pool: Pool,
  observeStoreError: (error: Error) => void,
): PgQueryExecutor {
  const inner = toPgExecutor(pool);
  const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      observeStoreError(error as Error);
      throw error;
    }
  };
  return {
    query: (stmt) => wrap(() => inner.query(stmt)),
    queryOne: (stmt) => wrap(() => inner.queryOne(stmt)),
    execute: (stmt) => wrap(() => inner.execute(stmt)),
  };
}

function harness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): RevenueCatWebhookInboxContractHarness {
  return {
    supportsMissingStatus: false,
    port: () =>
      new PostgresRevenueCatWebhookInboxAdapter(getPool(), getSchema()),
    brokenPort: (observeStoreError) =>
      new PostgresRevenueCatWebhookInboxAdapter(
        observeErrorConnection(getPool(), observeStoreError),
        getBrokenSchema(),
      ),
    reset: async () => {
      const table = pgTable('revenuecat_webhook_inbox', getSchema());
      await toPgPoolExecutor(getPool()).execute(
        pgSql`TRUNCATE TABLE ${table} RESTART IDENTITY`,
      );
    },
    store: async (...rows) => {
      const table = pgTable('revenuecat_webhook_inbox', getSchema());
      const executor = toPgPoolExecutor(getPool());
      for (const row of rows) {
        await executor.execute(pgSql`
          INSERT INTO ${table} (
            id,
            event_id,
            event_type,
            body_sha256,
            status,
            processing_started_at,
            processing_expires_at,
            processing_lease_id,
            processed_at,
            failure_code
          ) VALUES (
            ${randomBytes(12).toString('hex')},
            ${String(row.event_id)},
            ${String(row.event_type)},
            ${String(row.body_sha256)},
            ${String(row.status)},
            ${asIsoOrNull(row.processing_started_at)}::timestamptz,
            ${asIsoOrNull(row.processing_expires_at)}::timestamptz,
            ${(row.processing_lease_id as string | null | undefined) ?? null},
            ${asIsoOrNull(row.processed_at)}::timestamptz,
            ${(row.failure_code as string | null | undefined) ?? null}
          )
        `);
      }
    },
    rows: async () => {
      const table = pgTable('revenuecat_webhook_inbox', getSchema());
      const rows = await toPgPoolExecutor(getPool()).query<{
        event_id: string;
        event_type: string;
        body_sha256: string;
        status: string;
        processing_started_at_utc: string | null;
        processing_expires_at_utc: string | null;
        processing_lease_id: string | null;
        processed_at_utc: string | null;
        failure_code: string | null;
      }>(pgSql`
        SELECT
          event_id,
          event_type,
          body_sha256,
          status,
          to_char(processing_started_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS processing_started_at_utc,
          to_char(processing_expires_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS processing_expires_at_utc,
          processing_lease_id,
          to_char(processed_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS processed_at_utc,
          failure_code
        FROM ${table}
        ORDER BY event_id COLLATE "C" ASC
      `);
      return rows.map((row) => {
        const out: Record<string, unknown> = {
          event_id: row.event_id,
          event_type: row.event_type,
          body_sha256: row.body_sha256,
          status: row.status,
        };
        if (row.processing_started_at_utc !== null) {
          out.processing_started_at = new Date(row.processing_started_at_utc);
        }
        if (row.processing_expires_at_utc !== null) {
          out.processing_expires_at = new Date(row.processing_expires_at_utc);
        }
        if (row.processing_lease_id !== null) {
          out.processing_lease_id = row.processing_lease_id;
        }
        if (row.processed_at_utc !== null) {
          out.processed_at = new Date(row.processed_at_utc);
        }
        if (row.failure_code !== null) {
          out.failure_code = row.failure_code;
        }
        return out;
      });
    },
  };
}

describe('PostgresRevenueCatWebhookInboxAdapter (no server)', () => {
  it('refuses a schema name outside [a-z_][a-z0-9_]*', () => {
    const conn = {} as PgConnection;
    expect(
      () => new PostgresRevenueCatWebhookInboxAdapter(conn, 'bad"; DROP'),
    ).toThrow(/schema name/);
  });
});

describePostgres(
  'PostgresRevenueCatWebhookInboxAdapter on PostgreSQL 19',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('rcwebhookinbox');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool();
      await applyAllMigrations(pool, schema);

      await pool.query(`
        CREATE VIEW "${brokenSchema}".revenuecat_webhook_inbox AS
        SELECT (1 / 0)::text AS id,
               ''::text AS event_id,
               ''::text AS event_type,
               ''::text AS body_sha256,
               ''::text AS status,
               now() AS processing_started_at,
               now() AS processing_expires_at,
               ''::text AS processing_lease_id,
               now() AS processed_at,
               ''::text AS failure_code,
               now() AS created_at,
               now() AS updated_at
        WHERE (1 / 0) = 1
      `);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeRevenueCatWebhookInboxPortContract('PostgreSQL', () =>
      harness(
        () => pool,
        () => schema,
        () => brokenSchema,
      ),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool();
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

      describeRevenueCatWebhookInboxPortContract(`PostgreSQL, ${ZONE}`, () =>
        harness(
          () => zonePool,
          () => schema,
          () => brokenSchema,
        ),
      );
    });
  },
);
