import { Kysely, PostgresDialect } from 'kysely';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  externalPostgresConfigured,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { PostgresAppChromeAdapter } from './app-chrome.postgres.adapter';

/**
 * #6589 Part 3 preparation: what is true of the server `POSTGRES_TEST_URL`
 * names, in text that is safe to paste into a pull request.
 *
 * It runs in external mode only; without the variable it skips. It reports
 * these facts and no others:
 *
 * - the major version number (not the full version string);
 * - the database encoding;
 * - the database's collation and character type, or its ICU locale, and
 *   whether the default collation is deterministic;
 * - the default transaction isolation;
 * - what TLS the test helper itself enforces, as a fixed line (the server's
 *   own view in `pg_stat_ssl` is not read, because behind a proxy it does not
 *   describe this machine's link);
 * - whether the endpoint behaves like a transaction-mode pooler.
 *
 * It never prints the host, the port, the user, the database name, a role
 * name or the full version string. The helper redacts every error, and this
 * file prints only the values built below.
 *
 * It also answers the collation question on THAT server: two keys that differ
 * only by letter case, and two that differ only by Unicode normal form, are
 * distinct keys under the unique constraint. It writes in a random schema of
 * its own, which the helper drops.
 *
 * The pooler check is a heuristic, the same idea as the library test's
 * session and prepared statement cases: six clients are open at once and each
 * asks for its backend process number. A direct connection gives each client
 * its own backend. A transaction-mode pooler gives them fewer, because it
 * hands out a backend for one transaction at a time. The numbers themselves
 * are not printed.
 */
// Throws, and so fails the file, when the variable is empty or has no TLS
// `sslmode`: a hosted run must never skip or fall back without saying so.
const external = externalPostgresConfigured();
const describeExternal = external ? describe : describe.skip;
if (!external) {
  console.warn(
    '[app-chrome postgres facts spec] skipped: POSTGRES_TEST_URL is not set',
  );
}

const CLIENTS = 6;
const ROUNDS = 3;
/** A locale name such as en_US.UTF-8 or C; anything else is not printed. */
const LOCALE_SHAPE = /^[A-Za-z0-9_.@-]{1,64}$/;

const ISOLATIONS = [
  'read uncommitted',
  'read committed',
  'repeatable read',
  'serializable',
];

const printable = (value: unknown): string =>
  typeof value === 'string' && LOCALE_SHAPE.test(value)
    ? value
    : 'not printable';

describeExternal('facts of the PostgreSQL server (#6589 Part 3)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;

  beforeAll(async () => {
    server = await startTestPostgres();
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('reports the facts that matter and nothing that names the server', async () => {
    const pool = server.newPool(CLIENTS);
    const lines: string[] = [];

    const version = await pool.query('SHOW server_version_num');
    const versionNumber = Number(version.rows[0].server_version_num);
    expect(Number.isInteger(versionNumber)).toBe(true);
    lines.push(`major version: ${Math.floor(versionNumber / 10000)}`);

    const database = await pool.query(
      `SELECT pg_encoding_to_char(d.encoding) AS encoding,
              to_jsonb(d) AS row
       FROM pg_database d WHERE d.datname = current_database()`,
    );
    const row = database.rows[0].row as Record<string, unknown>;
    lines.push(`encoding: ${printable(database.rows[0].encoding)}`);
    const provider = { c: 'libc', i: 'icu', b: 'builtin' }[
      String(row.datlocprovider)
    ];
    lines.push(`locale provider: ${provider ?? 'unknown'}`);
    // PostgreSQL 17 names the column `datlocale`; 15 and 16 `daticulocale`.
    const icu = row.datlocale ?? row.daticulocale;
    lines.push(
      provider === 'icu' || provider === 'builtin'
        ? `locale: ${printable(icu)}`
        : `datcollate: ${printable(row.datcollate)}, datctype: ${printable(row.datctype)}`,
    );
    const deterministic = await pool.query(
      `SELECT collisdeterministic FROM pg_collation WHERE collname = 'default'`,
    );
    const isDeterministic = deterministic.rows[0]?.collisdeterministic;
    lines.push(
      `default collation deterministic: ${isDeterministic === true ? 'yes' : isDeterministic === false ? 'no' : 'not readable'}`,
    );

    const isolation = await pool.query('SHOW default_transaction_isolation');
    lines.push(
      `default transaction isolation: ${
        ISOLATIONS.includes(isolation.rows[0].default_transaction_isolation)
          ? isolation.rows[0].default_transaction_isolation
          : 'not printable'
      }`,
    );

    // The server's own view of the session (`pg_stat_ssl`) is not asked:
    // behind a managed proxy it describes the proxy's link to the database,
    // not this machine's link. The helper enforces the client side.
    lines.push(
      'TLS from this machine: required and certificate-checked by the test helper (the helper refuses any other connection)',
    );

    // One failed connect must not strand the others: wait for all of them,
    // release the ones that worked, then fail.
    const attempts = await Promise.allSettled(
      Array.from({ length: CLIENTS }, () => pool.connect()),
    );
    const clients = attempts.flatMap((attempt) =>
      attempt.status === 'fulfilled' ? [attempt.value] : [],
    );
    const backends = new Set<string>();
    try {
      const failed = attempts.find((attempt) => attempt.status === 'rejected');
      if (failed) throw (failed as PromiseRejectedResult).reason;
      for (let round = 0; round < ROUNDS; round += 1) {
        for (const client of clients) {
          const result = await client.query(
            'SELECT pg_backend_pid()::text AS pid',
          );
          backends.add(String(result.rows[0].pid));
        }
      }
    } finally {
      for (const client of clients) client.release();
    }
    lines.push(
      backends.size < CLIENTS
        ? `transaction-mode pooler: likely (${CLIENTS} clients shared ${backends.size} backends)`
        : `transaction-mode pooler: no (${CLIENTS} clients used ${backends.size} backends)`,
    );

    console.info(
      [
        'SERVER FACTS (safe to paste)',
        ...lines.map((line) => `  ${line}`),
      ].join('\n'),
    );
  });

  it('keeps keys that differ only by case or by Unicode form distinct, on this server', async () => {
    const schema = await server.createSchema('facts');
    const pool = server.newPool(2);
    const db = new Kysely<any>({ dialect: new PostgresDialect({ pool }) });
    await applyMigrationFile(db, '0001_market_app_chrome.sql', schema);
    const port = new PostgresAppChromeAdapter(db.withSchema(schema));
    const at = new Date('2026-11-01T01:02:03.004Z');
    const base = {
      slot: 'bottom_nav_4' as const,
      destination: 'd',
      updated_at: at,
      updated_by: 'facts',
    };
    const keys = ['XA', 'xa', 'Xa', 'Xé', 'Xé'];
    for (const market of keys) {
      await port.upsertCell({ ...base, market, badge: 'none' });
    }
    const cells = await port.listCells();
    expect(cells.map((cell) => cell.market)).toEqual(keys);

    // The same key twice is still one key: the constraint does its job.
    const duplicate = await pool
      .query(
        `INSERT INTO "${schema}".market_app_chrome
           (market, slot, destination, updated_at, updated_by)
         VALUES ('XA', 'bottom_nav_4', 'd', now(), 'facts')`,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect((duplicate as { code?: string }).code).toBe('23505');
    expect((duplicate as { constraint?: string }).constraint).toBe(
      'uniq_market_slot',
    );
    await db.destroy();
    console.info(
      [
        'COLLATION ON THIS SERVER (safe to paste)',
        '  keys that differ only by letter case are distinct: yes',
        '  keys that differ only by Unicode normal form are distinct: yes',
        '  the same key twice violates uniq_market_slot (23505): yes',
      ].join('\n'),
    );
  });
});
