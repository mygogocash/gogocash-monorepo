import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import type { EffectSource } from 'src/test-support/recorded-response';

import { MongoSavedItemsMemberDataAdapter } from './saved-items-member-data.mongo.adapter';
import { SavedItemsMemberDataService } from './saved-items-member-data.service';
import { MongoSavedItemsAdapter } from './saved-items.mongo.adapter';
import { SavedItemsService } from './saved-items.service';
import {
  SAVED_ITEM_COLLECTION,
  SavedItem,
  SavedItemSchema,
} from './schemas/saved-item.schema';

/**
 * #6397 Part 2. What the saved-item services return, throw and write today,
 * before those reads and writes move behind a port. ExploreService stays a
 * collaborator: the list joins through a stub, so its shop reads are not
 * part of this recording. 12:00 on 17 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-17T05:00:00.000Z');
const SAVED = SAVED_ITEM_COLLECTION;
const SHOPS = 'involve_shops';
const SAVED_DOWN = 'saved_items_down';
const SHOPS_DOWN = 'involve_shops_down';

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

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const oid = (hex: string) => new Types.ObjectId(hex);

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

function savedCommands(options: {
  connection: () => Connection;
  collections: readonly string[];
}): EffectSource {
  const names = new Set(options.collections);
  const seen: unknown[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  const client = () => options.connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        for (const row of summarizeMongoCommand(
          event.commandName,
          event.command,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection !== 'string' || !names.has(collection))
            continue;
          const find = row as {
            op?: string;
            filter?: unknown;
            limit?: unknown;
          };
          const filter = find.filter;
          const empty =
            filter != null &&
            typeof filter === 'object' &&
            !Array.isArray(filter) &&
            Object.keys(filter as object).length === 0;
          // changedRowsIn snapshots the whole collection. That find is not a
          // service call.
          if (find.op === 'find' && empty && find.limit == null) continue;
          seen.push(row);
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      const rows = seen.splice(0);
      rows.sort((left, right) => {
        const a = JSON.stringify(left);
        const b = JSON.stringify(right);
        return a < b ? -1 : a > b ? 1 : 0;
      });
      return rows;
    },
  };
}

describeLocalMongo('saved services, recorded calls (#6397 Part 2)', () => {
  jest.setTimeout(180_000);
  let connection: Connection;
  let databaseName = '';
  let saved: SavedItemsService;
  let savedDown: SavedItemsService;
  let shopDown: SavedItemsService;
  let member: SavedItemsMemberDataService;
  let memberDown: SavedItemsMemberDataService;

  const conn = () => connection;
  const mask = (text: string) => {
    const database = databaseName;
    return database ? text.split(database).join('db') : text;
  };
  const warnings = (): EffectSource => {
    let spy: jest.SpyInstance | undefined;
    return {
      begin() {
        spy?.mockRestore();
        spy = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
      },
      end() {
        const lines = (spy?.mock.calls ?? []).map((call) =>
          call.map((part) => mask(String(part))),
        );
        spy?.mockRestore();
        spy = undefined;
        return lines;
      },
    };
  };
  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/saved'),
    {
      effects: {
        warnings: warnings(),
        savedItems: changedRowsIn(conn, SAVED, { omitInsertedId: true }),
        commands: savedCommands({
          connection: conn,
          collections: [SAVED, SHOPS, SAVED_DOWN, SHOPS_DOWN],
        }),
      },
    },
  );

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

  function openSaved(
    savedModel: Model<SavedItem>,
    shopModel: Model<InvolveShop>,
  ) {
    return new SavedItemsService(
      new MongoSavedItemsAdapter(savedModel, shopModel),
      explore as never,
    );
  }

  function openMember(savedModel: Model<SavedItem>) {
    return new SavedItemsMemberDataService(
      new MongoSavedItemsMemberDataAdapter(savedModel),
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
        message: mask(message),
      };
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
    const database = `recorded_saved_6397_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    databaseName = connection.db!.databaseName;
    const savedModel = connection.model(SavedItem.name, SavedItemSchema);
    const shopModel = connection.model(InvolveShop.name, InvolveShopSchema);
    await savedModel.createCollection();
    await shopModel.createCollection();
    if (savedModel.collection.name !== SAVED) {
      throw new Error(`saved collection is ${savedModel.collection.name}`);
    }
    if (shopModel.collection.name !== SHOPS) {
      throw new Error(`shop collection is ${shopModel.collection.name}`);
    }
    await createFailingView(connection, SAVED, SAVED_DOWN);
    await createFailingView(connection, SHOPS, SHOPS_DOWN);
    const savedFailing = connection.model(
      'SavedItemDown',
      SavedItemSchema,
      SAVED_DOWN,
    );
    const shopFailing = connection.model(
      'InvolveShopDown',
      InvolveShopSchema,
      SHOPS_DOWN,
    );
    await connection.collection(SHOPS).insertMany(
      [
        [SHOP_ALPHA, 'Alpha'],
        [SHOP_BRAVO, 'Bravo'],
        [SHOP_UNSAVE, 'Unsave'],
        [SHOP_GONE, 'Gone'],
        [SHOP_CAP, 'Cap'],
      ].map(([shopId, shopName]) => ({
        source: INVOLVE_SHOP_SOURCE,
        shopId,
        marketplace: 'shopee',
        shopName,
        shopLink: `https://shopee.co.th/shop/${shopId}`,
      })),
    );
    const stamped = new Date('2026-11-01T00:00:00.000Z');
    const cap = (userId: string, kind: 'shop' | 'product', prefix: string) =>
      Array.from({ length: 500 }, (_, index) => ({
        user_id: oid(userId),
        kind,
        ref: `${prefix}${index}`,
        createdAt: stamped,
        updatedAt: stamped,
      }));
    await connection
      .collection(SAVED)
      .insertMany([
        ...cap(USER_CAP, 'shop', 'cap-'),
        ...cap(USER_PRODUCT_CAP, 'product', 'pcap-'),
      ]);
    saved = openSaved(savedModel, shopModel);
    savedDown = openSaved(savedFailing, shopModel);
    shopDown = openSaved(savedModel, shopFailing);
    member = openMember(savedModel);
    memberDown = openMember(savedFailing);
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    jest.useRealTimers();
    const orphans = replay.unreplayed();
    if (orphans.length > 0) {
      throw new Error(`No step replayed ${orphans.join(', ')}`);
    }
  });

  const call = (
    service: string,
    method: string,
    input: Record<string, unknown>,
  ) => ({ service, method, ...input });

  async function clearKey(userId: string, kind: string, ref: string) {
    await connection.collection(SAVED).deleteMany({
      user_id: oid(userId),
      kind,
      ref,
    });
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
        const at = new Date('2026-11-02T00:00:00.000Z');
        await connection.collection(SAVED).insertOne({
          _id: oid('639700000000000000000121'),
          user_id: oid(USER_SHOP),
          kind: 'shop',
          ref: String(SHOP_BRAVO),
          createdAt: at,
          updatedAt: at,
        });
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
    ));

  it('propagates a shop-catalogue store failure on save', () =>
    replay(
      'save-shop-shop-store-down',
      call('SavedItemsService', 'saveShop', {
        userId: USER_SHOP,
        shopId: SHOP_ALPHA,
      }),
      () => caught(() => shopDown.saveShop(USER_SHOP, SHOP_ALPHA)),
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
        const at = new Date('2026-11-03T00:00:00.000Z');
        await connection.collection(SAVED).insertOne({
          _id: oid('639700000000000000000122'),
          user_id: oid(USER_SHOP),
          kind: 'shop',
          ref: String(SHOP_UNSAVE),
          createdAt: at,
          updatedAt: at,
        });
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
        const at = new Date('2026-11-04T00:00:00.000Z');
        await connection.collection(SAVED).insertOne({
          _id: oid('639700000000000000000123'),
          user_id: oid(USER_PRODUCT),
          kind: 'product',
          ref: 'kettle',
          createdAt: at,
          updatedAt: at,
        });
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
        await connection.collection(SAVED).deleteMany({
          user_id: oid(USER_PRODUCT),
          kind: 'product',
          ref: { $in: ['earbuds', 'kettle'] },
        });
        await connection.collection(SAVED).insertMany([
          {
            _id: oid('639700000000000000000124'),
            user_id: oid(USER_PRODUCT),
            kind: 'product',
            ref: 'earbuds',
            createdAt: new Date('2026-11-06T00:00:00.000Z'),
            updatedAt: new Date('2026-11-06T00:00:00.000Z'),
          },
          {
            _id: oid('639700000000000000000125'),
            user_id: oid(USER_PRODUCT),
            kind: 'product',
            ref: 'kettle',
            createdAt: new Date('2026-11-05T00:00:00.000Z'),
            updatedAt: new Date('2026-11-05T00:00:00.000Z'),
          },
        ]);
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
        await connection.collection(SAVED).deleteMany({
          user_id: oid(USER_EMPTY),
        });
      },
    ));

  it('propagates a store failure on erasure', () =>
    replay(
      'purge-store-down',
      call('SavedItemsMemberDataService', 'purgeForUser', {
        userId: USER_PURGE,
      }),
      () => caught(() => memberDown.purgeForUser(oid(USER_PURGE))),
    ));

  async function seedList() {
    await connection.collection(SAVED).deleteMany({ user_id: oid(USER_LIST) });
    const row = (
      id: string,
      ref: string,
      at: string,
    ): Record<string, unknown> => ({
      _id: oid(id),
      user_id: oid(USER_LIST),
      kind: 'shop',
      ref,
      createdAt: new Date(at),
      updatedAt: new Date(at),
    });
    await connection
      .collection(SAVED)
      .insertMany([
        row(
          '639700000000000000000131',
          String(SHOP_BRAVO),
          '2026-11-10T04:00:00.000Z',
        ),
        row(
          '639700000000000000000132',
          'not-a-shop',
          '2026-11-10T03:00:00.000Z',
        ),
        row(
          '639700000000000000000133',
          String(SHOP_GONE),
          '2026-11-10T02:00:00.000Z',
        ),
        row(
          '639700000000000000000134',
          String(SHOP_ALPHA),
          '2026-11-10T01:00:00.000Z',
        ),
      ]);
  }

  async function seedExport() {
    await connection
      .collection(SAVED)
      .deleteMany({ user_id: oid(USER_EXPORT) });
    await connection.collection(SAVED).insertMany([
      {
        _id: oid('639700000000000000000141'),
        user_id: oid(USER_EXPORT),
        kind: 'product',
        ref: 'kettle',
        createdAt: new Date('2026-11-01T01:00:00.000Z'),
        updatedAt: new Date('2026-11-01T01:00:00.000Z'),
      },
      {
        _id: oid('639700000000000000000142'),
        user_id: oid(USER_EXPORT),
        kind: 'shop',
        ref: String(SHOP_ALPHA),
        createdAt: new Date('2026-11-02T01:00:00.000Z'),
        updatedAt: new Date('2026-11-02T01:00:00.000Z'),
      },
    ]);
  }

  async function seedPurge() {
    await connection.collection(SAVED).deleteMany({ user_id: oid(USER_PURGE) });
    await connection.collection(SAVED).insertMany([
      {
        _id: oid('639700000000000000000151'),
        user_id: oid(USER_PURGE),
        kind: 'shop',
        ref: String(SHOP_ALPHA),
        createdAt: new Date('2026-11-03T01:00:00.000Z'),
        updatedAt: new Date('2026-11-03T01:00:00.000Z'),
      },
      {
        _id: oid('639700000000000000000152'),
        user_id: oid(USER_PURGE),
        kind: 'product',
        ref: 'earbuds',
        createdAt: new Date('2026-11-03T02:00:00.000Z'),
        updatedAt: new Date('2026-11-03T02:00:00.000Z'),
      },
    ]);
  }
});
