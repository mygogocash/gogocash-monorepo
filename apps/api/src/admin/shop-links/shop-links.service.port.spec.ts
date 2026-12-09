import {
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';

import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { SHOP_LINK_INDEXES_NOT_READY } from './shop-link-index.migration';
import { ShopLinksXtraImportService } from './shop-links-xtra-import.service';
import type { ShopLinksPort } from './shop-links.port';
import { ShopLinksService } from './shop-links.service';

/**
 * #6402 Part 30: what the two services do with each answer of
 * `ShopLinksPort`, on a stub port, in CI: the named results (`duplicate`,
 * `missing`) keep today's 409 and 404, a store failure stays a failure (no
 * HTTP answer of its own), a duplicate inside the import's run is its 409,
 * and each side of the import's count check refuses on its own. The criteria
 * the Shops list sends are pinned here too, for an admin of every scope.
 */
const ACTOR = { id: 'admin-1', label: 'ops@example.invalid' };
const THAI_TEAM = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
} as unknown as AdminGeoAccess;
const PROGRAMME = {
  _id: new Types.ObjectId('640230000000000000000bb1'),
  offer_name: 'Shopee TH - CPS',
  source: 'involve',
  countries_iso: ['TH'],
  merchant_domains: ['shopee.co.th'],
};
const STORED = {
  _id: new Types.ObjectId('640230000000000000000aa1'),
  shop_name: 'Stored shop',
  marketplace: 'shopee',
  country: 'TH',
  shop_url: 'https://shopee.co.th/stored',
  shop_key: 'shopee.co.th/stored',
  offer_id: PROGRAMME._id,
  cashback_rate: 2,
  logo_url: null,
  source: 'admin',
  enabled: true,
};
const STORE_DOWN = new Error('the store is down');
const CHANGED_DURING_IMPORT =
  'A shop changed while the import was running, so nothing was imported. Preview again.';

/** A port whose every method answers as the test sets it; reads answer nothing by default. */
function stubPort(
  overrides: Partial<Record<keyof ShopLinksPort, jest.Mock>> = {},
) {
  return {
    uniqueIndexesReady: jest.fn().mockResolvedValue(true),
    listShopLinks: jest.fn().mockResolvedValue([]),
    countShopLinks: jest.fn().mockResolvedValue(0),
    countEnabledShopLinks: jest.fn().mockResolvedValue(0),
    findShopLink: jest.fn().mockResolvedValue({ ...STORED }),
    createShopLink: jest
      .fn()
      .mockResolvedValue({ outcome: 'created', row: { ...STORED } }),
    updateShopLink: jest
      .fn()
      .mockResolvedValue({ outcome: 'updated', row: { ...STORED } }),
    listProgrammesWithMerchantDomains: jest.fn().mockResolvedValue([]),
    findProgramme: jest.fn().mockResolvedValue({ ...PROGRAMME }),
    findProgrammes: jest.fn().mockResolvedValue([{ ...PROGRAMME }]),
    countShopOrders: jest.fn().mockResolvedValue([]),
    listActiveXtraShops: jest.fn().mockResolvedValue([]),
    listShopeeShopLinks: jest.fn().mockResolvedValue([]),
    importXtraShops: jest.fn(),
    ...overrides,
  };
}

function shopsOn(port: ReturnType<typeof stubPort>) {
  const append = jest.fn().mockResolvedValue(undefined);
  const service = new ShopLinksService(
    port as unknown as ShopLinksPort,
    { append } as never,
  );
  return { service, append };
}

const newShop = {
  shop_name: 'Synthetic Shop',
  marketplace: 'shopee' as const,
  country: 'th',
  shop_url: 'https://shopee.co.th/synthetic',
  offer_id: String(PROGRAMME._id),
  cashback_rate: 2,
};

describe('ShopLinksService on ShopLinksPort (#6402 Part 30)', () => {
  describe('list', () => {
    it('asks for every shop and every switched-on shop for head office, with no criterion', async () => {
      const port = stubPort();
      await shopsOn(port).service.list({}, HQ_ACCESS);
      expect(port.listShopLinks).toHaveBeenCalledWith(
        {},
        { skip: 0, limit: 20 },
      );
      expect(port.countShopLinks).toHaveBeenCalledWith({});
      expect(port.countEnabledShopLinks).toHaveBeenCalledWith({});
    });

    it("keeps an admin outside head office to the admin's markets, in the page, its count and the switched-on count", async () => {
      const port = stubPort();
      await shopsOn(port).service.list({}, THAI_TEAM);
      expect(port.listShopLinks).toHaveBeenCalledWith(
        { countries: ['TH'] },
        { skip: 0, limit: 20 },
      );
      expect(port.countShopLinks).toHaveBeenCalledWith({ countries: ['TH'] });
      expect(port.countEnabledShopLinks).toHaveBeenCalledWith({
        countries: ['TH'],
      });
    });

    it('sends every filter to the page and its count, and only the market and marketplace to the switched-on count', async () => {
      const port = stubPort();
      await shopsOn(port).service.list(
        {
          marketplace: 'lazada',
          country: ' th ',
          enabled: 'false',
          search: '  Alpha ',
          page: 3,
          limit: 10,
        } as never,
        HQ_ACCESS,
      );
      const criteria = {
        marketplace: 'lazada',
        country: 'TH',
        enabled: false,
        nameContains: 'Alpha',
      };
      expect(port.listShopLinks).toHaveBeenCalledWith(criteria, {
        skip: 20,
        limit: 10,
      });
      expect(port.countShopLinks).toHaveBeenCalledWith(criteria);
      expect(port.countEnabledShopLinks).toHaveBeenCalledWith({
        marketplace: 'lazada',
        country: 'TH',
      });
    });

    it.each([
      ['MaxTimeMSExpired', ' code=MaxTimeMSExpired'],
      ['Max Time 1', ''],
    ])(
      'lists the shops with no counts when the count read fails, logging the code name %j only when it is one word',
      async (codeName, logged) => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        try {
          const port = stubPort({
            listShopLinks: jest
              .fn()
              .mockResolvedValue([
                { ...STORED, shop_key: 'shopee.co.th/shop/1001' },
              ]),
            countShopOrders: jest.fn().mockRejectedValue(
              Object.assign(new Error('the read failed'), {
                name: 'MongoServerError',
                codeName,
              }),
            ),
          });
          const page = await shopsOn(port).service.list({}, HQ_ACCESS);
          expect(port.countShopOrders).toHaveBeenCalledWith(
            ['1001'],
            expect.any(Date),
          );
          expect(page.data[0]).toMatchObject({
            orders_30d: null,
            same_shop_orders_30d: null,
          });
          expect(warn.mock.calls).toEqual([
            [`shop_link_order_counts_failed reason=MongoServerError${logged}`],
          ]);
        } finally {
          warn.mockRestore();
        }
      },
    );

    // Behind the DTO (`@IsInt`, `@Min(1)`, `@Max`), which answers 400 first
    // (recorded steps 09 and 10): the service's own reading of the page.
    it.each([
      [{ limit: 101 }, { skip: 0, limit: 100 }],
      [{ limit: 100 }, { skip: 0, limit: 100 }],
      [{ limit: 0 }, { skip: 0, limit: 20 }],
      [{ limit: 'Infinity' }, { skip: 0, limit: 20 }],
      [{ page: 0 }, { skip: 0, limit: 20 }],
      [
        { page: 2, limit: 7.9 },
        { skip: 7, limit: 7 },
      ],
    ])(
      'reads %j as the page %j: whole numbers from 1, at most 100 shops a page',
      async (query, page) => {
        const port = stubPort();
        await shopsOn(port).service.list(query as never, HQ_ACCESS);
        expect(port.listShopLinks).toHaveBeenCalledWith({}, page);
      },
    );

    it('answers the counts the port gives', async () => {
      const port = stubPort({
        listShopLinks: jest.fn().mockResolvedValue([{ ...STORED }]),
        countShopLinks: jest.fn().mockResolvedValue(41),
        countEnabledShopLinks: jest.fn().mockResolvedValue(7),
      });
      await expect(
        shopsOn(port).service.list({ limit: 20 } as never, HQ_ACCESS),
      ).resolves.toMatchObject({ total: 41, on: 7, totalPages: 3 });
    });
  });

  describe('create', () => {
    it('answers 409, and records nothing, when the port answers duplicate', async () => {
      const port = stubPort({
        createShopLink: jest.fn().mockResolvedValue({ outcome: 'duplicate' }),
      });
      const { service, append } = shopsOn(port);
      const attempt = service.create(newShop as never, HQ_ACCESS, ACTOR);
      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(
        'This shop is already on the list.',
      );
      expect(append).not.toHaveBeenCalled();
    });

    it('lets a store failure through as it is, with no HTTP answer of its own, and records nothing', async () => {
      const port = stubPort({
        createShopLink: jest.fn().mockRejectedValue(STORE_DOWN),
      });
      const { service, append } = shopsOn(port);
      const failure = await service
        .create(newShop as never, HQ_ACCESS, ACTOR)
        .then(
          () => 'created',
          (error: unknown) => error,
        );
      expect(failure).toBe(STORE_DOWN);
      expect(failure).not.toBeInstanceOf(HttpException);
      expect(append).not.toHaveBeenCalled();
    });

    // Behind the DTO (`@IsMongoId`), which answers 400 first (recorded step
    // 89): the service's own check, before any programme read.
    it('refuses a programme id that is not an id with 400, before reading any programme', async () => {
      const port = stubPort();
      const attempt = shopsOn(port).service.create(
        { ...newShop, offer_id: 'not-an-id' } as never,
        HQ_ACCESS,
        ACTOR,
      );
      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toThrow('The programme was not found.');
      expect(port.findProgramme).not.toHaveBeenCalled();
      expect(port.createShopLink).not.toHaveBeenCalled();
    });

    it('refuses with 503 until the fences exist, then asks no more once they do', async () => {
      const ready = jest
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValue(true);
      const port = stubPort({ uniqueIndexesReady: ready });
      const { service } = shopsOn(port);
      const refused = service.create(newShop as never, HQ_ACCESS, ACTOR);
      await expect(refused).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(refused).rejects.toThrow(SHOP_LINK_INDEXES_NOT_READY);
      expect(port.createShopLink).not.toHaveBeenCalled();
      await service.create(newShop as never, HQ_ACCESS, ACTOR);
      await service.create(newShop as never, HQ_ACCESS, ACTOR);
      expect(ready).toHaveBeenCalledTimes(2);
      expect(port.createShopLink).toHaveBeenCalledTimes(2);
    });
  });

  describe('update', () => {
    const shopId = String(STORED._id);

    it('answers 409, and records nothing, when the port answers duplicate', async () => {
      const port = stubPort({
        updateShopLink: jest.fn().mockResolvedValue({ outcome: 'duplicate' }),
      });
      const { service, append } = shopsOn(port);
      const attempt = service.update(
        shopId,
        { shop_name: 'Renamed' } as never,
        HQ_ACCESS,
        ACTOR,
      );
      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(
        'This shop is already on the list.',
      );
      expect(append).not.toHaveBeenCalled();
    });

    it('answers 404, and records nothing, when the port answers missing', async () => {
      const port = stubPort({
        updateShopLink: jest.fn().mockResolvedValue({ outcome: 'missing' }),
      });
      const { service, append } = shopsOn(port);
      const attempt = service.update(
        shopId,
        { shop_name: 'Renamed' } as never,
        HQ_ACCESS,
        ACTOR,
      );
      await expect(attempt).rejects.toBeInstanceOf(NotFoundException);
      await expect(attempt).rejects.toThrow('Shop not found.');
      expect(append).not.toHaveBeenCalled();
    });

    it('re-stores the link and its key when the stored key is out of date, though the link was not edited', async () => {
      const port = stubPort({
        findShopLink: jest.fn().mockResolvedValue({
          ...STORED,
          shop_key: 'shopee.co.th/an-old-key',
        }),
      });
      await shopsOn(port).service.update(
        shopId,
        { shop_name: 'Renamed' } as never,
        HQ_ACCESS,
        ACTOR,
      );
      expect(port.updateShopLink.mock.calls[0][1]).toMatchObject({
        shop_url: 'https://shopee.co.th/stored',
        shop_key: 'shopee.co.th/stored',
      });
    });

    it('stores a link given again in its clean form, though its key is the same', async () => {
      const port = stubPort();
      await shopsOn(port).service.update(
        shopId,
        { shop_url: 'https://shopee.co.th/stored/?utm=1' } as never,
        HQ_ACCESS,
        ACTOR,
      );
      expect(port.updateShopLink.mock.calls[0][1]).toMatchObject({
        shop_url: 'https://shopee.co.th/stored',
        shop_key: 'shopee.co.th/stored',
      });
    });

    it('leaves the link and its key alone when neither the key nor the link changes', async () => {
      const port = stubPort();
      await shopsOn(port).service.update(
        shopId,
        { shop_name: 'Renamed' } as never,
        HQ_ACCESS,
        ACTOR,
      );
      const changes = port.updateShopLink.mock.calls[0][1] as object;
      expect(changes).not.toHaveProperty('shop_url');
      expect(changes).not.toHaveProperty('shop_key');
    });

    it('edits the shop by its stored id', async () => {
      const port = stubPort();
      await shopsOn(port).service.update(
        shopId,
        { shop_name: 'Renamed' } as never,
        HQ_ACCESS,
        ACTOR,
      );
      expect(port.updateShopLink).toHaveBeenCalledWith(
        STORED._id,
        expect.objectContaining({ updated_by: ACTOR.id, shop_name: 'Renamed' }),
      );
    });

    it('lets a store failure through as it is, with no HTTP answer of its own', async () => {
      const port = stubPort({
        updateShopLink: jest.fn().mockRejectedValue(STORE_DOWN),
      });
      const failure = await shopsOn(port)
        .service.update(shopId, { shop_name: 'X' } as never, HQ_ACCESS, ACTOR)
        .then(
          () => 'updated',
          (error: unknown) => error,
        );
      expect(failure).toBe(STORE_DOWN);
    });
  });
});

describe('ShopLinksXtraImportService on ShopLinksPort (#6402 Part 30)', () => {
  const feedRow = (shopId: number, slug: string, cashbackRate: number) => ({
    _id: new Types.ObjectId(),
    shopId,
    shopName: `Shop ${slug}`,
    shopLink: `https://shopee.co.th/${slug}`,
    shopImage: `https://cf.shopee.co.th/file/${slug}`,
    cashbackRate,
    periodStart: new Date('2026-07-01T00:00:00Z'),
    periodEnd: new Date('2099-12-31T00:00:00Z'),
    offerId: PROGRAMME._id,
  });
  /** An imported link the plan changes (its rate). */
  const existingBeta = {
    _id: new Types.ObjectId('640230000000000000000aa2'),
    source: 'involve_xtra',
    involve_shop_id: 2,
    shop_key: 'shopee.co.th/beta',
    shop_name: 'Shop beta',
    shop_url: 'https://shopee.co.th/beta',
    offer_id: PROGRAMME._id,
    cashback_rate: 1,
    logo_url: 'https://cf.shopee.co.th/file/beta',
    xtra_valid_from: new Date('2026-07-01T00:00:00Z'),
    xtra_valid_until: new Date('2099-12-31T00:00:00Z'),
    admin_edited_at: null,
  };

  /** The import on a stub port that plans one new link and one change, in a run of a session stand-in. */
  function importOn(importXtraShops: jest.Mock) {
    const port = stubPort({
      listActiveXtraShops: jest
        .fn()
        .mockResolvedValue([
          feedRow(1, 'alpha', 0.015),
          feedRow(2, 'beta', 0.02),
        ]),
      listShopeeShopLinks: jest.fn().mockResolvedValue([{ ...existingBeta }]),
      importXtraShops,
    });
    const session = {
      withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const transactions = new MongoTransactionAdapter({
      startSession: async () => session,
    } as never);
    const run = jest.spyOn(transactions, 'run');
    const recordedSessions: unknown[] = [];
    const appendRequired = jest.fn(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    });
    const service = new ShopLinksXtraImportService(
      port as unknown as ShopLinksPort,
      { appendRequiredInTx: appendRequired } as never,
      transactions,
    );
    return { service, port, run, session, appendRequired, recordedSessions };
  }
  const applied = async (importXtraShops: jest.Mock) => {
    const on = importOn(importXtraShops);
    const preview = await on.service.preview({ country: 'TH' }, HQ_ACCESS);
    expect(preview.counts).toEqual({ create: 1, update: 1, skip: 0 });
    const outcome = await on.service
      .apply(
        { country: 'TH', plan_hash: preview.plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      )
      .then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
    return { ...on, outcome };
  };

  it("writes the plan in the run and records it with the run's session", async () => {
    const { outcome, port, run, session, appendRequired, recordedSessions } =
      await applied(jest.fn().mockResolvedValue({ inserted: 1, matched: 1 }));
    expect(outcome).toEqual({
      value: expect.objectContaining({ created: 1, updated: 1, skipped: 0 }),
    });
    expect(run).toHaveBeenCalledTimes(1);
    const [write] = port.importXtraShops.mock.calls[0] as [
      { create: unknown[]; update: unknown[]; country: string; by: string },
    ];
    expect(write).toMatchObject({ country: 'TH', by: ACTOR.id });
    expect(write.create).toHaveLength(1);
    expect(write.update).toHaveLength(1);
    expect(appendRequired).toHaveBeenCalledTimes(1);
    expect(recordedSessions).toEqual([session]);
  });

  it('answers 409, and records nothing, when one new link fewer was stored than planned', async () => {
    const { outcome, appendRequired } = await applied(
      jest.fn().mockResolvedValue({ inserted: 0, matched: 1 }),
    );
    expect((outcome as { error: unknown }).error).toBeInstanceOf(
      ConflictException,
    );
    expect((outcome as { error: Error }).error.message).toBe(
      CHANGED_DURING_IMPORT,
    );
    expect(appendRequired).not.toHaveBeenCalled();
  });

  it('answers 409, and records nothing, when one planned change found no link', async () => {
    const { outcome, appendRequired } = await applied(
      jest.fn().mockResolvedValue({ inserted: 1, matched: 0 }),
    );
    expect((outcome as { error: Error }).error.message).toBe(
      CHANGED_DURING_IMPORT,
    );
    expect(appendRequired).not.toHaveBeenCalled();
  });

  it('answers 409, and records nothing, when a unique key ends the run', async () => {
    const { outcome, appendRequired, run } = await applied(
      jest.fn().mockRejectedValue(new DuplicateKeyError()),
    );
    expect((outcome as { error: unknown }).error).toBeInstanceOf(
      ConflictException,
    );
    expect((outcome as { error: Error }).error.message).toBe(
      CHANGED_DURING_IMPORT,
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(appendRequired).not.toHaveBeenCalled();
  });

  it('lets a store failure in the run through as it is, with no HTTP answer of its own', async () => {
    const { outcome, appendRequired } = await applied(
      jest.fn().mockRejectedValue(STORE_DOWN),
    );
    expect((outcome as { error: unknown }).error).toBe(STORE_DOWN);
    expect((outcome as { error: unknown }).error).not.toBeInstanceOf(
      HttpException,
    );
    expect(appendRequired).not.toHaveBeenCalled();
  });

  /** `rows` feed rows (and their stored links) that all land in one bucket. */
  const bucketOf = (bucket: 'create' | 'update' | 'skip', rows: number) => {
    const ns = Array.from({ length: rows }, (_, n) => n);
    const slug = (n: number) => `bulk-${n}`;
    if (bucket === 'create') {
      return {
        feed: ns.map((n) => feedRow(10_000 + n, slug(n), 0.015)),
        stored: [],
      };
    }
    if (bucket === 'update') {
      return {
        feed: ns.map((n) => feedRow(10_000 + n, slug(n), 0.02)),
        // Imported earlier at another rate: each is a change.
        stored: ns.map((n) => ({
          ...existingBeta,
          _id: new Types.ObjectId(),
          involve_shop_id: 10_000 + n,
          shop_key: `shopee.co.th/${slug(n)}`,
          shop_name: `Shop ${slug(n)}`,
          shop_url: `https://shopee.co.th/${slug(n)}`,
          logo_url: `https://cf.shopee.co.th/file/${slug(n)}`,
        })),
      };
    }
    // A product link is not a shop link: each is skipped.
    return {
      feed: ns.map((n) => ({
        ...feedRow(10_000 + n, slug(n), 0.015),
        shopLink: `https://shopee.co.th/product/1/${10_000 + n}`,
      })),
      stored: [],
    };
  };

  it.each([
    ['create', 500, false],
    ['create', 501, true],
    ['update', 500, false],
    ['update', 501, true],
    ['skip', 500, false],
    ['skip', 501, true],
  ] as const)(
    'lists at most 500 rows of a bucket in a preview: %s with %i rows, cut %s',
    async (bucket, rows, truncated) => {
      const { feed, stored } = bucketOf(bucket, rows);
      const port = stubPort({
        listActiveXtraShops: jest.fn().mockResolvedValue(feed),
        listShopeeShopLinks: jest.fn().mockResolvedValue(stored),
      });
      const service = new ShopLinksXtraImportService(
        port as unknown as ShopLinksPort,
        { appendRequired: jest.fn() } as never,
        {} as never,
      );
      const preview = await service.preview({ country: 'TH' }, HQ_ACCESS);
      expect(preview.counts).toEqual({
        create: bucket === 'create' ? rows : 0,
        update: bucket === 'update' ? rows : 0,
        skip: bucket === 'skip' ? rows : 0,
      });
      expect(preview[bucket]).toHaveLength(500);
      expect(preview.truncated).toBe(truncated);
    },
  );

  it('opens no run for a stale preview, nor for an apply that is not confirmed', async () => {
    const on = importOn(jest.fn());
    await expect(
      on.service.apply(
        { country: 'TH', plan_hash: '0'.repeat(64), confirm: true },
        HQ_ACCESS,
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      on.service.apply(
        { country: 'TH', plan_hash: '0'.repeat(64), confirm: false } as never,
        HQ_ACCESS,
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(on.run).not.toHaveBeenCalled();
    expect(on.port.importXtraShops).not.toHaveBeenCalled();
  });
});
