import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';

import { PostgresAppOpenPopupAdapter } from './app-open-popup.postgres.adapter';
import type { AppOpenPopupRow } from './app-open-popup.port';
import { describeAppOpenPopupPortContract } from './app-open-popup.port.contract';
import { APP_OPEN_POPUP_SET_KEY } from './schemas/app-open-popup.schema';

/**
 * #6410 Part 2a: the app-open popup's port on a PostgreSQL 19, running the
 * same contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the spec skips, as the
 * real-MongoDB specs do without a server. Under `GOGOCASH_TEST_PG=1` a
 * missing server fails the file instead of skipping.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[app-open-popup postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'app_open_popup_sets';
const ZONE = 'America/New_York';

/**
 * The zone cases change the throwaway server's database TimeZone. A named
 * server is never altered, so they run on the local server only.
 */
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

function popup(overrides: Partial<AppOpenPopupRow> = {}): AppOpenPopupRow {
  return {
    popup_id: 'pop-a',
    order: 1,
    image_desktop: 'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
    image_mobile: 'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
    link: 'quest',
    duration: '5',
    start_date: '2026-11-01',
    end_forever: false,
    end_date: '2026-11-30',
    enabled: true,
    platforms: ['web', 'ios', 'android'],
    ...overrides,
  };
}

const X = popup({ popup_id: 'pop-x', link: 'first' });
const Y = popup({ popup_id: 'pop-y', link: 'second', order: 2 });
const X_AGAIN = popup({ popup_id: 'pop-x', link: 'third' });

function harness(
  prisma: SpecPrismaClient,
  pool: Pool,
  schema: string,
  brokenSchema: string,
) {
  return {
    port: () => new PostgresAppOpenPopupAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: async () => {
      const result = await pool.query(
        `SELECT key, market, popups FROM "${schema}".${TABLE} ORDER BY id`,
      );
      return result.rows.map(
        (row: { key: string; market: string | null; popups: unknown }) => {
          const stored: Record<string, unknown> = {
            key: row.key,
            popups: row.popups,
          };
          if (row.market !== null) stored.market = row.market;
          return stored;
        },
      );
    },
    storeLegacyThSet: async (popups: AppOpenPopupRow[]) => {
      await pool.query(
        `INSERT INTO "${schema}".${TABLE}
           (key, popups, created_at, updated_at)
         VALUES ($1, $2::jsonb, '2026-11-01T00:00:00.000Z'::timestamptz,
                 '2026-11-01T00:00:00.000Z'::timestamptz)`,
        [APP_OPEN_POPUP_SET_KEY, JSON.stringify(popups)],
      );
    },
    legacyKey: APP_OPEN_POPUP_SET_KEY,
    brokenPort: () => new PostgresAppOpenPopupAdapter(prisma, brokenSchema),
  };
}

describePostgres('PostgresAppOpenPopupAdapter on PostgreSQL (#6410)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let prisma: SpecPrismaClient;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0009_app_open_popup_sets.sql', schema);
    // A view every read of which fails (division by zero) and which takes no
    // write (a view like this is not updatable). The columns the adapter
    // selects are the ones that divide, so a planner that drops an unselected
    // column still throws.
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
       SELECT (1 / 0)::bigint AS id,
              (1 / 0)::text AS key,
              (1 / 0)::text AS market,
              to_jsonb((1 / 0)::text) AS popups,
              now() AS created_at,
              now() AS updated_at`,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  describeAppOpenPopupPortContract('PostgreSQL', () =>
    harness(prisma, pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as SpecPrismaClient;
    expect(() => new PostgresAppOpenPopupAdapter(client, 'a"; DROP')).toThrow(
      /schema name/,
    );
  });

  it('keeps the unique key and the partial unique market index', async () => {
    const constraints = await pool.query(
      `SELECT conname, pg_get_constraintdef(c.oid) AS definition
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = '${schema}' AND t.relname = '${TABLE}'
         AND c.contype = 'u'`,
    );
    expect(constraints.rows).toEqual([
      {
        conname: 'uniq_app_open_popup_set_key',
        definition: 'UNIQUE (key)',
      },
    ]);
    const indexes = await pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
       WHERE schemaname = '${schema}' AND indexname = 'uniq_app_open_popup_set_market'`,
    );
    expect(indexes.rows).toHaveLength(1);
    expect(indexes.rows[0].indexdef).toContain(
      'UNIQUE INDEX uniq_app_open_popup_set_market',
    );
    expect(indexes.rows[0].indexdef).toContain('WHERE (market IS NOT NULL)');
  });

  describe('missing-field and scope-widening', () => {
    const port = () => new PostgresAppOpenPopupAdapter(prisma, schema);

    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    // market may be null (the legacy singleton). Every other column the
    // table stores is NOT NULL, so omitting it is refused and nothing is read.
    it.each(['key', 'popups', 'created_at', 'updated_at'])(
      'refuses a row that lacks %s, and the market stays unread',
      async (column) => {
        const columns = ['key', 'popups', 'created_at', 'updated_at'];
        const values: Record<string, string> = {
          key: `'VN'`,
          popups: `'[]'::jsonb`,
          created_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
          updated_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
        };
        const kept = columns.filter((name) => name !== column);
        const error = await pool
          .query(
            `INSERT INTO "${schema}".${TABLE} (${kept.join(', ')})
             VALUES (${kept.map((name) => values[name]).join(', ')})`,
          )
          .then(
            () => undefined,
            (caught: unknown) => caught,
          );
        expect(sqlStateOf(error)).toBe('23502');
        await expect(port().findMarketSet('VN')).resolves.toBeNull();
      },
    );

    it('refuses an empty key and a popups value that is not an array', async () => {
      const emptyKey = await pool
        .query(
          `INSERT INTO "${schema}".${TABLE}
             (key, popups, created_at, updated_at)
           VALUES ('', '[]'::jsonb, now(), now())`,
        )
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(sqlStateOf(emptyKey)).toBe('23514');
      const objectPopups = await pool
        .query(
          `INSERT INTO "${schema}".${TABLE}
             (key, popups, created_at, updated_at)
           VALUES ('k', '{}'::jsonb, now(), now())`,
        )
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(sqlStateOf(objectPopups)).toBe('23514');
      const left = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".${TABLE}`,
      );
      expect(left.rows).toEqual([{ count: '0' }]);
    });

    // Several sets may have no market. A second set for one market may not.
    it('admits several sets with no market and refuses a second set for the same market', async () => {
      await pool.query(
        `INSERT INTO "${schema}".${TABLE}
           (key, popups, created_at, updated_at)
         VALUES
           ('default', '[]'::jsonb, now(), now()),
           ('other', '[]'::jsonb, now(), now())`,
      );
      await pool.query(
        `INSERT INTO "${schema}".${TABLE}
           (key, market, popups, created_at, updated_at)
         VALUES ('VN', 'VN', '[]'::jsonb, now(), now())`,
      );
      const second = await pool
        .query(
          `INSERT INTO "${schema}".${TABLE}
             (key, market, popups, created_at, updated_at)
           VALUES ('VN2', 'VN', '[]'::jsonb, now(), now())`,
        )
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      expect(sqlStateOf(second)).toBe('23505');
      const markets = await pool.query<{ market: string | null }>(
        `SELECT market FROM "${schema}".${TABLE} ORDER BY id`,
      );
      expect(markets.rows.map((row) => row.market)).toEqual([null, null, 'VN']);
    });

    // The decoys are stored first: the longer market, then the other case.
    // A prefix (`market LIKE 'TH%'`), a dropped predicate (ORDER BY id) and
    // a case fold each return one of those rows.
    it('findMarketSet(TH) returns the TH row, not the longer market stored first', async () => {
      const decoy = popup({ popup_id: 'pop-thx', link: 'longer' });
      const wanted = popup({ popup_id: 'pop-th', link: 'exact' });
      await port().replaceMarketSet('THX', [decoy]);
      await port().replaceMarketSet('TH', [wanted]);
      const found = await port().findMarketSet('TH');
      expect(found).toEqual(
        expect.objectContaining({ key: 'TH', market: 'TH', popups: [wanted] }),
      );
      await expect(port().findMarketSet('THX')).resolves.toEqual(
        expect.objectContaining({ key: 'THX', market: 'THX', popups: [decoy] }),
      );
    });

    it('findMarketSet(th) returns the lowercase row, and findMarketSet(TH) returns the TH row', async () => {
      const lower = popup({ popup_id: 'pop-lower', link: 'lower' });
      const upper = popup({ popup_id: 'pop-upper', link: 'upper' });
      await port().replaceMarketSet('th', [lower]);
      await port().replaceMarketSet('TH', [upper]);
      await expect(port().findMarketSet('th')).resolves.toEqual(
        expect.objectContaining({ key: 'th', market: 'th', popups: [lower] }),
      );
      await expect(port().findMarketSet('TH')).resolves.toEqual(
        expect.objectContaining({ key: 'TH', market: 'TH', popups: [upper] }),
      );
      await expect(port().findThSet()).resolves.toEqual(
        expect.objectContaining({ key: 'TH', market: 'TH', popups: [upper] }),
      );
    });

    it('a market with no set is null even when other sets are stored', async () => {
      await port().replaceMarketSet('THX', [popup({ popup_id: 'pop-thx' })]);
      await port().replaceMarketSet('TH', [popup({ popup_id: 'pop-th' })]);
      await expect(port().findMarketSet('SG')).resolves.toBeNull();
    });

    it('platforms keeps its default and its array through a round trip', async () => {
      const withDefault = popup({
        popup_id: 'pop-default',
        platforms: ['web', 'ios', 'android'],
      });
      const custom = popup({
        popup_id: 'pop-custom',
        order: 2,
        platforms: ['android', 'ios'],
      });
      await port().replaceMarketSet('VN', [withDefault, custom]);
      const found = await port().findMarketSet('VN');
      expect(found).toEqual(
        expect.objectContaining({ popups: [withDefault, custom] }),
      );
    });

    it('replacing with X, then Y, then X again reads X, and replacing twice keeps one row', async () => {
      await port().replaceMarketSet('VN', [X]);
      await port().replaceMarketSet('VN', [Y]);
      await port().replaceMarketSet('VN', [X_AGAIN]);
      await expect(port().findMarketSet('VN')).resolves.toEqual(
        expect.objectContaining({
          key: 'VN',
          market: 'VN',
          popups: [X_AGAIN],
        }),
      );
      const stored = await pool.query<{ count: string; link: string }>(
        `SELECT (count(*) OVER ())::text AS count,
                popups->0->>'link' AS link
         FROM "${schema}".${TABLE}`,
      );
      expect(stored.rows).toEqual([{ count: '1', link: 'third' }]);
    });

    // The bound instant is frozen. A newer-only conflict keeps pop-old when
    // the stored updated_at is equal to that instant or later than it.
    it('a replace wins when its bound instant equals the stored updated_at and when it is earlier', async () => {
      const bound = '2026-06-01T12:00:00.000Z';
      const later = '2099-01-01T00:00:00.000Z';
      const oldPopup = popup({ popup_id: 'pop-old', link: 'old' });
      const next = popup({ popup_id: 'pop-new', link: 'new' });
      const seedMarket = (updatedAt: string) =>
        pool.query(
          `INSERT INTO "${schema}".${TABLE}
             (key, market, popups, created_at, updated_at)
           VALUES ('VN', 'VN', $1::jsonb, $2::timestamptz, $2::timestamptz)`,
          [JSON.stringify([oldPopup]), updatedAt],
        );
      const seedLegacy = (updatedAt: string) =>
        pool.query(
          `INSERT INTO "${schema}".${TABLE}
             (key, popups, created_at, updated_at)
           VALUES ('default', $1::jsonb, $2::timestamptz, $2::timestamptz)`,
          [JSON.stringify([oldPopup]), updatedAt],
        );
      jest.useFakeTimers({
        now: new Date(bound),
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      try {
        await seedMarket(bound);
        await expect(port().replaceMarketSet('VN', [next])).resolves.toEqual(
          expect.objectContaining({
            key: 'VN',
            market: 'VN',
            popups: [next],
          }),
        );
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
        await seedMarket(later);
        await expect(port().replaceMarketSet('VN', [next])).resolves.toEqual(
          expect.objectContaining({
            key: 'VN',
            market: 'VN',
            popups: [next],
          }),
        );
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
        await seedLegacy(bound);
        await expect(port().replaceThSet([next])).resolves.toEqual({
          key: 'default',
          popups: [next],
        });
        await pool.query(`TRUNCATE "${schema}".${TABLE}`);
        await seedLegacy(later);
        await expect(port().replaceThSet([next])).resolves.toEqual({
          key: 'default',
          popups: [next],
        });
      } finally {
        jest.useRealTimers();
      }
    });

    // THX and th sit in front of both replaceThSet writes. A widened lookup
    // or update returns one of those keys where default was written.
    it('replaceThSet writes the legacy singleton, then only the TH set, and leaves THX and th', async () => {
      const thx = popup({ popup_id: 'pop-thx', link: 'longer' });
      const lower = popup({ popup_id: 'pop-lower', link: 'lower' });
      const legacy = popup({ popup_id: 'pop-legacy', link: 'legacy' });
      const named = popup({ popup_id: 'pop-th', link: 'th' });
      const replaced = popup({ popup_id: 'pop-replaced', link: 'replaced' });
      const rows = harness(prisma, pool, schema, brokenSchema).stored;
      await port().replaceMarketSet('THX', [thx]);
      await port().replaceMarketSet('th', [lower]);
      await expect(port().replaceThSet([legacy])).resolves.toEqual({
        key: 'default',
        popups: [legacy],
      });
      expect(await rows()).toEqual([
        { key: 'THX', market: 'THX', popups: [thx] },
        { key: 'th', market: 'th', popups: [lower] },
        { key: 'default', popups: [legacy] },
      ]);
      await port().replaceMarketSet('TH', [named]);
      await expect(port().replaceThSet([replaced])).resolves.toEqual({
        key: 'TH',
        market: 'TH',
        popups: [replaced],
      });
      expect(await rows()).toEqual([
        { key: 'THX', market: 'THX', popups: [thx] },
        { key: 'th', market: 'th', popups: [lower] },
        { key: 'default', popups: [legacy] },
        { key: 'TH', market: 'TH', popups: [replaced] },
      ]);
    });

    it('writes the store timestamp as a UTC instant', async () => {
      const before = Date.now();
      await port().replaceMarketSet('VN', [popup()]);
      const after = Date.now();
      const result = await pool.query<{ updated_at: string }>(
        `SELECT to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
         FROM "${schema}".${TABLE} WHERE key = 'VN'`,
      );
      const instant = new Date(result.rows[0].updated_at).getTime();
      expect(instant).toBeGreaterThanOrEqual(before - 1000);
      expect(instant).toBeLessThanOrEqual(after + 1000);
    });
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let zonePrisma: SpecPrismaClient;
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
      zonePrisma = await prismaOnPool(server.newPool(2));
    });

    afterAll(async () => {
      await zonePrisma?.$disconnect().catch(() => undefined);
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeAppOpenPopupPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePrisma, zonePool, schema, brokenSchema),
    );

    it('writes the store timestamp as a UTC instant in this zone', async () => {
      const before = Date.now();
      await new PostgresAppOpenPopupAdapter(
        zonePrisma,
        schema,
      ).replaceMarketSet('ZONE', [popup({ popup_id: 'pop-zone' })]);
      const after = Date.now();
      const result = await zonePool.query<{ updated_at: string }>(
        `SELECT to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at
         FROM "${schema}".${TABLE} WHERE key = 'ZONE'`,
      );
      const instant = new Date(result.rows[0].updated_at).getTime();
      expect(instant).toBeGreaterThanOrEqual(before - 1000);
      expect(instant).toBeLessThanOrEqual(after + 1000);
    });
  });

  // The failing view throws on the first read, so it never reaches this one.
  // The first read answers no row; the second rejects.
  it('findThSet throws when the legacy read fails after the TH read answers no row', async () => {
    let reads = 0;
    const stub = {
      $queryRaw: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve([]);
        return Promise.reject(new Error('legacy read failed'));
      },
      $executeRaw: () => Promise.resolve(0),
    };
    const adapter = new PostgresAppOpenPopupAdapter(
      stub as unknown as SpecPrismaClient,
    );
    await expect(adapter.findThSet()).rejects.toThrow('legacy read failed');
    expect(reads).toBe(2);
  });
});
