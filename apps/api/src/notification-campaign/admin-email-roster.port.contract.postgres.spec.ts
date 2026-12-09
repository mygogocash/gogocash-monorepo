import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeAdminEmailRosterPortContract,
  type AdminEmailRosterContractHarness,
} from './admin-email-roster.port.contract';
import { PostgresAdminEmailRosterAdapter } from './admin-email-roster.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-email-roster postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLE = 'user_admins';

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): AdminEmailRosterContractHarness {
  return {
    supportsNonStringEmail: false,
    supportsDuplicateEmails: false,
    port: () => new PostgresAdminEmailRosterAdapter(pool, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    storeAdmins: async (...rows) => {
      for (const row of rows) {
        const id =
          row._id instanceof Types.ObjectId
            ? row._id.toHexString()
            : typeof row._id === 'string'
              ? row._id
              : new Types.ObjectId().toHexString();
        const email = typeof row.email === 'string' ? row.email : null;
        const role = typeof row.role === 'string' ? row.role : null;
        const username = typeof row.username === 'string' ? row.username : null;
        const password = typeof row.password === 'string' ? row.password : null;
        const countryCodes = Array.isArray(row.country_codes)
          ? (row.country_codes as string[])
          : null;
        await pool.query(
          `INSERT INTO "${schema}".${TABLE} (
             id, email, role, username, password, scope_country_codes
           ) VALUES ($1, $2, $3, $4, $5, $6::text[])`,
          [id, email, role, username, password, countryCodes],
        );
      }
    },
    brokenPort: () => new PostgresAdminEmailRosterAdapter(pool, brokenSchema),
    isStoreDownError: (error) =>
      error instanceof Error && (error as { code?: string }).code === '22012',
  };
}

describePostgres('PostgresAdminEmailRosterAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('roster');
    brokenSchema = await server.createSchema('rosterbroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT ''::text AS email, ''::text AS role
       WHERE (1 / 0) = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeAdminEmailRosterPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as PgConnection;
    expect(
      () => new PostgresAdminEmailRosterAdapter(client, 'a"; DROP'),
    ).toThrow(/schema name/);
  });
});
