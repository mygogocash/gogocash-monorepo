import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { applyMigrationFile } from './apply-migration';

/**
 * `applyMigrationFile` on a real PostgreSQL (#6602 step P4 review, Low 2).
 *
 * The helper sets `search_path` so the file's tables land in the schema it was
 * given. That setting must end with the transaction: the connection goes back
 * to the pool, and a `search_path` left on it would send the next caller's
 * unqualified names to another schema.
 */
const skipReason = postgresTestSkipReason();
// One session is looked at twice. A named server may sit behind a pooler that
// gives each statement another session, so this runs on the local server only.
const describeLocal =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;
if (skipReason !== null) {
  console.warn(`[apply-migration spec] skipped: ${skipReason}`);
}

const FILE = '0001_market_app_chrome.sql';

describe('applyMigrationFile, the schema name', () => {
  it('refuses a name outside the pattern before it takes a connection', async () => {
    const pool = { connect: jest.fn() };
    await expect(
      applyMigrationFile(pool as never, FILE, 'a"; DROP'),
    ).rejects.toThrow(/schema name/);
    expect(pool.connect).not.toHaveBeenCalled();
  });
});

describeLocal('applyMigrationFile on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;

  beforeAll(async () => {
    server = await startTestPostgres();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('creates the tables in the given schema and leaves the connection search_path as it was', async () => {
    const schema = await server.createSchema('migrationlocal');
    // One connection: the two looks run on the session the file ran on.
    const pool = server.newPool(1);
    const session = async () => {
      const result = await pool.query(
        `SELECT pg_backend_pid() AS pid,
                current_setting('search_path') AS search_path`,
      );
      return result.rows[0] as { pid: number; search_path: string };
    };

    const before = await session();
    await applyMigrationFile(pool, FILE, schema);

    expect(await session()).toEqual(before);
    expect(before.search_path).not.toContain(schema);
    const made = await pool.query(
      `SELECT table_schema FROM information_schema.tables
       WHERE table_name = 'market_app_chrome' AND table_schema = $1`,
      [schema],
    );
    expect(made.rows).toHaveLength(1);
  });

  it('undoes the whole file when it cannot commit, and gives the connection back', async () => {
    const schema = await server.createSchema('migrationundo');
    const pool = server.newPool(1);
    // The file ran once: a second run fails on the first CREATE.
    await applyMigrationFile(pool, FILE, schema);
    await expect(applyMigrationFile(pool, FILE, schema)).rejects.toThrow();
    // The one connection is free again and not left inside a failed transaction.
    const after = await pool.query(
      `SELECT current_setting('search_path') AS search_path`,
    );
    expect(
      (after.rows[0] as { search_path: string }).search_path,
    ).not.toContain(schema);
  });
});
