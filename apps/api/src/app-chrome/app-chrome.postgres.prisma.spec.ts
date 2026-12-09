import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  pgSql,
  pgTable,
  wrapPgExecutor,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { PostgresAppChromeAdapter } from './app-chrome.postgres.adapter';

/**
 * Direct `pg` timezone & statement_timeout invariants for `market_app_chrome`
 * (#6602, #6529 3A — replaces the former Prisma workaround checks).
 *
 * Runs the adapter on databases whose TimeZone is non-UTC (`Asia/Bangkok`,
 * `America/New_York`) and verifies `pg` preserves the exact UTC instant
 * round-trip without offset shifting.
 */
const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[app-chrome postgres prisma spec] skipped: ${skipReason}`);
}
// The zone is set on the throwaway server's database. A named server is never
// altered, so the zone cases run on the local server only. So does the case
// that looks at one session twice: a named server may sit behind a pooler that
// gives each statement another session.
const describeLocal =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;
const describeZones = describeLocal;

const INSTANT = new Date('2026-11-01T05:00:00.123Z');
const ISO = '2026-11-01T05:00:00.123Z';
const ZONES = ['Asia/Bangkok', 'America/New_York'] as const;

describePostgres(
  'PostgresAppChromeAdapter, direct pg behaviour (#6602, #6529 3A)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('prismabehaviour');
      await applyMigrationFile(
        server.newPool(1),
        '0001_market_app_chrome.sql',
        schema,
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses a schema name that is not lowercase letters, digits and _', () => {
      const conn = {} as PgPoolConnection;
      expect(() => new PostgresAppChromeAdapter(conn, 'a"; DROP')).toThrow(
        /schema name/,
      );
    });

    it('refuses a read limit that is not a number, instead of reading with no limit', async () => {
      const pool = server.newPool(2);
      const port = new PostgresAppChromeAdapter(pool, schema);
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
        const error = await port.listCells({ maxTimeMS: bad }).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        // 22023: invalid_parameter_value. A number bound as a JSON number
        // would arrive as null and set no limit; the limit is text.
        expect([bad, sqlStateOf(error)]).toEqual([bad, '22023']);
      }
    });

    // #6602 P4 review, Low 1. A limit set for the session instead of for the
    // transaction would stay on the pooled connection and cancel later work.
    describeLocal('the read limit and the connection it ran on', () => {
      it('leaves the connection with the limit it had before the read', async () => {
        // One connection: the two looks run on the session the read used.
        const pool = server.newPool(1);
        const port = new PostgresAppChromeAdapter(pool, schema);
        const session = async () => {
          const res = await pool.query<{
            pid: number;
            statement_limit: string;
          }>(
            `SELECT pg_backend_pid() AS pid,
                  current_setting('statement_timeout') AS statement_limit`,
          );
          return res.rows;
        };
        const [before] = await session();
        await port.listCells({ maxTimeMS: 4_321 });
        const [after] = await session();
        expect(after).toEqual(before);
        expect(before.statement_limit).not.toBe('4321ms');
      });
    });

    describeZones.each(ZONES)('with the database TimeZone %s', (zone) => {
      let database: string;
      let rows: ReturnType<TestPostgres['newPool']>;
      let zonePool: ReturnType<TestPostgres['newPool']>;
      let port: PostgresAppChromeAdapter;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        rows = server.newPool(1);
        const current = await rows.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await rows.query(`ALTER DATABASE ${database} SET TimeZone = '${zone}'`);
        process.env.TZ = zone;
        // New connections only: these pools open after the change.
        rows = server.newPool(1);
        zonePool = server.newPool(2);
        port = new PostgresAppChromeAdapter(zonePool, schema);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      beforeEach(async () => {
        await rows.query(`TRUNCATE "${schema}".market_app_chrome`);
      });

      const storedInstant = async (): Promise<string> => {
        const result = await rows.query(
          `SELECT to_char(updated_at AT TIME ZONE 'UTC',
                        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS instant
         FROM "${schema}".market_app_chrome`,
        );
        return (result.rows[0] as { instant: string }).instant;
      };

      it('is the zone the cases below run in', async () => {
        const shown = await rows.query('SHOW TimeZone');
        expect((shown.rows[0] as { TimeZone: string }).TimeZone).toBe(zone);
      });

      it('stores the instant it was given, read back on the raw pg pool', async () => {
        await port.upsertCell({
          market: 'TH',
          slot: 'bottom_nav_4',
          destination: 'quest',
          badge: 'beta',
          updated_at: INSTANT,
          updated_by: 'zone-spec',
        });
        expect(await storedInstant()).toBe(ISO);
        await port.insertCellIfAbsent({
          market: 'SG',
          slot: 'bottom_nav_4',
          destination: 'quest',
          updated_at: INSTANT,
          updated_by: 'zone-spec',
        });
        const result = await rows.query(
          `SELECT to_char(updated_at AT TIME ZONE 'UTC',
                        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS instant
         FROM "${schema}".market_app_chrome WHERE market = 'SG'`,
        );
        expect((result.rows[0] as { instant: string }).instant).toBe(ISO);
      });

      it('lists the instant a raw pg insert stored, the same instant', async () => {
        await rows.query(
          `INSERT INTO "${schema}".market_app_chrome
           (market, slot, destination, updated_at, updated_by)
         VALUES ('TH', 'bottom_nav_4', 'quest', $1::timestamptz, 'zone-spec')`,
          [ISO],
        );
        const [cell] = await port.listCells();
        expect((cell.updated_at as Date).toISOString()).toBe(ISO);
      });

      it('preserves exact UTC instants on bound Date writes and bare timestamptz reads with direct pg', async () => {
        const exec = wrapPgExecutor(zonePool);
        await exec.execute(
          pgSql`INSERT INTO ${pgTable('market_app_chrome', schema)}
                (market, slot, destination, updated_at, updated_by)
              VALUES ('TH', 'bottom_nav_4', 'quest', ${INSTANT}, 'zone-spec')`,
        );
        expect(await storedInstant()).toBe(ISO);
        await rows.query(
          `UPDATE "${schema}".market_app_chrome
         SET updated_at = $1::timestamptz`,
          [ISO],
        );
        const bare = await exec.query<{ updated_at: Date }>(
          pgSql`SELECT updated_at FROM ${pgTable('market_app_chrome', schema)}`,
        );
        expect(bare[0].updated_at.toISOString()).toBe(ISO);
        const [cell] = await port.listCells();
        expect((cell.updated_at as Date).toISOString()).toBe(ISO);
      });
    });
  },
);
