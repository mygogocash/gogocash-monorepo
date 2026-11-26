import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  SHOP_LINK_REQUIRED_INDEXES,
  SHOP_LINK_INDEXES_NOT_READY,
} from './shop-link-index.migration';
import { MongoShopLinksAdapter } from './shop-links.mongo.adapter';
import { ShopLinksService } from './shop-links.service';

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const TH_ONLY = {
  scope: { kind: 'country' },
  countrySet: ['TH'],
} as unknown as AdminGeoAccess;

const SHOPEE_TH = new Types.ObjectId();
const SHOPEE_SG = new Types.ObjectId();
const NO_DOMAINS = new Types.ObjectId();
const LAZADA_TH = new Types.ObjectId();
const SHOPEE_TH_KOL = new Types.ObjectId();

const OFFERS: Record<string, Record<string, unknown>> = {
  [String(SHOPEE_TH)]: {
    _id: SHOPEE_TH,
    offer_name: 'Shopee TH - CPS',
    source: 'involve',
    countries_iso: ['TH'],
    merchant_domains: ['shopee.co.th'],
  },
  [String(SHOPEE_SG)]: {
    _id: SHOPEE_SG,
    offer_name: 'Shopee SG - CPS',
    source: 'involve',
    countries_iso: ['SG'],
    merchant_domains: ['shopee.sg'],
  },
  [String(NO_DOMAINS)]: {
    _id: NO_DOMAINS,
    offer_name: 'Shopee TH (KOL) - CPS',
    source: 'involve',
    countries_iso: ['TH'],
  },
  [String(LAZADA_TH)]: {
    _id: LAZADA_TH,
    offer_name: 'Lazada TH',
    source: 'accesstrade',
    countries_iso: ['TH'],
    merchant_domains: ['lazada.co.th'],
    disabled: true,
  },
  [String(SHOPEE_TH_KOL)]: {
    _id: SHOPEE_TH_KOL,
    offer_name: 'Shopee TH - KOL',
    source: 'involve',
    countries_iso: ['TH'],
    merchant_domains: ['shopee.co.th'],
    cashback_allowed: false,
  },
};

function chain<T>(value: T) {
  const q = {
    sort: jest.fn(() => q),
    skip: jest.fn(() => q),
    limit: jest.fn(() => q),
    select: jest.fn(() => q),
    lean: jest.fn().mockResolvedValue(value),
  };
  return q;
}

/** What `listIndexes` returns once `migrate:shop-link-indexes` has run. */
const READY_INDEXES = [
  { name: '_id_', key: { _id: 1 } },
  ...SHOP_LINK_REQUIRED_INDEXES.map((index) => ({
    name: index.name,
    key: { ...index.key },
    ...(index.unique ? { unique: true } : {}),
    ...(index.partialFilterExpression
      ? { partialFilterExpression: { ...index.partialFilterExpression } }
      : {}),
  })),
];

function makeService(
  stored: Record<string, unknown>[] = [],
  indexes: Record<string, unknown>[] = READY_INDEXES,
  orderCounts: Record<string, unknown>[] = [],
) {
  const rows = [...stored];
  const shopLinkModel = {
    collection: { indexes: jest.fn().mockResolvedValue(indexes) },
    find: jest.fn(() => chain(rows)),
    countDocuments: jest.fn().mockResolvedValue(rows.length),
    findById: jest.fn((id: unknown) =>
      chain(rows.find((r) => String(r._id) === String(id)) ?? null),
    ),
    create: jest.fn(async (doc: Record<string, unknown>) => {
      const saved = {
        _id: new Types.ObjectId(),
        createdAt: new Date('2026-09-28T00:00:00Z'),
        updatedAt: new Date('2026-09-28T00:00:00Z'),
        ...doc,
      };
      rows.push(saved);
      return { toObject: () => saved };
    }),
    findOneAndUpdate: jest.fn(
      (filter: { _id: unknown }, update: { $set: Record<string, unknown> }) => {
        const row = rows.find((r) => String(r._id) === String(filter._id));
        if (row) Object.assign(row, update.$set);
        return chain(row ?? null);
      },
    ),
  };
  const offerModel = {
    findById: jest.fn((id: unknown) => chain(OFFERS[String(id)] ?? null)),
    find: jest.fn((filter: { _id?: { $in: unknown[] } } = {}) => {
      const all = Object.values(OFFERS);
      const ids = filter._id?.$in?.map(String);
      return chain(ids ? all.filter((o) => ids.includes(String(o._id))) : all);
    }),
  };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const conversionModel = {
    aggregate: jest.fn().mockResolvedValue(orderCounts),
  };
  // #6402 Part 30: the service reads and writes through the port's MongoDB
  // adapter, over the same stand-ins (the feed model is the import's).
  const service = new ShopLinksService(
    new MongoShopLinksAdapter(
      shopLinkModel as never,
      offerModel as never,
      conversionModel as never,
      {} as never,
    ),
    activity as never,
  );
  return {
    service,
    shopLinkModel,
    offerModel,
    activity,
    conversionModel,
    rows,
  };
}

const VALID = {
  shop_name: 'Xiaomi Thailand',
  marketplace: 'shopee' as const,
  country: 'TH',
  shop_url: 'https://shopee.co.th/xiaomi.thailand?smtt=0.0.9',
  cashback_rate: 2.5,
  offer_id: String(SHOPEE_TH),
};

describe('ShopLinksService (#2835)', () => {
  describe('create', () => {
    it('given a valid Shopee TH shop > saves it off, as an admin shop, with the clean link', async () => {
      const { service, shopLinkModel, activity } = makeService();

      const view = await service.create(VALID, HQ_ACCESS, ACTOR);

      expect(shopLinkModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          shop_name: 'Xiaomi Thailand',
          marketplace: 'shopee',
          country: 'TH',
          shop_url: 'https://shopee.co.th/xiaomi.thailand',
          shop_key: 'shopee.co.th/xiaomi.thailand',
          cashback_rate: 2.5,
          source: 'admin',
          enabled: false,
          created_by: 'admin-1',
          updated_by: 'admin-1',
        }),
      );
      expect(view).toMatchObject({
        shop_name: 'Xiaomi Thailand',
        shop_url: 'https://shopee.co.th/xiaomi.thailand',
        enabled: false,
        source: 'admin',
        programme: {
          offer_id: String(SHOPEE_TH),
          name: 'Shopee TH - CPS',
          partner: 'Involve Asia',
        },
      });
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'shop_link.created',
          entity_type: 'shop_link',
          actor_id: 'admin-1',
        }),
      );
    });

    it('given a product page > refuses with the reason and saves nothing', async () => {
      const { service, shopLinkModel } = makeService();
      await expect(
        service.create(
          { ...VALID, shop_url: 'https://shopee.co.th/Phone-i.123.456' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(/product page/);
      expect(shopLinkModel.create).not.toHaveBeenCalled();
    });

    it('given a programme for another country > refuses', async () => {
      const { service, shopLinkModel } = makeService();
      await expect(
        service.create(
          { ...VALID, offer_id: String(SHOPEE_SG) },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow('Shopee SG - CPS does not cover TH');
      expect(shopLinkModel.create).not.toHaveBeenCalled();
    });

    it('given a programme without the shop site in its merchant domains > refuses', async () => {
      const { service } = makeService();
      await expect(
        service.create(
          { ...VALID, offer_id: String(NO_DOMAINS) },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(/Add shopee\.co\.th to the merchant domains/);
    });

    it('given a programme whose partner does not allow cashback > refuses and reads that flag (#2874)', async () => {
      const { service, shopLinkModel, offerModel } = makeService();

      await expect(
        service.create(
          { ...VALID, offer_id: String(SHOPEE_TH_KOL) },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(/does not allow cashback/);
      expect(shopLinkModel.create).not.toHaveBeenCalled();
      const select = offerModel.findById.mock.results[0].value.select;
      expect(String(select.mock.calls[0][0]).split(' ')).toContain(
        'cashback_allowed',
      );
    });

    it('given an unknown programme > 400', async () => {
      const { service } = makeService();
      await expect(
        service.create(
          { ...VALID, offer_id: String(new Types.ObjectId()) },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        new BadRequestException('The programme was not found.'),
      );
    });

    it('given an http logo > refuses', async () => {
      const { service } = makeService();
      await expect(
        service.create(
          { ...VALID, logo_url: 'http://cdn.example.com/x.png' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow('The logo must be an https image link.');
    });

    it('given an Xtra end before its start > refuses', async () => {
      const { service } = makeService();
      await expect(
        service.create(
          {
            ...VALID,
            xtra_valid_from: '2026-10-31',
            xtra_valid_until: '2026-10-01',
          },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        'The Xtra end date must be on or after the start date.',
      );
    });

    it('given the same shop twice > 409 with a clear message', async () => {
      const { service, shopLinkModel } = makeService();
      shopLinkModel.create.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );
      await expect(service.create(VALID, HQ_ACCESS, ACTOR)).rejects.toThrow(
        new ConflictException('This shop is already on the list.'),
      );
    });

    it('given a country outside the admin markets > 403', async () => {
      const { service } = makeService();
      await expect(
        service.create(
          {
            ...VALID,
            country: 'SG',
            shop_url: 'https://shopee.sg/xiaomi',
            offer_id: String(SHOPEE_SG),
          },
          TH_ONLY,
          ACTOR,
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('update', () => {
    function stored() {
      return {
        _id: new Types.ObjectId(),
        shop_name: 'Xiaomi Thailand',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/xiaomi.thailand',
        shop_key: 'shopee.co.th/xiaomi.thailand',
        offer_id: SHOPEE_TH,
        cashback_rate: 2.5,
        source: 'admin',
        enabled: false,
      };
    }

    it('given an admin edits an imported shop > marks it so the Xtra import leaves it alone', async () => {
      const row = {
        ...stored(),
        source: 'involve_xtra',
        involve_shop_id: 1001,
      };
      const { service, shopLinkModel } = makeService([row]);

      await service.update(
        String(row._id),
        { cashback_rate: 4 },
        HQ_ACCESS,
        ACTOR,
      );

      const [, update] = shopLinkModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set.admin_edited_at).toBeInstanceOf(Date);
    });

    it('given only the switch changes on an imported shop > does not mark it edited', async () => {
      const row = {
        ...stored(),
        source: 'involve_xtra',
        involve_shop_id: 1001,
      };
      const { service, shopLinkModel } = makeService([row]);

      await service.update(
        String(row._id),
        { enabled: true },
        HQ_ACCESS,
        ACTOR,
      );

      const [, update] = shopLinkModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).not.toHaveProperty('admin_edited_at');
    });

    it('given an edit to an admin-added shop > does not set the import marker', async () => {
      const row = stored();
      const { service, shopLinkModel } = makeService([row]);

      await service.update(
        String(row._id),
        { cashback_rate: 4 },
        HQ_ACCESS,
        ACTOR,
      );

      const [, update] = shopLinkModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).not.toHaveProperty('admin_edited_at');
    });

    it('given a new rate and the switch on > PATCHes only those fields and logs them', async () => {
      const row = stored();
      const { service, shopLinkModel, activity } = makeService([row]);

      const view = await service.update(
        String(row._id),
        { cashback_rate: 3, enabled: true },
        HQ_ACCESS,
        ACTOR,
      );

      const [, update] = shopLinkModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toMatchObject({
        cashback_rate: 3,
        enabled: true,
        updated_by: 'admin-1',
      });
      expect(update.$set).not.toHaveProperty('shop_name');
      expect(view).toMatchObject({ cashback_rate: 3, enabled: true });
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'shop_link.updated',
          metadata: expect.objectContaining({
            fields: ['cashback_rate', 'enabled'],
          }),
        }),
      );
    });

    it('given a country change without a new link > re-checks the stored link and refuses', async () => {
      const row = stored();
      const { service, shopLinkModel } = makeService([row]);
      await expect(
        service.update(
          String(row._id),
          { country: 'SG', offer_id: String(SHOPEE_SG) },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(/shopee\.sg/);
      expect(shopLinkModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a new link > stores the clean link and its key', async () => {
      const row = stored();
      const { service, shopLinkModel } = makeService([row]);
      await service.update(
        String(row._id),
        { shop_url: 'https://shopee.co.th/shop/998877/' },
        HQ_ACCESS,
        ACTOR,
      );
      const [, update] = shopLinkModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toMatchObject({
        shop_url: 'https://shopee.co.th/shop/998877',
        shop_key: 'shopee.co.th/shop/998877',
      });
    });

    it('given nothing to change > 400 instead of a silent save', async () => {
      const row = stored();
      const { service, shopLinkModel } = makeService([row]);
      await expect(
        service.update(String(row._id), {}, HQ_ACCESS, ACTOR),
      ).rejects.toThrow(new BadRequestException('Nothing to save.'));
      expect(shopLinkModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given an unknown id > 404', async () => {
      const { service } = makeService();
      await expect(
        service.update(
          String(new Types.ObjectId()),
          { enabled: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('given a malformed id > 400', async () => {
      const { service } = makeService();
      await expect(
        service.update('nope', { enabled: true }, HQ_ACCESS, ACTOR),
      ).rejects.toThrow(BadRequestException);
    });

    it('given a shop outside the admin markets > 403', async () => {
      const row = { ...stored(), country: 'SG' };
      const { service } = makeService([row]);
      await expect(
        service.update(String(row._id), { enabled: true }, TH_ONLY, ACTOR),
      ).rejects.toThrow(ForbiddenException);
    });

    it('given a duplicate link > 409', async () => {
      const row = stored();
      const { service, shopLinkModel } = makeService([row]);
      shopLinkModel.findOneAndUpdate.mockImplementationOnce(() => {
        const q = chain(null);
        q.lean.mockRejectedValue(
          Object.assign(new Error('E11000'), { code: 11000 }),
        );
        return q;
      });
      await expect(
        service.update(
          String(row._id),
          { shop_url: 'https://shopee.co.th/other' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('list', () => {
    it('filters by brand, country, switch and escaped name, and counts how many are on', async () => {
      const { service, shopLinkModel } = makeService([
        {
          _id: new Types.ObjectId(),
          shop_name: 'A',
          marketplace: 'shopee',
          country: 'TH',
          shop_url: 'https://shopee.co.th/a',
          offer_id: SHOPEE_TH,
          cashback_rate: 1,
          source: 'admin',
          enabled: true,
        },
      ]);
      shopLinkModel.countDocuments
        .mockResolvedValueOnce(12)
        .mockResolvedValueOnce(5);

      const res = await service.list(
        {
          marketplace: 'shopee',
          country: 'th',
          search: 'a.b',
          enabled: 'true',
          page: 2,
          limit: 10,
        },
        HQ_ACCESS,
      );

      const filter = (
        shopLinkModel.find.mock.calls as unknown as unknown[][]
      )[0][0];
      expect(filter).toEqual({
        marketplace: 'shopee',
        country: 'TH',
        enabled: true,
        shop_name: { $regex: 'a\\.b', $options: 'i' },
      });
      expect(shopLinkModel.countDocuments).toHaveBeenNthCalledWith(2, {
        marketplace: 'shopee',
        country: 'TH',
        enabled: true,
      });
      expect(res).toMatchObject({
        total: 12,
        on: 5,
        page: 2,
        limit: 10,
        totalPages: 2,
      });
      expect(res.data[0].programme?.name).toBe('Shopee TH - CPS');
    });

    it('limits a country admin to their own countries', async () => {
      const { service, shopLinkModel } = makeService();
      await service.list({}, TH_ONLY);
      expect(
        (shopLinkModel.find.mock.calls as unknown as unknown[][])[0][0],
      ).toEqual({
        country: { $in: ['TH'] },
      });
      await expect(service.list({ country: 'SG' }, TH_ONLY)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('list > 30-day orders per shop (#2835)', () => {
    const NOW = new Date('2026-10-29T00:00:00.000Z');

    function shop(over: Record<string, unknown>) {
      return {
        _id: new Types.ObjectId(),
        shop_name: 'Shop',
        marketplace: 'shopee',
        country: 'TH',
        offer_id: SHOPEE_TH,
        cashback_rate: 1,
        source: 'admin',
        enabled: true,
        ...over,
      };
    }

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('given numbered and username links > counts each numbered shop in one aggregate, 0 when it has no orders, and null for username links and Xtra imports', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(NOW.getTime());
      const { service, conversionModel } = makeService(
        [
          shop({
            shop_name: 'Numbered A',
            shop_url: 'https://shopee.co.th/shop/111',
            shop_key: 'shopee.co.th/shop/111',
          }),
          shop({
            shop_name: 'Numbered B',
            shop_url: 'https://shopee.co.th/shop/222',
            shop_key: 'shopee.co.th/shop/222',
          }),
          shop({
            shop_name: 'Username',
            shop_url: 'https://shopee.co.th/xiaomi.thailand',
            shop_key: 'shopee.co.th/xiaomi.thailand',
          }),
          shop({
            shop_name: 'Xtra import',
            source: 'involve_xtra',
            involve_shop_id: 111,
            shop_url: 'https://shopee.co.th/xtra.shop',
            shop_key: 'shopee.co.th/xtra.shop',
          }),
        ],
        READY_INDEXES,
        [{ _id: '111', orders: 12, same_shop_orders: 3 }],
      );

      const res = await service.list({}, HQ_ACCESS);

      expect(
        Object.fromEntries(
          res.data.map((row) => [
            row.shop_name,
            [row.orders_30d, row.same_shop_orders_30d],
          ]),
        ),
      ).toEqual({
        'Numbered A': [12, 3],
        'Numbered B': [0, 0],
        Username: [null, null],
        'Xtra import': [null, null],
      });
      expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
      const [pipeline] = conversionModel.aggregate.mock.calls[0] as unknown as [
        Record<string, unknown>[],
      ];
      expect(pipeline[0]).toEqual({
        $match: {
          provider_shop_id: { $in: ['111', '222'] },
          datetime_conversion: {
            $gte: new Date('2026-09-29T00:00:00.000Z'),
          },
        },
      });
    });

    it('given only username links on the page > reads no conversions and shows no counts', async () => {
      const { service, conversionModel } = makeService([
        shop({
          shop_name: 'Username',
          shop_url: 'https://shopee.co.th/xiaomi.thailand',
          shop_key: 'shopee.co.th/xiaomi.thailand',
        }),
      ]);

      const res = await service.list({}, HQ_ACCESS);

      expect(conversionModel.aggregate).not.toHaveBeenCalled();
      expect(res.data[0]).toMatchObject({
        orders_30d: null,
        same_shop_orders_30d: null,
      });
    });

    it('given the order count read fails > still lists every shop with no counts, and logs the error name and the server code, never the message', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const { service, conversionModel } = makeService([
        shop({
          shop_name: 'Numbered A',
          shop_url: 'https://shopee.co.th/shop/111',
          shop_key: 'shopee.co.th/shop/111',
        }),
        shop({
          shop_name: 'Username',
          shop_url: 'https://shopee.co.th/xiaomi.thailand',
          shop_key: 'shopee.co.th/xiaomi.thailand',
        }),
      ]);
      conversionModel.aggregate.mockRejectedValueOnce(
        Object.assign(new Error('operation exceeded time limit on host-a'), {
          name: 'MongoServerError',
          codeName: 'MaxTimeMSExpired',
        }),
      );

      const res = await service.list({}, HQ_ACCESS);

      expect(
        Object.fromEntries(
          res.data.map((row) => [
            row.shop_name,
            [row.orders_30d, row.same_shop_orders_30d],
          ]),
        ),
      ).toEqual({ 'Numbered A': [null, null], Username: [null, null] });
      // The whole call list: no second argument may carry the error message.
      expect(warn.mock.calls).toEqual([
        [
          'shop_link_order_counts_failed reason=MongoServerError code=MaxTimeMSExpired',
        ],
      ]);
    });

    it('given the order count read fails without a one-word code name > logs the error name alone', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const { service, conversionModel } = makeService([
        shop({
          shop_name: 'Numbered A',
          shop_url: 'https://shopee.co.th/shop/111',
          shop_key: 'shopee.co.th/shop/111',
        }),
      ]);
      conversionModel.aggregate
        .mockRejectedValueOnce(new Error('connection refused by host-b'))
        .mockRejectedValueOnce(
          Object.assign(new Error('boom'), {
            name: 'MongoServerError',
            codeName: 'not a code on host-c',
          }),
        );

      await service.list({}, HQ_ACCESS);
      await service.list({}, HQ_ACCESS);

      expect(warn.mock.calls).toEqual([
        ['shop_link_order_counts_failed reason=Error'],
        ['shop_link_order_counts_failed reason=MongoServerError'],
      ]);
    });

    it('given a numbered link > bounds the order count read at 3 seconds', async () => {
      const { service, conversionModel } = makeService([
        shop({
          shop_name: 'Numbered A',
          shop_url: 'https://shopee.co.th/shop/111',
          shop_key: 'shopee.co.th/shop/111',
        }),
      ]);

      await service.list({}, HQ_ACCESS);

      expect(conversionModel.aggregate.mock.calls[0]?.[1]).toEqual({
        maxTimeMS: 3_000,
      });
    });
  });

  describe('before migrate:shop-link-indexes has run', () => {
    const NOT_READY = [{ name: '_id_', key: { _id: 1 } }];

    it('given no unique shop-key index > refuses to add a shop and writes nothing', async () => {
      const { service, shopLinkModel, activity } = makeService([], NOT_READY);

      await expect(service.create(VALID, HQ_ACCESS, ACTOR)).rejects.toThrow(
        SHOP_LINK_INDEXES_NOT_READY,
      );
      expect(shopLinkModel.create).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given no unique shop-key index > refuses to save an edit and writes nothing', async () => {
      const id = new Types.ObjectId();
      const { service, shopLinkModel } = makeService(
        [
          {
            _id: id,
            ...VALID,
            shop_url: 'https://shopee.co.th/xiaomi.thailand',
            shop_key: 'shopee.co.th/xiaomi.thailand',
            offer_id: SHOPEE_TH,
            source: 'admin',
            enabled: false,
          },
        ],
        NOT_READY,
      );

      await expect(
        service.update(String(id), { enabled: true }, HQ_ACCESS, ACTOR),
      ).rejects.toThrow(SHOP_LINK_INDEXES_NOT_READY);
      expect(shopLinkModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('still lists shops, since reads need no unique index', async () => {
      const { service } = makeService([], NOT_READY);
      await expect(service.list({}, HQ_ACCESS)).resolves.toMatchObject({
        total: 0,
        on: 0,
      });
    });

    it('checks the indexes once per process after they are ready', async () => {
      const { service, shopLinkModel } = makeService();
      await service.create(VALID, HQ_ACCESS, ACTOR);
      await service.create(
        { ...VALID, shop_url: 'https://shopee.co.th/another.shop' },
        HQ_ACCESS,
        ACTOR,
      );
      expect(shopLinkModel.collection.indexes).toHaveBeenCalledTimes(1);
    });
  });

  describe('programmes', () => {
    it('lists only programmes that can carry a shop link for that brand and country', async () => {
      const { service } = makeService();
      const res = await service.programmes(
        { marketplace: 'shopee', country: 'TH' },
        HQ_ACCESS,
      );
      expect(res.data).toEqual([
        {
          offer_id: String(SHOPEE_TH),
          name: 'Shopee TH - CPS',
          partner: 'Involve Asia',
          state: 'live',
        },
      ]);
    });

    it('shows a switched-off programme with its state', async () => {
      const { service } = makeService();
      const res = await service.programmes(
        { marketplace: 'lazada', country: 'TH' },
        HQ_ACCESS,
      );
      expect(res.data).toEqual([
        expect.objectContaining({ name: 'Lazada TH', state: 'inactive' }),
      ]);
    });
  });
});
