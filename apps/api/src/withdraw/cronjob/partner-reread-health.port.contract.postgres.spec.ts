import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describePartnerRereadHealthPortContract,
  type PartnerRereadHealthContractHarness,
} from './partner-reread-health.port.contract';
import { PostgresPartnerRereadHealthAdapter } from './partner-reread-health.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[partner-reread-health postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const TABLE = 'partner_reread_health';
const ALLOWED_OUTCOMES = new Set(['ok', 'failed', 'skipped']);

type StoredSqlRow = {
  id: string;
  consecutive_failures: number;
  consecutive_zero_row_runs: number;
  first_zero_row_utc: string | null;
  last_outcome: string | null;
  last_reason: string | null;
  dropped_no_currency: number;
  failed_orders: unknown;
  created_at_utc: string | null;
  updated_at_utc: string | null;
  extra: Record<string, unknown> | null;
};

function hydrateFailedOrders(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const entry = { ...(item as Record<string, unknown>) };
    if (typeof entry.last_failed_at === 'string') {
      entry.last_failed_at = new Date(entry.last_failed_at);
    }
    return entry;
  });
}

function createHarness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): PartnerRereadHealthContractHarness {
  return {
    port: () => new PostgresPartnerRereadHealthAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresPartnerRereadHealthAdapter(getPool(), getBrokenSchema()),
    async reset() {
      await getPool().query(`TRUNCATE TABLE "${getSchema()}".${TABLE}`);
    },
    async store(rows) {
      const pool = getPool();
      const schema = getSchema();
      for (const row of rows) {
        const raw: Record<string, unknown> = {};
        const absentKeys: string[] = [];
        const extra: Record<string, unknown> = {};

        for (const [k, v] of Object.entries(row)) {
          if (
            k === '_id' ||
            k === 'consecutive_failures' ||
            k === 'consecutive_zero_row_runs' ||
            k === 'first_zero_row_at' ||
            k === 'last_outcome' ||
            k === 'last_reason' ||
            k === 'dropped_no_currency' ||
            k === 'failed_orders' ||
            k === 'createdAt' ||
            k === 'updatedAt'
          ) {
            continue;
          }
          extra[k] = v;
        }

        let consecutiveFailures = 0;
        if (!('consecutive_failures' in row)) {
          absentKeys.push('consecutive_failures');
        } else if (typeof row.consecutive_failures === 'number') {
          consecutiveFailures = row.consecutive_failures;
        } else {
          raw.consecutive_failures = row.consecutive_failures;
        }

        let consecutiveZeroRowRuns = 0;
        if (!('consecutive_zero_row_runs' in row)) {
          absentKeys.push('consecutive_zero_row_runs');
        } else if (typeof row.consecutive_zero_row_runs === 'number') {
          consecutiveZeroRowRuns = row.consecutive_zero_row_runs;
        } else {
          raw.consecutive_zero_row_runs = row.consecutive_zero_row_runs;
        }

        if (!('first_zero_row_at' in row)) {
          absentKeys.push('first_zero_row_at');
        }

        let lastOutcome: string | null = null;
        if (!('last_outcome' in row)) {
          absentKeys.push('last_outcome');
        } else if (
          row.last_outcome === null ||
          (typeof row.last_outcome === 'string' &&
            ALLOWED_OUTCOMES.has(row.last_outcome))
        ) {
          lastOutcome = row.last_outcome as string | null;
        } else {
          raw.last_outcome = row.last_outcome;
        }

        if (!('last_reason' in row)) {
          absentKeys.push('last_reason');
        }

        let droppedNoCurrency = 0;
        if (!('dropped_no_currency' in row)) {
          absentKeys.push('dropped_no_currency');
        } else if (typeof row.dropped_no_currency === 'number') {
          droppedNoCurrency = row.dropped_no_currency;
        } else {
          raw.dropped_no_currency = row.dropped_no_currency;
        }

        if (!('failed_orders' in row)) {
          absentKeys.push('failed_orders');
        }

        if (Object.keys(raw).length > 0) extra.__raw = raw;
        if (absentKeys.length > 0) extra.__absent_keys = absentKeys;

        await pool.query(
          `INSERT INTO "${schema}".${TABLE} (
             id,
             consecutive_failures,
             consecutive_zero_row_runs,
             first_zero_row_at,
             last_outcome,
             last_reason,
             dropped_no_currency,
             failed_orders,
             created_at,
             updated_at,
             extra
           ) VALUES (
             $1, $2, $3, $4::timestamptz, $5, $6, $7, $8::jsonb,
             $9::timestamptz, $10::timestamptz, $11::jsonb
           )`,
          [
            row._id,
            consecutiveFailures,
            consecutiveZeroRowRuns,
            row.first_zero_row_at instanceof Date
              ? row.first_zero_row_at.toISOString()
              : null,
            lastOutcome,
            (row.last_reason as string | null | undefined) ?? null,
            droppedNoCurrency,
            row.failed_orders !== undefined
              ? JSON.stringify(row.failed_orders)
              : null,
            row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
            Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
          ],
        );
      }
    },
    async stored() {
      const res = await getPool().query<StoredSqlRow>(
        `SELECT
           id,
           consecutive_failures,
           consecutive_zero_row_runs,
           to_char(first_zero_row_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS first_zero_row_utc,
           last_outcome,
           last_reason,
           dropped_no_currency,
           failed_orders,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_utc,
           to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_utc,
           extra
         FROM "${getSchema()}".${TABLE}
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => {
        const extra = row.extra ?? {};
        const rawOverrides =
          extra.__raw && typeof extra.__raw === 'object'
            ? (extra.__raw as Record<string, unknown>)
            : null;
        const absentKeys = Array.isArray(extra.__absent_keys)
          ? new Set(extra.__absent_keys.map(String))
          : new Set<string>();
        const out: Record<string, unknown> = { _id: row.id };
        for (const [k, v] of Object.entries(extra)) {
          if (k === '__raw' || k === '__absent_keys') continue;
          out[k] = v;
        }
        if (!absentKeys.has('consecutive_failures')) {
          out.consecutive_failures =
            rawOverrides && 'consecutive_failures' in rawOverrides
              ? rawOverrides.consecutive_failures
              : Number(row.consecutive_failures);
        }
        if (!absentKeys.has('consecutive_zero_row_runs')) {
          out.consecutive_zero_row_runs = Number(row.consecutive_zero_row_runs);
        }
        if (!absentKeys.has('first_zero_row_at')) {
          out.first_zero_row_at =
            row.first_zero_row_utc !== null
              ? new Date(row.first_zero_row_utc)
              : null;
        }
        if (!absentKeys.has('last_outcome')) {
          if (rawOverrides && 'last_outcome' in rawOverrides) {
            out.last_outcome = rawOverrides.last_outcome;
          } else if (row.last_outcome !== null) {
            out.last_outcome = row.last_outcome;
          }
        }
        if (!absentKeys.has('last_reason')) {
          out.last_reason = row.last_reason;
        }
        if (!absentKeys.has('dropped_no_currency')) {
          out.dropped_no_currency = Number(row.dropped_no_currency);
        }
        if (!absentKeys.has('failed_orders') && row.failed_orders !== null) {
          out.failed_orders = hydrateFailedOrders(row.failed_orders);
        }
        if (row.created_at_utc !== null) {
          out.createdAt = new Date(row.created_at_utc);
        }
        if (row.updated_at_utc !== null) {
          out.updatedAt = new Date(row.updated_at_utc);
        }
        return out;
      });
    },
    isStoreDownError(error: unknown) {
      return error instanceof Error;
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
    `CREATE OR REPLACE VIEW "${brokenSchema}".${TABLE} AS
     SELECT * FROM "${schema}".${TABLE} WHERE 1 / 0 = 0
     WITH LOCAL CHECK OPTION`,
  );
}

describePostgres('PostgresPartnerRereadHealthAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('rereadhealth');
    brokenSchema = await server.createSchema('rereadhealthbroken');
    pool = server.newPool(10);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describePartnerRereadHealthPortContract('PostgreSQL 19', () =>
    createHarness(
      () => pool,
      () => schema,
      () => brokenSchema,
    ),
  );

  describeZones(`TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(10);
      const { rows } = await zonePool.query<{ TimeZone: string }>(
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

    describePartnerRereadHealthPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(
        () => zonePool,
        () => schema,
        () => brokenSchema,
      ),
    );
  });
});
