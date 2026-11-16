import { raw as sqlRaw, sqltag as sql } from '@prisma/client/runtime/client';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { PostgresAppChromeAdapter } from './app-chrome.postgres.adapter';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

/**
 * What Prisma 7.10.1 does to the one value of `market_app_chrome` it can
 * damage: the instant `updated_at` (`timestamptz`). The table has no number
 * column and no unique-violation path (both writes are `ON CONFLICT`), so
 * nothing else of Prisma's known behaviour applies; the one number the adapter
 * sends, the read limit, is bound as text and is pinned below.
 *
 * The shared contract and the parity spec use instants at UTC. This spec runs
 * the same adapter on a database whose TimeZone is not UTC, and reads the
 * stored instant back through a second path, the raw `pg` pool.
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

describePostgres('PostgresAppChromeAdapter, Prisma behaviour (#6602)', () => {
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
    const prisma = {} as SpecPrismaClient;
    expect(() => new PostgresAppChromeAdapter(prisma, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });

  it('refuses a read limit that is not a number, instead of reading with no limit', async () => {
    const prisma = await prismaOnPool(server.newPool(2));
    try {
      const port = new PostgresAppChromeAdapter(prisma, schema);
      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
        const error = await port.listCells({ maxTimeMS: bad }).then(
          () => undefined,
          (caught: unknown) => caught,
        );
        // 22023: invalid_parameter_value. A number bound as a JSON number
        // would arrive as null and set no limit; the limit is text.
        expect([bad, sqlStateOf(error)]).toEqual([bad, '22023']);
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  // #6602 P4 review, Low 1. A limit set for the session instead of for the
  // transaction would stay on the pooled connection and cancel later work.
  describeLocal('the read limit and the connection it ran on', () => {
    it('leaves the connection with the limit it had before the read', async () => {
      // One connection: the two looks run on the session the read used.
      const prisma = await prismaOnPool(server.newPool(1));
      try {
        const port = new PostgresAppChromeAdapter(prisma, schema);
        const session = () =>
          prisma.$queryRaw<{ pid: number; statement_limit: string }[]>(
            sql`SELECT pg_backend_pid() AS pid,
                       current_setting('statement_timeout') AS statement_limit`,
          );
        const [before] = await session();
        await port.listCells({ maxTimeMS: 4_321 });
        const [after] = await session();
        expect(after).toEqual(before);
        expect(before.statement_limit).not.toBe('4321ms');
      } finally {
        await prisma.$disconnect();
      }
    });
  });

  describeZones.each(ZONES)('with the database TimeZone %s', (zone) => {
    let database: string;
    let rows: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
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
      prisma = await prismaOnPool(server.newPool(2));
      port = new PostgresAppChromeAdapter(prisma, schema);
    });

    afterAll(async () => {
      await prisma?.$disconnect().catch(() => undefined);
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

    it('pins the two Prisma behaviours the adapter works around', async () => {
      // A bound Date is sent as wall time with no offset: the server reads
      // it in its own zone, so the stored instant is not the one given.
      await prisma.$executeRaw(
        sql`INSERT INTO ${rawTable(schema)}
              (market, slot, destination, updated_at, updated_by)
            VALUES ('TH', 'bottom_nav_4', 'quest', ${INSTANT}, 'zone-spec')`,
      );
      expect(await storedInstant()).not.toBe(ISO);
      // A bare timestamptz comes back with its offset overwritten.
      await rows.query(
        `UPDATE "${schema}".market_app_chrome
         SET updated_at = $1::timestamptz`,
        [ISO],
      );
      const bare = await prisma.$queryRaw<{ updated_at: Date }[]>(
        sql`SELECT updated_at FROM ${rawTable(schema)}`,
      );
      expect(bare[0].updated_at.toISOString()).not.toBe(ISO);
      const [cell] = await port.listCells();
      expect((cell.updated_at as Date).toISOString()).toBe(ISO);
    });
  });
});

function rawTable(schema: string) {
  // `schema` is a name this spec created.
  return sqlRaw(`"${schema}".market_app_chrome`);
}
