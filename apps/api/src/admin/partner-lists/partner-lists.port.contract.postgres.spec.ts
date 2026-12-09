import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  DirectPgTransactionAdapter,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describePartnerListsPortContract } from './partner-lists.port.contract';
import { PostgresPartnerListsAdapter } from './partner-lists.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[partner-lists postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

type StoredSqlRow = {
  id: string;
  last_good_count: number | null;
  last_good_at: string | null;
  last_refused_count: number | null;
  last_refused_at: string | null;
  last_refused_why: string | null;
  accepted_count: number | null;
  accepted_previous_count: number | null;
  accepted_refused_at: string | null;
  accepted_at: string | null;
  accepted_by_id: string | null;
  accepted_by_label: string | null;
  accepted_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
  raw_fields: unknown;
};

function toStoredRow(row: StoredSqlRow): Row {
  const out: Row = { _id: row.id };
  if (row.last_good_count !== null) {
    out.last_good_count = Number(row.last_good_count);
  }
  if (row.last_good_at !== null) {
    out.last_good_at = new Date(row.last_good_at);
  }
  if (row.last_refused_count !== null) {
    out.last_refused_count = Number(row.last_refused_count);
  }
  if (row.last_refused_at !== null) {
    out.last_refused_at = new Date(row.last_refused_at);
  }
  if (row.last_refused_why !== null) {
    out.last_refused_why = row.last_refused_why;
  }
  if (row.accepted_count !== null) {
    out.accepted_count = Number(row.accepted_count);
  }
  if (row.accepted_previous_count !== null) {
    out.accepted_previous_count = Number(row.accepted_previous_count);
  }
  if (row.accepted_refused_at !== null) {
    out.accepted_refused_at = new Date(row.accepted_refused_at);
  }
  if (row.accepted_at !== null) {
    out.accepted_at = new Date(row.accepted_at);
  }
  if (row.accepted_by_id !== null) {
    out.accepted_by_id = row.accepted_by_id;
  }
  if (row.accepted_by_label !== null) {
    out.accepted_by_label = row.accepted_by_label;
  }
  if (row.accepted_reason !== null) {
    out.accepted_reason = row.accepted_reason;
  }
  if (row.created_at !== null) {
    out.createdAt = new Date(row.created_at);
  }
  if (row.updated_at !== null) {
    out.updatedAt = new Date(row.updated_at);
  }
  if (row.version !== null) {
    out.__v = Number(row.version);
  }
  if (
    row.raw_fields &&
    typeof row.raw_fields === 'object' &&
    !Array.isArray(row.raw_fields)
  ) {
    Object.assign(out, row.raw_fields);
  }
  return out;
}

const KNOWN_COLUMNS = new Set([
  '_id',
  'last_good_count',
  'last_good_at',
  'last_refused_count',
  'last_refused_at',
  'last_refused_why',
  'accepted_count',
  'accepted_previous_count',
  'accepted_refused_at',
  'accepted_at',
  'accepted_by_id',
  'accepted_by_label',
  'accepted_reason',
  'createdAt',
  'updatedAt',
  '__v',
]);

async function seedRow(pool: Pool, schema: string, row: Row): Promise<void> {
  const raw: Record<string, unknown> = {};

  const numCol = (key: string): number | null => {
    if (!(key in row)) return null;
    const val = row[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    raw[key] = val;
    return null;
  };

  const dateCol = (key: string): string | null => {
    if (!(key in row)) return null;
    const val = row[key];
    if (val instanceof Date) return val.toISOString();
    raw[key] = val;
    return null;
  };

  const strCol = (key: string, maxLen?: number): string | null => {
    if (!(key in row)) return null;
    const val = row[key];
    if (
      typeof val === 'string' &&
      (maxLen === undefined || val.length <= maxLen)
    ) {
      return val;
    }
    raw[key] = val;
    return null;
  };

  const intCol = (key: string): number | null => {
    if (!(key in row)) return null;
    const val = row[key];
    if (typeof val === 'number' && Number.isInteger(val)) return val;
    raw[key] = val;
    return null;
  };

  for (const [k, v] of Object.entries(row)) {
    if (!KNOWN_COLUMNS.has(k) && v !== undefined) {
      raw[k] = v;
    }
  }

  await pool.query(
    `INSERT INTO "${schema}".partner_feed_baselines (
       id,
       last_good_count, last_good_at,
       last_refused_count, last_refused_at, last_refused_why,
       accepted_count, accepted_previous_count, accepted_refused_at, accepted_at,
       accepted_by_id, accepted_by_label, accepted_reason,
       created_at, updated_at, version, raw_fields
     ) VALUES (
       $1,
       $2, $3::timestamptz,
       $4, $5::timestamptz, $6,
       $7, $8, $9::timestamptz, $10::timestamptz,
       $11, $12, $13,
       $14::timestamptz, $15::timestamptz, $16, $17::jsonb
     )`,
    [
      String(row._id),
      numCol('last_good_count'),
      dateCol('last_good_at'),
      numCol('last_refused_count'),
      dateCol('last_refused_at'),
      strCol('last_refused_why'),
      numCol('accepted_count'),
      numCol('accepted_previous_count'),
      dateCol('accepted_refused_at'),
      dateCol('accepted_at'),
      strCol('accepted_by_id', 128),
      strCol('accepted_by_label', 320),
      strCol('accepted_reason', 500),
      dateCol('createdAt'),
      dateCol('updatedAt'),
      intCol('__v'),
      Object.keys(raw).length > 0 ? JSON.stringify(raw) : null,
    ],
  );
}

describePostgres('PostgresPartnerListsAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;
  const insertOrder: string[] = [];

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyMigrationFile(pool, '0036_partner_feed_baselines.sql', schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".partner_feed_baselines AS
         SELECT ''::text AS id,
                0::double precision AS last_good_count,
                now() AS last_good_at,
                0::double precision AS last_refused_count,
                now() AS last_refused_at,
                ''::text AS last_refused_why,
                0::double precision AS accepted_count,
                0::double precision AS accepted_previous_count,
                now() AS accepted_refused_at,
                now() AS accepted_at,
                ''::text AS accepted_by_id,
                ''::text AS accepted_by_label,
                ''::text AS accepted_reason,
                now() AS created_at,
                now() AS updated_at,
                0::integer AS version,
                NULL::jsonb AS raw_fields
         WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const harness = (
    activePool: () => Pool,
    txFactory: (
      p: Pool,
    ) => DirectPgTransactionAdapter | PostgresTransactionAdapter,
  ) => ({
    port: () => new PostgresPartnerListsAdapter(activePool(), schema),
    transactions: () => txFactory(activePool()),
    reset: async () => {
      insertOrder.length = 0;
      await activePool().query(`TRUNCATE "${schema}".partner_feed_baselines`);
    },
    insert: async (rows: Row[]) => {
      for (const row of rows) {
        insertOrder.push(String(row._id));
        await seedRow(activePool(), schema, row);
      }
    },
    stored: async () => {
      const result = await activePool().query<StoredSqlRow>(
        `SELECT id,
                last_good_count,
                to_char(last_good_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_good_at,
                last_refused_count,
                to_char(last_refused_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_refused_at,
                last_refused_why,
                accepted_count,
                accepted_previous_count,
                to_char(accepted_refused_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS accepted_refused_at,
                to_char(accepted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS accepted_at,
                accepted_by_id,
                accepted_by_label,
                accepted_reason,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
                version,
                raw_fields
         FROM "${schema}".partner_feed_baselines`,
      );
      const orderIndex = new Map(insertOrder.map((id, i) => [id, i]));
      return result.rows
        .map(toStoredRow)
        .sort(
          (a, b) =>
            (orderIndex.get(String(a._id)) ?? 0) -
            (orderIndex.get(String(b._id)) ?? 0),
        );
    },
    brokenPort: () =>
      new PostgresPartnerListsAdapter(activePool(), brokenSchema),
    isStoreDownError: (error: unknown) => {
      const code = sqlStateOf(error);
      return code === '22012' || code === '55000';
    },
  });

  describePartnerListsPortContract('PostgreSQL', () =>
    harness(
      () => pool,
      (p) => new DirectPgTransactionAdapter(p),
    ),
  );

  describe('with session TimeZone = America/New_York and PostgresTransactionAdapter', () => {
    const ZONE = 'America/New_York';
    let zonePool: Pool;
    let database: string;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      zonePool = server.newPool();
    });

    afterAll(async () => {
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describePartnerListsPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(
        () => zonePool,
        (p) => new PostgresTransactionAdapter(p),
      ),
    );
  });

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const connection = {} as PgConnection;
    expect(
      () => new PostgresPartnerListsAdapter(connection, 'Bad-Schema'),
    ).toThrow(/schema/);
  });
});
