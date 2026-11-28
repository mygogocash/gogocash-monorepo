import { randomBytes } from 'node:crypto';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { sqlStateOf } from 'src/data-access/postgres/transaction-retry';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { prismaOnPool } from 'src/test-support/prisma-on-pool';

import {
  PostgresDiscoverSectionAdapter,
  type DiscoverSectionPrisma,
} from './discover-section.postgres.adapter';
import { describeDiscoverSectionPortContract } from './discover-section.port.contract';

/**
 * #6417 Part 1a: the discover section's port on a PostgreSQL 19, running the
 * same contract as the MongoDB adapter.
 *
 * The server is a throwaway one the helper starts from the binaries in
 * `POSTGRES_TEST_BIN` (`npm run test:pg` sets it), or the one
 * `POSTGRES_TEST_URL` names. Without either, the spec skips, as the
 * real-MongoDB specs do without a server. Under `GOGOCASH_TEST_PG=1` a
 * missing server fails the file instead of skipping.
 *
 * The process zone is the command's `TZ`. Setting `process.env.TZ` in this
 * file would not change it.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[discover-section postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'discover_sections';

const DO_NOT_FAKE = [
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
] as const;

type Pool = ReturnType<TestPostgres['newPool']>;

type StoredRow = {
  id: string;
  type: string;
  title: string;
  sort_order: number;
  is_active: boolean;
  items: unknown;
  created_at: Date;
  updated_at: Date;
  version: number | null;
};

function newId(): string {
  return randomBytes(12).toString('hex');
}

function harness(
  prisma: DiscoverSectionPrisma,
  pool: Pool,
  schema: string,
  brokenSchema: string,
) {
  return {
    port: () => new PostgresDiscoverSectionAdapter(prisma, schema),
    reset: async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    },
    stored: async () => {
      const result = await pool.query<StoredRow>(
        `SELECT id, type, title, sort_order, is_active, items,
                created_at, updated_at, version
         FROM "${schema}".${TABLE}
         ORDER BY seq`,
      );
      return result.rows.map((row) => {
        const stored: Record<string, unknown> = {
          _id: row.id,
          type: row.type,
          title: row.title,
          sort_order: row.sort_order,
          is_active: row.is_active,
          items: row.items,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        };
        if (row.version !== null) stored.__v = row.version;
        return stored;
      });
    },
    store: async (...sections: Array<Record<string, unknown>>) => {
      for (const section of sections) {
        await pool.query(
          `INSERT INTO "${schema}".${TABLE}
             (id, type, title, sort_order, is_active, items, version, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6::json, $7, $8, $9)`,
          [
            typeof section._id === 'string' ? section._id : newId(),
            section.type,
            section.title,
            section.sort_order,
            section.is_active,
            JSON.stringify(section.items ?? []),
            typeof section.__v === 'number' ? section.__v : null,
            section.createdAt,
            section.updatedAt,
          ],
        );
      }
    },
    missingId: () => newId(),
    brokenPort: () => new PostgresDiscoverSectionAdapter(prisma, brokenSchema),
  };
}

describePostgres('PostgresDiscoverSectionAdapter on PostgreSQL (#6417)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let prisma: DiscoverSectionPrisma & { $disconnect(): Promise<void> };
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    prisma = await prismaOnPool(pool);
    await applyMigrationFile(pool, '0010_discover_sections.sql', schema);
    await pool.query(
      `CREATE VIEW "${brokenSchema}".${TABLE} AS
         SELECT 1 / 0 AS seq, ''::text AS id, ''::text AS type, ''::text AS title,
           0 AS sort_order, true AS is_active, '[]'::json AS items,
           0 AS version, now() AS created_at, now() AS updated_at`,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect().catch(() => undefined);
    await server?.stop();
  });

  describeDiscoverSectionPortContract('PostgreSQL', () =>
    harness(prisma, pool, schema, brokenSchema),
  );

  it('refuses a schema name that is not lowercase letters, digits and _', () => {
    const client = {} as DiscoverSectionPrisma;
    expect(
      () => new PostgresDiscoverSectionAdapter(client, 'a"; DROP'),
    ).toThrow(/schema name/);
  });

  it('keeps the unique type key and allows a missing version', async () => {
    const result = await pool.query<{ conname: string; definition: string }>(
      `SELECT conname, pg_get_constraintdef(c.oid) AS definition
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = $1 AND t.relname = $2
           AND c.contype = 'u'
         ORDER BY conname`,
      [schema, TABLE],
    );
    expect(result.rows).toEqual(
      expect.arrayContaining([
        {
          conname: 'uniq_discover_sections_type',
          definition: 'UNIQUE (type)',
        },
        expect.objectContaining({ definition: 'UNIQUE (seq)' }),
      ]),
    );
    const version = await pool.query<{ is_nullable: string }>(
      `SELECT is_nullable
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2 AND column_name = 'version'`,
      [schema, TABLE],
    );
    expect(version.rows[0]?.is_nullable).toBe('YES');
  });

  describe('missing-field and scope-widening', () => {
    const port = () => new PostgresDiscoverSectionAdapter(prisma, schema);
    const at = new Date('2026-11-01T01:02:03.004Z');

    beforeEach(async () => {
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    async function insertRow(
      overrides: Record<string, string> = {},
    ): Promise<void> {
      const values: Record<string, string> = {
        id: `'${newId()}'`,
        type: `'hero_banner'`,
        title: `'hero_banner'`,
        sort_order: '1',
        is_active: 'true',
        items: `'[]'::json`,
        created_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
        updated_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
        ...overrides,
      };
      const names = Object.keys(values);
      await pool.query(
        `INSERT INTO "${schema}".${TABLE} (${names.join(', ')})
           VALUES (${names.map((name) => values[name]).join(', ')})`,
      );
    }

    it.each([
      'id',
      'type',
      'title',
      'sort_order',
      'is_active',
      'items',
      'created_at',
      'updated_at',
    ])(
      'refuses a row that lacks %s, and the type stays unread',
      async (column) => {
        const values: Record<string, string> = {
          id: `'${newId()}'`,
          type: `'hero_banner'`,
          title: `'hero_banner'`,
          sort_order: '1',
          is_active: 'true',
          items: `'[]'::json`,
          created_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
          updated_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
        };
        const kept = Object.keys(values).filter((name) => name !== column);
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
        await expect(port().findByType('hero_banner')).resolves.toBeNull();
      },
    );

    it('stores a row with no version, and findByType reports version null', async () => {
      await insertRow();
      const found = await port().findByType('hero_banner');
      expect(found?.version).toBeNull();
      expect(found?.type).toBe('hero_banner');
    });

    it('findByType(hero_banner) returns that row, not the longer or other-case type stored first', async () => {
      await insertRow({
        id: `'id-prefix'`,
        type: `'hero_banner_extra'`,
        title: `'prefix'`,
        sort_order: '0',
      });
      await insertRow({
        id: `'id-case'`,
        type: `'Hero_Banner'`,
        title: `'case'`,
        sort_order: '2',
      });
      await insertRow({
        id: `'id-exact'`,
        type: `'hero_banner'`,
        title: `'exact'`,
        sort_order: '1',
      });
      const found = await port().findByType('hero_banner');
      expect(found).toEqual(
        expect.objectContaining({
          id: 'id-exact',
          type: 'hero_banner',
          title: 'exact',
        }),
      );
      await expect(port().findByType('Hero_Banner')).resolves.toEqual(
        expect.objectContaining({ id: 'id-case', title: 'case' }),
      );
      await expect(port().findByType('hero_banner_extra')).resolves.toEqual(
        expect.objectContaining({ id: 'id-prefix', title: 'prefix' }),
      );
      await expect(port().findByType('hero_ban')).resolves.toBeNull();
    });

    it('findByTypeAndItem requires the item id as well as the exact type', async () => {
      await insertRow({
        id: `'id-other'`,
        type: `'trending_offer'`,
        title: `'other'`,
        items: `'[{"_id":"shared-1","offer_id":"offer-trend","sort_order":0,"custom_title":"Trend"}]'::json`,
      });
      await insertRow({
        id: `'id-exact'`,
        type: `'hero_banner'`,
        title: `'exact'`,
        items: `'[{"_id":"shared-1","offer_id":"offer-hero","sort_order":0,"custom_title":"Hero"}]'::json`,
      });
      await expect(
        port().findByTypeAndItem('hero_banner', 'shared-1'),
      ).resolves.toEqual(
        expect.objectContaining({
          id: 'id-exact',
          items: [
            {
              offer_id: 'offer-hero',
              sort_order: 0,
              custom_title: 'Hero',
            },
          ],
        }),
      );
      await expect(
        port().findByTypeAndItem('hero_banner', 'missing'),
      ).resolves.toBeNull();
      await expect(
        port().findByTypeAndItem('trending_offer', 'shared-1'),
      ).resolves.toEqual(expect.objectContaining({ id: 'id-other' }));
    });

    it('a write on the exact type leaves the prefix and other-case decoys stored as they were', async () => {
      await insertRow({
        id: `'id-prefix'`,
        type: `'hero_banner_extra'`,
        title: `'prefix'`,
        items: `'[{"_id":"hero-1","offer_id":"offer-prefix","custom_title":"Prefix","sort_order":0}]'::json`,
        updated_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
      });
      await insertRow({
        id: `'id-case'`,
        type: `'Hero_Banner'`,
        title: `'case'`,
        items: `'[{"_id":"hero-1","offer_id":"offer-case","custom_title":"Case","sort_order":0}]'::json`,
        updated_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
      });
      await insertRow({
        id: `'id-exact'`,
        type: `'hero_banner'`,
        title: `'exact'`,
        items: `'[{"_id":"hero-1","offer_id":"offer-hero","custom_title":"Exact","sort_order":0},{"_id":"hero-2","offer_id":"offer-two","custom_title":"Two","sort_order":1}]'::json`,
        version: '3',
      });

      const updated = await port().updateItem('hero_banner', 'hero-1', {
        custom_title: 'Edited',
      });
      expect(updated?.items).toEqual([
        expect.objectContaining({
          _id: 'hero-1',
          custom_title: 'Edited',
          sort_order: 0,
        }),
        expect.objectContaining({ _id: 'hero-2', custom_title: 'Two' }),
      ]);

      const removed = await port().removeItem('hero_banner', 'hero-2');
      expect(removed?.items).toEqual([
        expect.objectContaining({ _id: 'hero-1', custom_title: 'Edited' }),
      ]);

      const added = await port().addItem('hero_banner', {
        offer_id: 'offer-3',
        custom_title: 'Three',
      });
      expect(added?.items).toEqual([
        expect.objectContaining({ _id: 'hero-1' }),
        expect.objectContaining({
          offer_id: 'offer-3',
          sort_order: 999,
          custom_title: 'Three',
        }),
      ]);
      expect(added?.__v).toBe(4);

      await expect(
        port().replaceItems('id-exact', 4, [
          {
            offer_id: 'offer-3',
            custom_title: 'Three',
            sort_order: 0,
          },
        ]),
      ).resolves.toBe('replaced');

      const stored = await pool.query<StoredRow>(
        `SELECT id, type, title, items, version, updated_at
           FROM "${schema}".${TABLE}
           ORDER BY seq`,
      );
      expect(stored.rows.map((row) => row.type)).toEqual([
        'hero_banner_extra',
        'Hero_Banner',
        'hero_banner',
      ]);
      expect(stored.rows[0]?.items).toEqual([
        {
          _id: 'hero-1',
          offer_id: 'offer-prefix',
          custom_title: 'Prefix',
          sort_order: 0,
        },
      ]);
      expect(stored.rows[0]?.updated_at).toEqual(at);
      expect(stored.rows[1]?.title).toBe('case');
      expect(stored.rows[1]?.items).toEqual([
        {
          _id: 'hero-1',
          offer_id: 'offer-case',
          custom_title: 'Case',
          sort_order: 0,
        },
      ]);
      expect(stored.rows[1]?.updated_at).toEqual(at);
      expect(stored.rows[2]?.version).toBe(5);
      expect(stored.rows[2]?.items).toEqual([
        {
          offer_id: 'offer-3',
          custom_title: 'Three',
          sort_order: 0,
        },
      ]);
    });

    it('replaceItems changes only the id it was given when another section was stored first', async () => {
      await insertRow({
        id: `'id-decoy'`,
        type: `'trending_offer'`,
        title: `'decoy'`,
        items: `'[{"offer_id":"offer-decoy","custom_title":"Decoy","sort_order":0}]'::json`,
        version: '1',
        updated_at: `'2026-11-01T01:02:03.004Z'::timestamptz`,
      });
      await insertRow({
        id: `'id-exact'`,
        type: `'hero_banner'`,
        title: `'exact'`,
        items: `'[{"offer_id":"offer-hero","custom_title":"Hero","sort_order":0}]'::json`,
        version: '2',
      });
      await expect(
        port().replaceItems('id-exact', 2, [
          { offer_id: 'offer-hero', custom_title: 'Moved', sort_order: 0 },
        ]),
      ).resolves.toBe('replaced');
      const stored = await pool.query<StoredRow>(
        `SELECT id, items, version, updated_at
           FROM "${schema}".${TABLE}
           ORDER BY seq`,
      );
      expect(stored.rows[0]).toEqual(
        expect.objectContaining({
          id: 'id-decoy',
          version: 1,
          updated_at: at,
          items: [
            {
              offer_id: 'offer-decoy',
              custom_title: 'Decoy',
              sort_order: 0,
            },
          ],
        }),
      );
      expect(stored.rows[1]?.id).toBe('id-exact');
      expect(stored.rows[1]?.version).toBe(3);
      expect(stored.rows[1]?.items).toEqual([
        { offer_id: 'offer-hero', custom_title: 'Moved', sort_order: 0 },
      ]);
    });

    it('a second add at an equal instant and at an earlier instant still appends', async () => {
      const equal = new Date('2026-06-01T00:00:00.000Z');
      const earlier = new Date('2026-05-01T00:00:00.000Z');
      jest.useFakeTimers({ now: equal, doNotFake: [...DO_NOT_FAKE] });
      try {
        const adapter = port();
        await adapter.addItem('hero_banner_extra', { offer_id: 'decoy' });
        const created = await adapter.addItem('hero_banner', {
          offer_id: 'a',
        });
        expect(created?.items.map((item) => item.offer_id)).toEqual(['a']);
        expect(created?.updatedAt).toEqual(equal);
        const idPrefix = Math.floor(equal.getTime() / 1000)
          .toString(16)
          .padStart(8, '0');
        expect(String(created?._id)).toMatch(
          new RegExp(`^${idPrefix}[0-9a-f]{16}$`),
        );

        jest.setSystemTime(equal);
        const sameInstant = await adapter.addItem('hero_banner', {
          offer_id: 'b',
        });
        expect(sameInstant?.items.map((item) => item.offer_id)).toEqual([
          'a',
          'b',
        ]);
        expect(sameInstant?.updatedAt).toEqual(equal);
        expect(sameInstant?.__v).toBe(2);

        jest.setSystemTime(earlier);
        const earlierWrite = await adapter.addItem('hero_banner', {
          offer_id: 'c',
        });
        expect(earlierWrite?.items.map((item) => item.offer_id)).toEqual([
          'a',
          'b',
          'c',
        ]);
        expect(earlierWrite?.updatedAt).toEqual(earlier);
        expect(earlierWrite?.createdAt).toEqual(equal);
        expect(earlierWrite?.__v).toBe(3);

        const stored = await pool.query<StoredRow>(
          `SELECT type, items, updated_at FROM "${schema}".${TABLE} ORDER BY seq`,
        );
        expect(stored.rows).toEqual([
          expect.objectContaining({
            type: 'hero_banner_extra',
            updated_at: equal,
            items: [{ offer_id: 'decoy', sort_order: 999, custom_title: '' }],
          }),
          expect.objectContaining({
            type: 'hero_banner',
            updated_at: earlier,
          }),
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('an item id matches the exact text, not a prefix, another case, or a missing _id', async () => {
      const bare = {
        offer_id: 'bare',
        custom_title: 'Bare',
        sort_order: 0,
      };
      const exact = {
        _id: 'hero-1',
        offer_id: 'exact',
        custom_title: 'Exact',
        sort_order: 1,
      };
      const otherCase = {
        _id: 'Hero-1',
        offer_id: 'case',
        custom_title: 'Case',
        sort_order: 2,
      };
      const longer = {
        _id: 'hero-10',
        offer_id: 'longer',
        custom_title: 'Longer',
        sort_order: 3,
      };
      await insertRow({
        id: `'id-decoy'`,
        type: `'trending_offer'`,
        title: `'decoy'`,
        items: `'${JSON.stringify([exact, otherCase, longer])}'::json`,
        version: '4',
      });
      await insertRow({
        id: `'id-gap'`,
        type: `'featured_merchant'`,
        title: `'gap'`,
        items: `'${JSON.stringify([bare, otherCase, longer])}'::json`,
        version: '1',
      });
      await insertRow({
        id: `'id-exact'`,
        type: `'hero_banner'`,
        title: `'exact'`,
        items: `'${JSON.stringify([bare, otherCase, exact, longer])}'::json`,
        version: '2',
      });

      await expect(
        port().findByTypeAndItem('featured_merchant', 'hero-1'),
      ).resolves.toBeNull();
      await expect(
        port().findByTypeAndItem('featured_merchant', 'undefined'),
      ).resolves.toBeNull();
      await expect(
        port().findByTypeAndItem('hero_banner', 'hero-1'),
      ).resolves.toEqual(expect.objectContaining({ id: 'id-exact' }));
      await expect(
        port().findByTypeAndItem('hero_banner', 'Hero-1'),
      ).resolves.toEqual(expect.objectContaining({ id: 'id-exact' }));
      await expect(
        port().findByTypeAndItem('hero_banner', 'hero-10'),
      ).resolves.toEqual(expect.objectContaining({ id: 'id-exact' }));

      const updated = await port().updateItem('hero_banner', 'hero-1', {
        custom_title: 'Edited',
      });
      expect(updated?.items).toEqual([
        bare,
        otherCase,
        { ...exact, custom_title: 'Edited' },
        longer,
      ]);
      await expect(
        port().updateItem('hero_banner', 'undefined', {
          custom_title: 'CHANGED',
        }),
      ).resolves.toBeNull();
      await expect(
        port().updateItem('hero_banner', '5', { custom_title: 'CHANGED' }),
      ).resolves.toBeNull();

      const removed = await port().removeItem('hero_banner', 'hero-1');
      expect(removed?.items).toEqual([bare, otherCase, longer]);
      const unknown = await port().removeItem('hero_banner', 'undefined');
      expect(unknown?.items).toEqual([bare, otherCase, longer]);
      expect(unknown?.updatedAt).not.toEqual(at);

      const stored = await pool.query<StoredRow>(
        `SELECT id, items, updated_at FROM "${schema}".${TABLE} ORDER BY seq`,
      );
      expect(stored.rows[0]).toEqual(
        expect.objectContaining({
          id: 'id-decoy',
          updated_at: at,
          items: [exact, otherCase, longer],
        }),
      );
      expect(stored.rows[1]?.items).toEqual([bare, otherCase, longer]);
      expect(stored.rows[1]?.updated_at).toEqual(at);
    });

    it('replaceItems, updateItem and removeItem win at an equal instant and at an earlier one', async () => {
      const equal = new Date('2026-06-01T00:00:00.000Z');
      const earlier = new Date(equal.getTime() - 60 * 60 * 1000);
      const seeded = new Date('2026-01-01T00:00:00.000Z');
      jest.useFakeTimers({ now: equal, doNotFake: [...DO_NOT_FAKE] });
      try {
        await insertRow({
          id: `'id-decoy'`,
          type: `'trending_offer'`,
          title: `'decoy'`,
          items: `'[{"_id":"hero-1","offer_id":"decoy","custom_title":"Decoy","sort_order":0}]'::json`,
          version: '1',
          updated_at: `'2026-01-01T00:00:00.000Z'::timestamptz`,
          created_at: `'2026-01-01T00:00:00.000Z'::timestamptz`,
        });
        await insertRow({
          id: `'id-exact'`,
          type: `'hero_banner'`,
          title: `'exact'`,
          items: `'[{"_id":"hero-1","offer_id":"offer-hero","custom_title":"Hero","sort_order":0}]'::json`,
          version: '1',
          updated_at: `'2026-01-01T00:00:00.000Z'::timestamptz`,
          created_at: `'2026-01-01T00:00:00.000Z'::timestamptz`,
        });
        const adapter = port();
        const equalEdit = await adapter.updateItem('hero_banner', 'hero-1', {
          custom_title: 'Edited equal',
        });
        expect(equalEdit?.updatedAt).toEqual(equal);
        const equalEditAgain = await adapter.updateItem(
          'hero_banner',
          'hero-1',
          { custom_title: 'Edited equal again' },
        );
        expect(equalEditAgain?.updatedAt).toEqual(equal);
        jest.setSystemTime(earlier);
        const earlierEdit = await adapter.updateItem('hero_banner', 'hero-1', {
          custom_title: 'Edited earlier',
        });
        expect(earlierEdit?.updatedAt).toEqual(earlier);
        expect(earlierEdit?.items).toEqual([
          expect.objectContaining({
            _id: 'hero-1',
            custom_title: 'Edited earlier',
          }),
        ]);

        jest.setSystemTime(equal);
        const equalRemove = await adapter.removeItem('hero_banner', 'missing');
        expect(equalRemove?.updatedAt).toEqual(equal);
        expect(equalRemove?.items).toHaveLength(1);
        jest.setSystemTime(earlier);
        const earlierRemove = await adapter.removeItem(
          'hero_banner',
          'missing-too',
        );
        expect(earlierRemove?.updatedAt).toEqual(earlier);
        expect(earlierRemove?.items).toHaveLength(1);

        jest.setSystemTime(equal);
        await expect(
          adapter.replaceItems('id-exact', 1, [
            {
              offer_id: 'offer-hero',
              custom_title: 'Equal',
              sort_order: 0,
            },
          ]),
        ).resolves.toBe('replaced');
        await expect(
          adapter.replaceItems('id-exact', 2, [
            {
              offer_id: 'offer-hero',
              custom_title: 'Equal again',
              sort_order: 0,
            },
          ]),
        ).resolves.toBe('replaced');
        jest.setSystemTime(earlier);
        await expect(
          adapter.replaceItems('id-exact', 3, [
            {
              offer_id: 'offer-hero',
              custom_title: 'Earlier',
              sort_order: 0,
            },
          ]),
        ).resolves.toBe('replaced');
        const replaced = await pool.query<StoredRow>(
          `SELECT items, updated_at, version FROM "${schema}".${TABLE} WHERE id = 'id-exact'`,
        );
        expect(replaced.rows[0]?.updated_at).toEqual(earlier);
        expect(replaced.rows[0]?.version).toBe(4);
        expect(replaced.rows[0]?.items).toEqual([
          { offer_id: 'offer-hero', custom_title: 'Earlier', sort_order: 0 },
        ]);

        const decoy = await pool.query<StoredRow>(
          `SELECT items, updated_at FROM "${schema}".${TABLE} WHERE id = 'id-decoy'`,
        );
        expect(decoy.rows[0]?.updated_at).toEqual(seeded);
        expect(decoy.rows[0]?.items).toEqual([
          {
            _id: 'hero-1',
            offer_id: 'decoy',
            custom_title: 'Decoy',
            sort_order: 0,
          },
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('updateItem and removeItem do not treat a number _id as its text', async () => {
      await insertRow({
        id: `'id-num'`,
        type: `'hero_banner'`,
        title: `'hero_banner'`,
        items: `'[{"_id":5,"offer_id":"n","custom_title":"N","sort_order":0},{"_id":"5","offer_id":"s","custom_title":"S","sort_order":1}]'::json`,
        version: '1',
      });
      const updated = await port().updateItem('hero_banner', '5', {
        custom_title: 'Edited',
      });
      expect(updated?.items).toEqual([
        { _id: 5, offer_id: 'n', custom_title: 'N', sort_order: 0 },
        { _id: '5', offer_id: 's', custom_title: 'Edited', sort_order: 1 },
      ]);
      const removed = await port().removeItem('hero_banner', '5');
      expect(removed?.items).toEqual([
        { _id: 5, offer_id: 'n', custom_title: 'N', sort_order: 0 },
      ]);
    });

    it('addItem appends when the stored items text ends in whitespace', async () => {
      await pool.query(
        `INSERT INTO "${schema}".${TABLE}
           (id, type, title, sort_order, is_active, items, version, created_at, updated_at)
         VALUES ('id-ws', 'hero_banner', 'hero_banner', 0, true, $1::json, 1, $2, $2)`,
        ['[{"offer_id":"a","sort_order":999,"custom_title":"A"}]\n', at],
      );
      const before = await pool.query<{ text: string }>(
        `SELECT items::text AS text FROM "${schema}".${TABLE} WHERE id = 'id-ws'`,
      );
      expect(before.rows[0]?.text.endsWith('\n')).toBe(true);
      const added = await port().addItem('hero_banner', {
        offer_id: 'b',
        custom_title: 'B',
      });
      expect(added?.items.map((item) => item.offer_id)).toEqual(['a', 'b']);
    });
  });

  describe('a failure after the first read still throws', () => {
    function stub(secondRejects: boolean) {
      const tx = {
        $queryRaw: jest.fn(),
        $executeRaw: jest.fn(),
      };
      if (secondRejects) {
        tx.$queryRaw
          .mockResolvedValueOnce([
            {
              id: 'section-1',
              type: 'hero_banner',
              title: 'hero_banner',
              sort_order: 1,
              is_active: true,
              items: [
                {
                  _id: 'hero-1',
                  offer_id: 'offer-hero-1',
                  custom_title: 'Hero',
                  sort_order: 0,
                },
              ],
              created_at: '2026-11-15T05:00:00.000Z',
              updated_at: '2026-11-15T05:00:00.000Z',
              version: 2,
            },
          ])
          .mockRejectedValueOnce(new Error('second query failed'));
      } else {
        tx.$queryRaw.mockRejectedValue(new Error('read failed'));
      }
      const prismaStub = {
        $queryRaw: tx.$queryRaw,
        $executeRaw: tx.$executeRaw,
        $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
      };
      return new PostgresDiscoverSectionAdapter(
        prismaStub as unknown as DiscoverSectionPrisma,
      );
    }

    it('findByType, listSections and findByTypeAndItem throw when the read fails', async () => {
      const port = stub(false);
      await expect(port.findByType('hero_banner')).rejects.toThrow(
        /read failed/,
      );
      await expect(port.listSections()).rejects.toThrow(/read failed/);
      await expect(
        port.findByTypeAndItem('hero_banner', 'hero-1'),
      ).rejects.toThrow(/read failed/);
    });

    it('updateItem throws when the write fails after the section was read', async () => {
      const port = stub(true);
      await expect(
        port.updateItem('hero_banner', 'hero-1', { sort_order: 4 }),
      ).rejects.toThrow(/second query failed/);
    });

    it('removeItem throws when the write fails after the section was read', async () => {
      const port = stub(true);
      await expect(port.removeItem('hero_banner', 'hero-1')).rejects.toThrow(
        /second query failed/,
      );
    });
  });
});
