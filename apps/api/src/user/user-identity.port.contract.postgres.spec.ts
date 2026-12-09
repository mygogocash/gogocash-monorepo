import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeUserIdentityPortContract,
  type UserIdentityContractHarness,
} from './user-identity.port.contract';
import { PostgresUserIdentityAdapter } from './user-identity.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[user-identity postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Expected ObjectId or 24-hex string, got ${String(value)}`);
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function createHarness(
  pool: Pool,
  schema: string,
  emptySchema: string,
): UserIdentityContractHarness {
  const exec = toPgExecutor(pool);
  const table = pgTable('user_identities', schema);

  return {
    port: () => new PostgresUserIdentityAdapter(pool, schema),
    brokenPort: () => new PostgresUserIdentityAdapter(pool, emptySchema),
    reset: async () => {
      await exec.query(pgSql`TRUNCATE TABLE ${table} CASCADE`);
    },
    store: async (row) => {
      const id =
        row._id !== undefined
          ? oidHex(row._id)
          : new Types.ObjectId().toHexString();
      const userId = oidHex(row.user_id);
      const verifiedBy =
        typeof row.verified_by === 'string' ? row.verified_by : null;
      const metadataJson =
        row.metadata !== undefined && row.metadata !== null
          ? JSON.stringify(row.metadata)
          : null;
      const linkedAt = isoOrNull(row.linked_at);
      const releasedAt = isoOrNull(row.released_at);
      const createdAt = isoOrNull(row.created_at);
      const updatedAt = isoOrNull(row.updated_at);

      await exec.query(pgSql`
        INSERT INTO ${table} (
          id,
          user_id,
          provider,
          external_user_id,
          released,
          verified_by,
          metadata,
          linked_at,
          released_at,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${userId},
          ${String(row.provider)},
          ${String(row.external_user_id)},
          ${Boolean(row.released)},
          ${verifiedBy},
          ${metadataJson}::jsonb,
          ${linkedAt}::timestamptz,
          ${releasedAt}::timestamptz,
          ${createdAt}::timestamptz,
          ${updatedAt}::timestamptz
        )
      `);
    },
    stored: async () => {
      const rows = await pool.query<{
        id: string;
        user_id: string;
        provider: string;
        external_user_id: string;
        released: boolean;
        verified_by: string | null;
        metadata: Record<string, unknown> | null;
        linked_at: string | null;
        released_at: string | null;
      }>(`
        SELECT
          id,
          user_id,
          provider,
          external_user_id,
          released,
          verified_by,
          metadata,
          ${utc('linked_at')},
          ${utc('released_at')}
        FROM "${schema}"."user_identities"
        ORDER BY id COLLATE "C" ASC
      `);
      return rows.rows.map((r) => ({
        _id: new Types.ObjectId(r.id),
        user_id: new Types.ObjectId(r.user_id),
        provider: r.provider,
        external_user_id: r.external_user_id,
        released: r.released,
        ...(r.verified_by !== null ? { verified_by: r.verified_by } : {}),
        ...(r.metadata !== null ? { metadata: r.metadata } : {}),
        ...(r.linked_at !== null ? { linked_at: new Date(r.linked_at) } : {}),
        ...(r.released_at !== null
          ? { released_at: new Date(r.released_at) }
          : {}),
      }));
    },
  };
}

describePostgres('PostgresUserIdentityAdapter on PostgreSQL (#6399)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let emptySchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('uidmain');
    emptySchema = await server.createSchema('uidempty');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('refuses an invalid schema identifier', () => {
    expect(
      () => new PostgresUserIdentityAdapter({} as PgConnection, 'bad-schema!'),
    ).toThrow(/schema/i);
  });

  describeUserIdentityPortContract('PostgreSQL', () =>
    createHarness(pool, schema, emptySchema),
  );

  it('returns an empty list for a non-ObjectId string userId', async () => {
    const port = new PostgresUserIdentityAdapter(pool, schema);
    await expect(port.listForUser('not-an-objectid', true)).resolves.toEqual(
      [],
    );
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeUserIdentityPortContract(`PostgreSQL, ${ZONE}`, () =>
      createHarness(zonedPool, schema, emptySchema),
    );
  });
});
