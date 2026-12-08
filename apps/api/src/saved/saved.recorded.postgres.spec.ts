import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { INVOLVE_SHOP_SOURCE } from 'src/involve-xtra/schemas/involve-shop.schema';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { PostgresSavedItemsMemberDataAdapter } from './saved-items-member-data.postgres.adapter';
import { SavedItemsMemberDataService } from './saved-items-member-data.service';
import { PostgresSavedItemsAdapter } from './saved-items.postgres.adapter';
import { SavedItemsService } from './saved-items.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[saved recorded postgres spec] skipped: ${skipReason}`);
}

const RECORDED_AT = new Date('2026-11-17T05:00:00.000Z');
const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/saved');

const USER_SHOP = '639700000000000000000011';
const USER_CAP = '639700000000000000000012';
const USER_LIST = '639700000000000000000013';
const USER_PRODUCT = '639700000000000000000014';
const USER_PRODUCT_CAP = '639700000000000000000015';
const USER_EXPORT = '639700000000000000000016';
const USER_PURGE = '639700000000000000000017';
const USER_EMPTY = '639700000000000000000018';

const SHOP_ALPHA = 2422275;
const SHOP_BRAVO = 202;
const SHOP_UNSAVE = 303;
const SHOP_GONE = 999;
const SHOP_MISSING = 77;
const SHOP_CAP = 900001;

const oid = (hex: string) => new Types.ObjectId(hex);

describePostgres('saved services on PostgreSQL 19 (#6424 parity)', () => {
  jest.setTimeout(180_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  let saved: SavedItemsService;
  let savedDown: SavedItemsService;
  let shopDown: SavedItemsService;
  let member: SavedItemsMemberDataService;
  let memberDown: SavedItemsMemberDataService;
  const replayed = new Set<string>();

  const explore = {
    listShopsByIds: async (ids: number[]) => {
      const names: Record<number, string> = {
        [SHOP_ALPHA]: 'Alpha',
        [SHOP_BRAVO]: 'Bravo',
      };
      return ids
        .filter((id) => names[id] != null)
        .map((id) => ({ shopId: id, shopName: names[id] }));
    },
  };

  function openSaved(savedSchema: string, shopsSchema: string) {
    return new SavedItemsService(
      new PostgresSavedItemsAdapter(pool, schema, {
        savedSchema,
        shopsSchema,
      }),
      explore as never,
    );
  }

  function openMember(targetSchema: string) {
    return new SavedItemsMemberDataService(
      new PostgresSavedItemsMemberDataAdapter(pool, targetSchema),
    );
  }

  async function caught(run: () => Promise<unknown>) {
    try {
      return { ok: true as const, value: await run() };
    } catch (error) {
      if (error instanceof HttpException) {
        return {
          ok: false as const,
          name: error.name,
          status: error.getStatus(),
          response: error.getResponse(),
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false as const,
        name: error instanceof Error ? error.name : 'unknown',
        code: (error as { code?: unknown } | null)?.code ?? null,
        message,
      };
    }
  }

  async function snapshotSavedItems(): Promise<
    Map<string, Record<string, unknown>>
  > {
    const res = await pool.query<{
      id: string;
      user_id: string;
      kind: string;
      ref: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, user_id, kind, ref, created_at, updated_at
       FROM "${schema}".saved_items
       ORDER BY id ASC`,
    );
    return new Map(
      res.rows.map((r) => [
        r.id,
        {
          ref: r.ref,
          kind: r.kind,
          user_id: { $oid: r.user_id },
          createdAt: { $date: new Date(r.created_at).toISOString() },
          updatedAt: { $date: new Date(r.updated_at).toISOString() },
        },
      ]),
    );
  }

  function diffRows(
    before: Map<string, Record<string, unknown>>,
    after: Map<string, Record<string, unknown>>,
  ): Array<{
    op: 'inserted' | 'updated' | 'deleted';
    row: Record<string, unknown>;
  }> {
    const out: Array<{
      op: 'inserted' | 'updated' | 'deleted';
      row: Record<string, unknown>;
    }> = [];
    for (const [id, row] of after) {
      const prev = before.get(id);
      if (prev === undefined) out.push({ op: 'inserted', row });
      else if (JSON.stringify(prev) !== JSON.stringify(row)) {
        out.push({ op: 'updated', row });
      }
    }
    for (const [id, row] of before) {
      if (!after.has(id)) {
        out.push({ op: 'deleted', row: { _id: { $oid: id }, ...row } });
      }
    }
    return out;
  }

  async function replay(
    name: string,
    callValue: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
    options: { storeDown?: boolean; sqlNowInsert?: boolean } = {},
  ): Promise<void> {
    replayed.add(`${name}.json`);
    if (prepare) await prepare();
    const warnSrc = loggerWarningLog();
    warnSrc.begin();
    const beforeRows = await snapshotSavedItems();

    const output = await run();

    const afterRows = await snapshotSavedItems();
    const liveWarnings = JSON.parse(JSON.stringify(await warnSrc.end()));
    const liveChanges = JSON.parse(
      JSON.stringify(diffRows(beforeRows, afterRows)),
    ) as Array<{ op: string; row: Record<string, unknown> }>;

    const recorded = JSON.parse(
      readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
    ) as {
      call: unknown;
      output: Record<string, unknown>;
      effects: {
        warnings: unknown[];
        savedItems: Array<{ op: string; row: Record<string, unknown> }>;
      };
    };

    expect(JSON.parse(JSON.stringify(callValue))).toStrictEqual(recorded.call);
    if (options.storeDown) {
      expect(output).toMatchObject({ ok: false, code: '22012' });
      expect(liveWarnings).toHaveLength(recorded.effects.warnings.length);
      expect(liveChanges).toStrictEqual(recorded.effects.savedItems);
      return;
    }

    const cleanOutput = JSON.parse(JSON.stringify(output));
    expect(cleanOutput).toStrictEqual(recorded.output);
    expect(liveWarnings).toStrictEqual(recorded.effects.warnings);
    if (options.sqlNowInsert) {
      expect(liveChanges).toHaveLength(recorded.effects.savedItems.length);
      for (let i = 0; i < liveChanges.length; i += 1) {
        const liveRow = liveChanges[i];
        const recRow = recorded.effects.savedItems[i];
        expect(liveRow.op).toBe(recRow.op);
        expect(
          Number.isNaN(
            Date.parse(
              String((liveRow.row.createdAt as { $date?: string })?.$date),
            ),
          ),
        ).toBe(false);
        expect(liveRow.row.updatedAt).toStrictEqual(liveRow.row.createdAt);
        expect({
          ...liveRow.row,
          createdAt: recRow.row.createdAt,
          updatedAt: recRow.row.updatedAt,
        }).toStrictEqual(recRow.row);
      }
    } else {
      expect(liveChanges).toStrictEqual(recorded.effects.savedItems);
    }
  }

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_AT,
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
    server = await startTestPostgres();
    schema = await server.createSchema('savedrec');
    brokenSchema = await server.createSchema('savedrecbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
    for (const table of ['saved_items', 'involve_shops']) {
      await pool.query(
        `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS
         SELECT * FROM "${schema}".${table} WHERE 1 / 0 = 0
         WITH LOCAL CHECK OPTION`,
      );
    }

    for (const [shopId, shopName] of [
      [SHOP_ALPHA, 'Alpha'],
      [SHOP_BRAVO, 'Bravo'],
      [SHOP_UNSAVE, 'Unsave'],
      [SHOP_GONE, 'Gone'],
      [SHOP_CAP, 'Cap'],
    ] as const) {
      await pool.query(
        `INSERT INTO "${schema}".involve_shops (
           id, source, shop_id, shop_id_kind, marketplace, shop_name, shop_link
         ) VALUES ($1, $2, $3, 'number', 'shopee', $4, $5)`,
        [
          new Types.ObjectId().toHexString(),
          INVOLVE_SHOP_SOURCE,
          String(shopId),
          shopName,
          `https://shopee.co.th/shop/${shopId}`,
        ],
      );
    }

    const stamped = '2026-11-01T00:00:00.000Z';
    const seedCap = async (
      userId: string,
      kind: 'shop' | 'product',
      prefix: string,
    ) => {
      for (let i = 0; i < 500; i += 1) {
        await pool.query(
          `INSERT INTO "${schema}".saved_items (id, user_id, kind, ref, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz)`,
          [
            new Types.ObjectId().toHexString(),
            userId,
            kind,
            `${prefix}${i}`,
            stamped,
          ],
        );
      }
    };
    await seedCap(USER_CAP, 'shop', 'cap-');
    await seedCap(USER_PRODUCT_CAP, 'product', 'pcap-');

    saved = openSaved(schema, schema);
    savedDown = openSaved(brokenSchema, schema);
    shopDown = openSaved(schema, brokenSchema);
    member = openMember(schema);
    memberDown = openMember(brokenSchema);
  });

  afterAll(async () => {
    jest.useRealTimers();
    try {
      const files = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR)
            .filter((file) => file.endsWith('.json'))
            .sort()
        : [];
      const orphans = files.filter((file) => !replayed.has(file));
      checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  const call = (
    svc: string,
    method: string,
    input: Record<string, unknown>,
  ) => ({ service: svc, method, ...input });

  async function clearKey(userId: string, kind: string, ref: string) {
    await pool.query(
      `DELETE FROM "${schema}".saved_items WHERE user_id = $1 AND kind = $2 AND ref = $3`,
      [userId, kind, ref],
    );
  }

  it('saves a known shop that is not saved yet', () =>
    replay(
      'save-shop-new',
      call('SavedItemsService', 'saveShop', {
        userId: USER_SHOP,
        shopId: SHOP_ALPHA,
      }),
      () => caught(() => saved.saveShop(USER_SHOP, SHOP_ALPHA)),
      () => clearKey(USER_SHOP, 'shop', String(SHOP_ALPHA)),
      { sqlNowInsert: true },
    ));

  it('refuses a shop that is not in the catalogue', () =>
    replay(
      'save-shop-missing',
      call('SavedItemsService', 'saveShop', {
        userId: USER_SHOP,
        shopId: SHOP_MISSING,
      }),
      () => caught(() => saved.saveShop(USER_SHOP, SHOP_MISSING)),
    ));

  it('answers saved again when the shop is already saved, and writes nothing', () =>
    replay(
      'save-shop-already',
      call('SavedItemsService', 'saveShop', {
        userId: USER_SHOP,
        shopId: SHOP_BRAVO,
      }),
      () => caught(() => saved.saveShop(USER_SHOP, SHOP_BRAVO)),
      async () => {
        await clearKey(USER_SHOP, 'shop', String(SHOP_BRAVO));
        await pool.query(
          `INSERT INTO "${schema}".saved_items (id, user_id, kind, ref, created_at, updated_at)
           VALUES ($1, $2, 'shop', $3, '2026-11-02T00:00:00.000Z'::timestamptz, '2026-11-02T00:00:00.000Z'::timestamptz)`,
          ['639700000000000000000121', USER_SHOP, String(SHOP_BRAVO)],
        );
      },
    ));

  it('refuses a new shop once the member holds 500 saved shops', () =>
    replay(
      'save-shop-at-cap',
      call('SavedItemsService', 'saveShop', {
        userId: USER_CAP,
        shopId: SHOP_CAP,
      }),
      () => caught(() => saved.saveShop(USER_CAP, SHOP_CAP)),
    ));

  it('propagates a saved-item store failure on save', () =>
    replay(
      'save-shop-saved-store-down',
      call('SavedItemsService', 'saveShop', {
        userId: USER_SHOP,
        shopId: SHOP_ALPHA,
      }),
      () => caught(() => savedDown.saveShop(USER_SHOP, SHOP_ALPHA)),
      undefined,
      { storeDown: true },
    ));

  it('propagates a shop-catalogue store failure on save', () =>
    replay(
      'save-shop-shop-store-down',
      call('SavedItemsService', 'saveShop', {
        userId: USER_SHOP,
        shopId: SHOP_ALPHA,
      }),
      () => caught(() => shopDown.saveShop(USER_SHOP, SHOP_ALPHA)),
      undefined,
      { storeDown: true },
    ));

  it('refuses a subject that is not an ObjectId before any read', () =>
    replay(
      'save-shop-invalid-user',
      call('SavedItemsService', 'saveShop', {
        userId: 'not-an-id',
        shopId: SHOP_ALPHA,
      }),
      () => caught(() => saved.saveShop('not-an-id', SHOP_ALPHA)),
    ));

  it('deletes one saved shop', () =>
    replay(
      'unsave-shop',
      call('SavedItemsService', 'unsaveShop', {
        userId: USER_SHOP,
        shopId: SHOP_UNSAVE,
      }),
      () => caught(() => saved.unsaveShop(USER_SHOP, SHOP_UNSAVE)),
      async () => {
        await clearKey(USER_SHOP, 'shop', String(SHOP_UNSAVE));
        await pool.query(
          `INSERT INTO "${schema}".saved_items (id, user_id, kind, ref, created_at, updated_at)
           VALUES ($1, $2, 'shop', $3, '2026-11-03T00:00:00.000Z'::timestamptz, '2026-11-03T00:00:00.000Z'::timestamptz)`,
          ['639700000000000000000122', USER_SHOP, String(SHOP_UNSAVE)],
        );
      },
    ));

  it('answers unsaved when the shop was not saved', () =>
    replay(
      'unsave-shop-absent',
      call('SavedItemsService', 'unsaveShop', {
        userId: USER_EMPTY,
        shopId: SHOP_UNSAVE,
      }),
      () => caught(() => saved.unsaveShop(USER_EMPTY, SHOP_UNSAVE)),
      () => clearKey(USER_EMPTY, 'shop', String(SHOP_UNSAVE)),
    ));

  it('propagates a store failure on unsave', () =>
    replay(
      'unsave-shop-store-down',
      call('SavedItemsService', 'unsaveShop', {
        userId: USER_SHOP,
        shopId: SHOP_UNSAVE,
      }),
      () => caught(() => savedDown.unsaveShop(USER_SHOP, SHOP_UNSAVE)),
      undefined,
      { storeDown: true },
    ));

  it('lists saved shops newest first and drops a non-live shop and a non-shop ref', () =>
    replay(
      'list-shops',
      call('SavedItemsService', 'listShops', {
        userId: USER_LIST,
        query: { country: 'TH' },
        now: RECORDED_AT.toISOString(),
      }),
      () =>
        caught(() =>
          saved.listShops(USER_LIST, { country: 'TH' }, RECORDED_AT),
        ),
      () => seedList(),
    ));

  it('lists the second page of saved shops', () =>
    replay(
      'list-shops-page',
      call('SavedItemsService', 'listShops', {
        userId: USER_LIST,
        query: { country: 'TH', page: 2, limit: 2 },
        now: RECORDED_AT.toISOString(),
      }),
      () =>
        caught(() =>
          saved.listShops(
            USER_LIST,
            { country: 'TH', page: 2, limit: 2 },
            RECORDED_AT,
          ),
        ),
      () => seedList(),
    ));

  it('propagates a store failure on the shop list', () =>
    replay(
      'list-shops-store-down',
      call('SavedItemsService', 'listShops', {
        userId: USER_LIST,
        query: {},
        now: RECORDED_AT.toISOString(),
      }),
      () => caught(() => savedDown.listShops(USER_LIST, {}, RECORDED_AT)),
      undefined,
      { storeDown: true },
    ));

  it('saves a product without a shop lookup', () =>
    replay(
      'save-product',
      call('SavedItemsService', 'saveProduct', {
        userId: USER_PRODUCT,
        ref: 'earbuds',
      }),
      () => caught(() => saved.saveProduct(USER_PRODUCT, 'earbuds')),
      () => clearKey(USER_PRODUCT, 'product', 'earbuds'),
      { sqlNowInsert: true },
    ));

  it('refuses a new product once the member holds 500 saved products', () =>
    replay(
      'save-product-at-cap',
      call('SavedItemsService', 'saveProduct', {
        userId: USER_PRODUCT_CAP,
        ref: 'pcap-new',
      }),
      () => caught(() => saved.saveProduct(USER_PRODUCT_CAP, 'pcap-new')),
    ));

  it('propagates a store failure on product save', () =>
    replay(
      'save-product-store-down',
      call('SavedItemsService', 'saveProduct', {
        userId: USER_PRODUCT,
        ref: 'earbuds',
      }),
      () => caught(() => savedDown.saveProduct(USER_PRODUCT, 'earbuds')),
      undefined,
      { storeDown: true },
    ));

  it('deletes one saved product', () =>
    replay(
      'unsave-product',
      call('SavedItemsService', 'unsaveProduct', {
        userId: USER_PRODUCT,
        ref: 'kettle',
      }),
      () => caught(() => saved.unsaveProduct(USER_PRODUCT, 'kettle')),
      async () => {
        await clearKey(USER_PRODUCT, 'product', 'kettle');
        await pool.query(
          `INSERT INTO "${schema}".saved_items (id, user_id, kind, ref, created_at, updated_at)
           VALUES ($1, $2, 'product', 'kettle', '2026-11-04T00:00:00.000Z'::timestamptz, '2026-11-04T00:00:00.000Z'::timestamptz)`,
          ['639700000000000000000123', USER_PRODUCT],
        );
      },
    ));

  it('lists one page of saved products', () =>
    replay(
      'list-products',
      call('SavedItemsService', 'listProducts', {
        userId: USER_PRODUCT,
        query: { page: 1, limit: 1 },
      }),
      () =>
        caught(() => saved.listProducts(USER_PRODUCT, { page: 1, limit: 1 })),
      async () => {
        await pool.query(
          `DELETE FROM "${schema}".saved_items WHERE user_id = $1 AND kind = 'product' AND ref = ANY($2::text[])`,
          [USER_PRODUCT, ['earbuds', 'kettle']],
        );
        await pool.query(
          `INSERT INTO "${schema}".saved_items (id, user_id, kind, ref, created_at, updated_at)
           VALUES
             ('639700000000000000000124', $1, 'product', 'earbuds', '2026-11-06T00:00:00.000Z'::timestamptz, '2026-11-06T00:00:00.000Z'::timestamptz),
             ('639700000000000000000125', $1, 'product', 'kettle', '2026-11-05T00:00:00.000Z'::timestamptz, '2026-11-05T00:00:00.000Z'::timestamptz)`,
          [USER_PRODUCT],
        );
      },
    ));

  it('exports saved rows oldest first, kind and ref and savedAt only', () =>
    replay(
      'gather-rows',
      call('SavedItemsMemberDataService', 'gatherForUser', {
        userId: USER_EXPORT,
      }),
      () => caught(() => member.gatherForUser(USER_EXPORT)),
      () => seedExport(),
    ));

  it('exports an empty section when the member has nothing saved', () =>
    replay(
      'gather-empty',
      call('SavedItemsMemberDataService', 'gatherForUser', {
        userId: USER_EMPTY,
      }),
      () => caught(() => member.gatherForUser(USER_EMPTY)),
    ));

  it('exports an empty section for an id that is not an ObjectId, and reads nothing', () =>
    replay(
      'gather-invalid',
      call('SavedItemsMemberDataService', 'gatherForUser', {
        userId: 'nope',
      }),
      () => caught(() => member.gatherForUser('nope')),
    ));

  it('propagates a store failure on export', () =>
    replay(
      'gather-store-down',
      call('SavedItemsMemberDataService', 'gatherForUser', {
        userId: USER_EXPORT,
      }),
      () => caught(() => memberDown.gatherForUser(USER_EXPORT)),
      undefined,
      { storeDown: true },
    ));

  it('deletes every saved row for the member and reports the count', () =>
    replay(
      'purge',
      call('SavedItemsMemberDataService', 'purgeForUser', {
        userId: USER_PURGE,
      }),
      () => caught(() => member.purgeForUser(oid(USER_PURGE))),
      () => seedPurge(),
    ));

  it('reports zero when the member has nothing saved', () =>
    replay(
      'purge-empty',
      call('SavedItemsMemberDataService', 'purgeForUser', {
        userId: USER_EMPTY,
      }),
      () => caught(() => member.purgeForUser(oid(USER_EMPTY))),
      async () => {
        await pool.query(
          `DELETE FROM "${schema}".saved_items WHERE user_id = $1`,
          [USER_EMPTY],
        );
      },
    ));

  it('propagates a store failure on erasure', () =>
    replay(
      'purge-store-down',
      call('SavedItemsMemberDataService', 'purgeForUser', {
        userId: USER_PURGE,
      }),
      () => caught(() => memberDown.purgeForUser(oid(USER_PURGE))),
      undefined,
      { storeDown: true },
    ));

  async function seedList() {
    await pool.query(`DELETE FROM "${schema}".saved_items WHERE user_id = $1`, [
      USER_LIST,
    ]);
    await pool.query(
      `INSERT INTO "${schema}".saved_items (id, user_id, kind, ref, created_at, updated_at)
       VALUES
         ('639700000000000000000131', $1, 'shop', $2, '2026-11-10T04:00:00.000Z'::timestamptz, '2026-11-10T04:00:00.000Z'::timestamptz),
         ('639700000000000000000132', $1, 'shop', 'not-a-shop', '2026-11-10T03:00:00.000Z'::timestamptz, '2026-11-10T03:00:00.000Z'::timestamptz),
         ('639700000000000000000133', $1, 'shop', $3, '2026-11-10T02:00:00.000Z'::timestamptz, '2026-11-10T02:00:00.000Z'::timestamptz),
         ('639700000000000000000134', $1, 'shop', $4, '2026-11-10T01:00:00.000Z'::timestamptz, '2026-11-10T01:00:00.000Z'::timestamptz)`,
      [USER_LIST, String(SHOP_BRAVO), String(SHOP_GONE), String(SHOP_ALPHA)],
    );
  }

  async function seedExport() {
    await pool.query(`DELETE FROM "${schema}".saved_items WHERE user_id = $1`, [
      USER_EXPORT,
    ]);
    await pool.query(
      `INSERT INTO "${schema}".saved_items (id, user_id, kind, ref, created_at, updated_at)
       VALUES
         ('639700000000000000000141', $1, 'product', 'kettle', '2026-11-01T01:00:00.000Z'::timestamptz, '2026-11-01T01:00:00.000Z'::timestamptz),
         ('639700000000000000000142', $1, 'shop', $2, '2026-11-02T01:00:00.000Z'::timestamptz, '2026-11-02T01:00:00.000Z'::timestamptz)`,
      [USER_EXPORT, String(SHOP_ALPHA)],
    );
  }

  async function seedPurge() {
    await pool.query(`DELETE FROM "${schema}".saved_items WHERE user_id = $1`, [
      USER_PURGE,
    ]);
    await pool.query(
      `INSERT INTO "${schema}".saved_items (id, user_id, kind, ref, created_at, updated_at)
       VALUES
         ('639700000000000000000151', $1, 'shop', $2, '2026-11-03T01:00:00.000Z'::timestamptz, '2026-11-03T01:00:00.000Z'::timestamptz),
         ('639700000000000000000152', $1, 'product', 'earbuds', '2026-11-03T02:00:00.000Z'::timestamptz, '2026-11-03T02:00:00.000Z'::timestamptz)`,
      [USER_PURGE, String(SHOP_ALPHA)],
    );
  }
});
