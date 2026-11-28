import mongoose, { type Connection, type Model } from 'mongoose';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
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

import { MongoDiscoverSectionAdapter } from './discover-section.mongo.adapter';
import { PostgresDiscoverSectionAdapter } from './discover-section.postgres.adapter';
import type {
  DiscoverSectionItemRow,
  DiscoverSectionPort,
  StoredDiscoverSection,
  StoredDiscoverSectionRow,
} from './discover-section.port';
import {
  DiscoverSection,
  DiscoverSectionSchema,
  type DiscoverSectionDocument,
} from './schemas/discover-section.schema';

/**
 * #6417 Part 1a: `DiscoverSectionPort` answers the same on MongoDB and on
 * PostgreSQL.
 *
 * Each scenario writes, then asserts the stored count on BOTH stores before
 * it compares the rows. A pair of nulls cannot pass. Decoys are stored first
 * and asserted again after every write.
 *
 * Needs a real MongoDB (`QA_LOCAL_MONGO_URI`, a loopback URI: `npm run
 * test:mongo`) and a PostgreSQL (`POSTGRES_TEST_BIN`, or the server
 * `POSTGRES_TEST_URL` names). When either store is missing, the whole file
 * skips. The process zone is the command's `TZ`.
 */

interface KnownDifference {
  id: string;
  reason: string;
  /** Whether a request the service accepts can send this value. */
  serviceCanSend: string;
  decision: string;
}

const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  {
    id: 'section-id-type',
    reason:
      'MongoDB list and mutation rows carry `_id` as an ObjectId. PostgreSQL carries the same 24-hex text. `JSON.stringify` of either is that hex.',
    serviceCanSend:
      'The service returns the port row. It does not choose the id type.',
    decision:
      'None for the HTTP body, which stringifies both. Parity compares the other fields and only checks that each id is non-empty.',
  },
];

externalPostgresConfigured();

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

function skipReason(): string | null {
  if (!mongoUri) {
    return 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)';
  }
  const postgres = postgresTestSkipReason();
  return postgres === null ? null : `no PostgreSQL: ${postgres}`;
}

const reason = skipReason();
const describeBoth = reason === null ? describe : describe.skip;
if (reason !== null) {
  console.warn(`[discover-section parity spec] skipped: ${reason}`);
}

const TABLE = 'discover_sections';
const T0 = new Date('2026-11-15T05:00:00.000Z');
const T1 = new Date('2026-11-15T06:00:00.000Z');
const T_EARLIER = new Date('2026-11-15T04:00:00.000Z');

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

function plainRow(row: StoredDiscoverSectionRow) {
  const id = row._id;
  if (id === undefined || id === null || String(id).length === 0) {
    throw new Error('a stored section has no id');
  }
  return {
    type: row.type,
    title: row.title,
    sort_order: row.sort_order,
    is_active: row.is_active,
    items: row.items,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : null,
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
    version: typeof row.__v === 'number' ? row.__v : null,
  };
}

function plainMapped(row: StoredDiscoverSection | null) {
  if (row === null) return null;
  if (row.id.length === 0) throw new Error('a mapped section has no id');
  return {
    type: row.type,
    title: row.title,
    sort_order: row.sort_order,
    is_active: row.is_active,
    items: row.items,
    version: row.version,
  };
}

describeBoth(
  'DiscoverSectionPort parity: MongoDB and PostgreSQL (#6417)',
  () => {
    jest.setTimeout(120_000);
    const database = `parity_discover_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let sections: Model<DiscoverSectionDocument>;
    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let prisma: SpecPrismaClient;
    let mongoPort: DiscoverSectionPort;
    let postgresPort: DiscoverSectionPort;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(mongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      sections = connection.model(
        DiscoverSection.name,
        DiscoverSectionSchema,
      ) as never;
      await sections.createCollection();
      await sections.createIndexes();
      mongoPort = new MongoDiscoverSectionAdapter(sections);

      server = await startTestPostgres();
      schema = await server.createSchema('parity');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0010_discover_sections.sql', schema);
      postgresPort = new PostgresDiscoverSectionAdapter(prisma, schema);
      jest.useFakeTimers({ now: T0, doNotFake: [...DO_NOT_FAKE] });
    });

    afterAll(async () => {
      jest.useRealTimers();
      await prisma?.$disconnect().catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await server?.stop();
    });

    beforeEach(async () => {
      jest.setSystemTime(T0);
      await sections.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
    });

    async function counts(): Promise<{ mongo: number; postgres: number }> {
      const counted = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "${schema}".${TABLE}`,
      );
      return {
        mongo: await sections.countDocuments(),
        postgres: counted.rows[0].n,
      };
    }

    async function runBoth(
      count: number,
      run: (port: DiscoverSectionPort) => Promise<void>,
    ): Promise<void> {
      jest.setSystemTime(T0);
      await run(mongoPort);
      jest.setSystemTime(T0);
      await run(postgresPort);
      const stored = await counts();
      expect(stored.mongo).toBe(count);
      expect(stored.postgres).toBe(count);
    }

    async function lists() {
      return {
        mongo: (await mongoPort.listSections()).map(plainRow),
        postgres: (await postgresPort.listSections()).map(plainRow),
      };
    }

    it('an empty store has zero rows on both sides, and every read is null', async () => {
      await runBoth(0, async () => undefined);
      const { mongo, postgres } = await lists();
      expect(mongo).toEqual([]);
      expect(postgres).toEqual(mongo);
      expect(plainMapped(await mongoPort.findByType('hero_banner'))).toBeNull();
      expect(
        plainMapped(await postgresPort.findByType('hero_banner')),
      ).toBeNull();
    });

    it('addItem creates the defaults, appends in order, and leaves the decoy', async () => {
      await runBoth(2, async (port) => {
        await port.addItem('hero_banner_extra', {
          offer_id: 'decoy',
          custom_title: 'Decoy',
        });
        jest.setSystemTime(T1);
        await port.addItem('featured_merchant', { offer_id: 'offer-1' });
        await port.addItem('featured_merchant', {
          offer_id: 'offer-2',
          custom_title: 'Second',
        });
      });
      const { mongo, postgres } = await lists();
      const expected = [
        {
          type: 'hero_banner_extra',
          title: 'hero_banner_extra',
          sort_order: 0,
          is_active: true,
          items: [
            { offer_id: 'decoy', sort_order: 999, custom_title: 'Decoy' },
          ],
          createdAt: T0.toISOString(),
          updatedAt: T0.toISOString(),
          version: 1,
        },
        {
          type: 'featured_merchant',
          title: 'featured_merchant',
          sort_order: 0,
          is_active: true,
          items: [
            { offer_id: 'offer-1', sort_order: 999, custom_title: '' },
            { offer_id: 'offer-2', sort_order: 999, custom_title: 'Second' },
          ],
          createdAt: T1.toISOString(),
          updatedAt: T1.toISOString(),
          version: 2,
        },
      ];
      expect(mongo).toEqual(expected);
      expect(postgres).toEqual(mongo);
      expect(
        plainMapped(await postgresPort.findByType('Hero_Banner')),
      ).toBeNull();
      expect(
        plainMapped(await postgresPort.findByType('featured_merchant'))?.items,
      ).toEqual(expected[1].items);
    });

    it('a falsy custom_title is stored as an empty string on both', async () => {
      await runBoth(1, async (port) => {
        await port.addItem('hero_banner', {
          offer_id: '',
          custom_title: null as unknown as string,
        });
      });
      const { mongo, postgres } = await lists();
      expect(mongo[0]?.items).toEqual([
        { offer_id: '', sort_order: 999, custom_title: '' },
      ]);
      expect(postgres).toEqual(mongo);
    });

    it('an equal instant and an earlier instant both still append', async () => {
      await runBoth(2, async (port) => {
        await port.addItem('hero_banner_extra', { offer_id: 'decoy' });
        await port.addItem('hero_banner', { offer_id: 'a' });
        jest.setSystemTime(T0);
        await port.addItem('hero_banner', { offer_id: 'b' });
        jest.setSystemTime(T_EARLIER);
        await port.addItem('hero_banner', { offer_id: 'c' });
      });
      const { mongo, postgres } = await lists();
      expect(mongo.find((row) => row.type === 'hero_banner')).toEqual({
        type: 'hero_banner',
        title: 'hero_banner',
        sort_order: 0,
        is_active: true,
        items: [
          { offer_id: 'a', sort_order: 999, custom_title: '' },
          { offer_id: 'b', sort_order: 999, custom_title: '' },
          { offer_id: 'c', sort_order: 999, custom_title: '' },
        ],
        createdAt: T0.toISOString(),
        updatedAt: T_EARLIER.toISOString(),
        version: 3,
      });
      expect(postgres).toEqual(mongo);
      expect(
        mongo.find((row) => row.type === 'hero_banner_extra')?.updatedAt,
      ).toBe(T0.toISOString());
    });

    it('listSections orders by sort_order ascending, decoys included', async () => {
      const rows = [
        { type: 'hero_banner', sort_order: 2 },
        { type: 'trending_offer', sort_order: 0 },
        { type: 'featured_merchant', sort_order: 1 },
      ];
      await sections.collection.insertMany(
        rows.map((row) => ({
          ...row,
          title: row.type,
          is_active: true,
          items: [],
          createdAt: T0,
          updatedAt: T0,
          __v: 0,
        })),
      );
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".${TABLE}
           (id, type, title, sort_order, is_active, items, version, created_at, updated_at)
         VALUES ($1, $2, $2, $3, true, '[]'::json, 0, $4, $4)`,
          [`id-${row.type}`, row.type, row.sort_order, T0],
        );
      }
      const stored = await counts();
      expect(stored).toEqual({ mongo: 3, postgres: 3 });
      const { mongo, postgres } = await lists();
      expect(mongo.map((row) => [row.type, row.sort_order])).toEqual([
        ['trending_offer', 0],
        ['featured_merchant', 1],
        ['hero_banner', 2],
      ]);
      expect(postgres.map((row) => [row.type, row.sort_order])).toEqual(
        mongo.map((row) => [row.type, row.sort_order]),
      );
    });

    it('findByType and findByTypeAndItem keep the exact type and the exact item', async () => {
      await runBoth(3, async (port) => {
        await port.addItem('hero_banner_extra', { offer_id: 'prefix' });
        await port.addItem('Hero_Banner', { offer_id: 'case' });
        await port.addItem('hero_banner', { offer_id: 'exact' });
      });
      expect(plainMapped(await mongoPort.findByType('hero_banner'))).toEqual(
        plainMapped(await postgresPort.findByType('hero_banner')),
      );
      expect(
        plainMapped(await postgresPort.findByType('hero_banner'))?.type,
      ).toBe('hero_banner');
      expect(
        plainMapped(await postgresPort.findByType('Hero_Banner'))?.type,
      ).toBe('Hero_Banner');
      expect(
        plainMapped(await postgresPort.findByType('hero_banner_extra'))?.type,
      ).toBe('hero_banner_extra');
      expect(plainMapped(await postgresPort.findByType('hero_ban'))).toBeNull();
      expect(plainMapped(await mongoPort.findByType('hero_ban'))).toBeNull();
    });

    it('replaceItems keeps the compare-and-set and the decoy stored first', async () => {
      await runBoth(2, async (port) => {
        await port.addItem('trending_offer', { offer_id: 'decoy' });
        await port.addItem('hero_banner', {
          offer_id: 'offer-1',
          custom_title: 'One',
        });
        const current = await port.findByType('hero_banner');
        const next: DiscoverSectionItemRow[] = [
          { offer_id: 'offer-1', custom_title: 'One', sort_order: 1 },
        ];
        expect(
          await port.replaceItems(current!.id, current!.version, next),
        ).toBe('replaced');
        expect(await port.replaceItems(current!.id, current!.version, [])).toBe(
          'stale',
        );
      });
      const { mongo, postgres } = await lists();
      expect(mongo.find((row) => row.type === 'trending_offer')?.version).toBe(
        1,
      );
      expect(mongo.find((row) => row.type === 'hero_banner')).toEqual(
        expect.objectContaining({
          version: 2,
          items: [{ offer_id: 'offer-1', custom_title: 'One', sort_order: 1 }],
        }),
      );
      expect(postgres).toEqual(mongo);
    });

    it('a missing version is not version 0, and a null version repairs it', async () => {
      await sections.collection.insertMany([
        {
          type: 'trending_offer',
          title: 'decoy',
          sort_order: 0,
          is_active: true,
          items: [{ offer_id: 'decoy', custom_title: 'Decoy', sort_order: 0 }],
          createdAt: T0,
          updatedAt: T0,
          __v: 4,
        },
        {
          type: 'featured_category',
          title: 'featured_category',
          sort_order: 3,
          is_active: true,
          items: [{ offer_id: 'offer-1', custom_title: 'One', sort_order: 0 }],
          createdAt: T0,
          updatedAt: T0,
        },
      ]);
      await pool.query(
        `INSERT INTO "${schema}".${TABLE}
         (id, type, title, sort_order, is_active, items, version, created_at, updated_at)
       VALUES
         ('id-decoy', 'trending_offer', 'decoy', 0, true, $1::json, 4, $2, $2),
         ('id-null', 'featured_category', 'featured_category', 3, true, $3::json, NULL, $2, $2)`,
        [
          JSON.stringify([
            { offer_id: 'decoy', custom_title: 'Decoy', sort_order: 0 },
          ]),
          T0,
          JSON.stringify([
            { offer_id: 'offer-1', custom_title: 'One', sort_order: 0 },
          ]),
        ],
      );
      const stored = await counts();
      expect(stored).toEqual({ mongo: 2, postgres: 2 });
      const mongoCurrent = await mongoPort.findByType('featured_category');
      const postgresCurrent =
        await postgresPort.findByType('featured_category');
      expect(mongoCurrent?.version).toBeNull();
      expect(postgresCurrent?.version).toBeNull();
      const next: DiscoverSectionItemRow[] = [
        { offer_id: 'offer-1', custom_title: 'One', sort_order: 1 },
      ];
      expect(await mongoPort.replaceItems(mongoCurrent!.id, 0, next)).toBe(
        'stale',
      );
      expect(
        await postgresPort.replaceItems(postgresCurrent!.id, 0, next),
      ).toBe('stale');
      jest.setSystemTime(T1);
      expect(await mongoPort.replaceItems(mongoCurrent!.id, null, next)).toBe(
        'replaced',
      );
      expect(
        await postgresPort.replaceItems(postgresCurrent!.id, null, next),
      ).toBe('replaced');
      const { mongo, postgres } = await lists();
      expect(mongo.find((row) => row.type === 'trending_offer')).toEqual(
        expect.objectContaining({ version: 4, updatedAt: T0.toISOString() }),
      );
      expect(mongo.find((row) => row.type === 'featured_category')).toEqual(
        expect.objectContaining({
          version: 1,
          updatedAt: T1.toISOString(),
          items: next,
        }),
      );
      expect(postgres).toEqual(mongo);
    });

    it('an invalid replace throws on both and leaves every row', async () => {
      await runBoth(2, async (port) => {
        await port.addItem('trending_offer', { offer_id: 'decoy' });
        await port.addItem('hero_banner', {
          offer_id: 'offer-1',
          custom_title: 'One',
        });
        const current = await port.findByType('hero_banner');
        await expect(
          port.replaceItems(current!.id, current!.version, [
            { offer_id: '', custom_title: 'Invalid', sort_order: 0 },
          ]),
        ).rejects.toThrow();
      });
      const { mongo, postgres } = await lists();
      expect(mongo.find((row) => row.type === 'hero_banner')?.items).toEqual([
        { offer_id: 'offer-1', sort_order: 999, custom_title: 'One' },
      ]);
      expect(mongo.find((row) => row.type === 'trending_offer')?.version).toBe(
        1,
      );
      expect(postgres).toEqual(mongo);
    });

    it('updateItem and removeItem touch only the exact type', async () => {
      await runBoth(2, async (port) => {
        await port.addItem('trending_offer', { offer_id: 'decoy-seed' });
        await port.addItem('hero_banner', { offer_id: 'hero-seed' });
      });
      // The port's add does not store an item _id. Put the same id on both
      // stores, decoy first, then update and remove the exact type.
      await sections.deleteMany({});
      await pool.query(`TRUNCATE "${schema}".${TABLE}`);
      const item = (
        id: string,
        offer: string,
        title: string,
      ): Record<string, unknown> => ({
        _id: id,
        offer_id: offer,
        custom_title: title,
        sort_order: 0,
      });
      await sections.collection.insertMany([
        {
          type: 'trending_offer',
          title: 'trending_offer',
          sort_order: 0,
          is_active: true,
          items: [item('hero-1', 'offer-trend', 'Trend')],
          createdAt: T0,
          updatedAt: T0,
          __v: 4,
        },
        {
          type: 'hero_banner',
          title: 'hero_banner',
          sort_order: 1,
          is_active: true,
          items: [
            item('hero-1', 'offer-hero', 'Hero'),
            item('hero-2', 'offer-two', 'Two'),
          ],
          createdAt: T0,
          updatedAt: T0,
          __v: 2,
        },
      ]);
      const heroItems = JSON.stringify([
        item('hero-1', 'offer-hero', 'Hero'),
        item('hero-2', 'offer-two', 'Two'),
      ]);
      const trendItems = JSON.stringify([
        item('hero-1', 'offer-trend', 'Trend'),
      ]);
      await pool.query(
        `INSERT INTO "${schema}".${TABLE}
         (id, type, title, sort_order, is_active, items, version, created_at, updated_at)
       VALUES
         ('id-trend', 'trending_offer', 'trending_offer', 0, true, $1::json, 4, $3, $3),
         ('id-hero', 'hero_banner', 'hero_banner', 1, true, $2::json, 2, $3, $3)`,
        [trendItems, heroItems, T0],
      );
      expect(await counts()).toEqual({ mongo: 2, postgres: 2 });
      jest.setSystemTime(T1);
      for (const port of [mongoPort, postgresPort]) {
        const updated = await port.updateItem('hero_banner', 'hero-1', {
          custom_title: 'Edited',
        });
        expect(updated?.__v).toBe(2);
        expect(updated?.items[0]).toEqual(
          expect.objectContaining({ custom_title: 'Edited', sort_order: 0 }),
        );
        const removed = await port.removeItem('hero_banner', 'hero-2');
        expect(removed?.items).toHaveLength(1);
        expect(await port.removeItem('no-such-section', 'hero-1')).toBeNull();
      }
      const { mongo, postgres } = await lists();
      expect(mongo.find((row) => row.type === 'trending_offer')).toEqual(
        expect.objectContaining({
          version: 4,
          updatedAt: T0.toISOString(),
          items: [item('hero-1', 'offer-trend', 'Trend')],
        }),
      );
      expect(mongo.find((row) => row.type === 'hero_banner')?.items).toEqual([
        item('hero-1', 'offer-hero', 'Edited'),
      ]);
      expect(postgres).toEqual(mongo);
    });

    describe('KNOWN_DIFFERENCES, pinned as each store behaves', () => {
      it('lists each difference with whether the service can send it', () => {
        expect(KNOWN_DIFFERENCES.map((item) => item.id)).toEqual([
          'section-id-type',
        ]);
        for (const difference of KNOWN_DIFFERENCES) {
          expect(difference.reason).not.toBe('');
          expect(difference.serviceCanSend).not.toBe('');
          expect(difference.decision).not.toBe('');
        }
      });

      it('section-id-type: MongoDB _id is an ObjectId and PostgreSQL id is text', async () => {
        await runBoth(1, async (port) => {
          await port.addItem('hero_banner', { offer_id: 'offer-1' });
        });
        const mongo = (await mongoPort.listSections())[0];
        const postgres = (await postgresPort.listSections())[0];
        expect(mongo?._id).toBeInstanceOf(mongoose.Types.ObjectId);
        expect(typeof postgres?._id).toBe('string');
        expect(String(mongo?._id)).toMatch(/^[a-f0-9]{24}$/);
        expect(String(postgres?._id)).toMatch(/^[a-f0-9]{24}$/);
        expect(plainRow(postgres!)).toEqual(
          expect.objectContaining({
            type: 'hero_banner',
            version: 1,
            items: [{ offer_id: 'offer-1', sort_order: 999, custom_title: '' }],
          }),
        );
      });

      it('a NUL in offer_id is stored the same on both', async () => {
        await runBoth(1, async (port) => {
          await port.addItem('hero_banner', { offer_id: 'a\u0000b' });
        });
        const { mongo, postgres } = await lists();
        expect(mongo[0]?.items).toEqual([
          { offer_id: 'a\u0000b', sort_order: 999, custom_title: '' },
        ]);
        expect(postgres).toEqual(mongo);
      });
    });
  },
);
