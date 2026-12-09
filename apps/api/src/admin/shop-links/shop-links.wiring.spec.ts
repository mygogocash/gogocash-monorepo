import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { ShopLink } from './schemas/shop-link.schema';
import { ShopLinksXtraImportService } from './shop-links-xtra-import.service';
import {
  MongoShopLinksAdapter,
  SHOP_LINKS_PORT_PROVIDER,
} from './shop-links.mongo.adapter';
import { ShopLinksPort } from './shop-links.port';
import { ShopLinksService } from './shop-links.service';
import {
  FakeShopLinksSession,
  fakeShopLinksStores,
} from './testing/fake-shop-links-store';

/**
 * #6402 Part 30: the shop-links port and the transaction port are wired as
 * production wires them. `AdminModule` lists both providers beside the two
 * services; the services take the port (and the import the transaction
 * port), required, and inject no model and no connection; and the adapter
 * gets the model of each of its own tokens: each model token has its own
 * stand-in, so a crossed `@InjectModel` sends a call to the wrong stand-in and
 * fails here.
 */
const PROGRAMME = new Types.ObjectId('640230000000000000000bb1');
const SHOP = new Types.ObjectId('640230000000000000000aa1');
const ACTOR = { id: 'admin-wired', label: 'wired@example.invalid' };

/** The two services and both ports, wired over the fake stores. */
async function wired() {
  const stores = fakeShopLinksStores();
  const startSession = jest.fn(
    (stores.connection as { startSession: () => Promise<unknown> })
      .startSession,
  );
  const recordedSessions: unknown[] = [];
  const appendRequired = jest.fn(async (_entry: unknown, tx: unknown) => {
    if (tx && typeof tx === 'object' && 'kind' in tx) {
      recordedSessions.push(mongoSessionOf(tx as never));
    }
  });
  const moduleRef = await Test.createTestingModule({
    providers: [
      ShopLinksService,
      ShopLinksXtraImportService,
      SHOP_LINKS_PORT_PROVIDER,
      TRANSACTION_PORT_PROVIDER,
      { provide: getConnectionToken(), useValue: { startSession } },
      { provide: getModelToken(ShopLink.name), useValue: stores.shopLinkModel },
      { provide: getModelToken(Offer.name), useValue: stores.offerModel },
      {
        provide: getModelToken(Conversion.name),
        useValue: stores.conversionModel,
      },
      {
        provide: getModelToken(InvolveShop.name),
        useValue: stores.involveShopModel,
      },
      {
        provide: AdminActivityService,
        useValue: { appendRequiredInTx: appendRequired },
      },
    ],
  }).compile();
  stores.buildFence('link-key');
  stores.buildFence('feed-shop');
  stores.insert({
    offers: [
      {
        _id: PROGRAMME,
        offer_name: 'Shopee TH - CPS',
        source: 'involve',
        countries_iso: ['TH'],
        merchant_domains: ['shopee.co.th'],
      },
    ],
    shopLinks: [
      {
        _id: SHOP,
        shop_name: 'Wired shop',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/shop/1001',
        shop_key: 'shopee.co.th/shop/1001',
        offer_id: PROGRAMME,
        cashback_rate: 2,
        source: 'admin',
        enabled: true,
      },
    ],
    feed: [
      {
        _id: new Types.ObjectId('640230000000000000000dd1'),
        source: 'involve_shopeextra',
        marketplace: 'shopee',
        active: true,
        country: 'TH',
        shopId: 7001,
        shopName: 'Wired feed shop',
        shopLink: 'https://shopee.co.th/wired-feed',
        shopImage: 'https://cf.shopee.co.th/file/wired-feed',
        cashbackRate: 0.015,
        periodStart: new Date('2026-07-01T00:00:00Z'),
        periodEnd: new Date('2099-12-31T00:00:00Z'),
        offerId: PROGRAMME,
      },
    ],
  });
  stores.calls.splice(0, stores.calls.length);
  return {
    moduleRef,
    stores,
    startSession,
    appendRequired,
    recordedSessions,
    shopLinks: moduleRef.get(ShopLinksService),
    xtraImport: moduleRef.get(ShopLinksXtraImportService),
  };
}

const modelsOf = (stores: ReturnType<typeof fakeShopLinksStores>) =>
  stores.calls.map((call) => `${call.model}.${call.method}`);

describe('shop-links wiring (#6402 Part 30)', () => {
  it('lists both services, the shop-links port and the transaction port in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(ShopLinksService);
    expect(providers).toContain(ShopLinksXtraImportService);
    expect(providers).toContain(SHOP_LINKS_PORT_PROVIDER);
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
  });

  it('gives the services the port first, the import the transaction port last, and neither a model nor the connection', () => {
    expect(Reflect.getMetadata('design:paramtypes', ShopLinksService)).toEqual([
      ShopLinksPort,
      AdminActivityService,
    ]);
    expect(
      Reflect.getMetadata('design:paramtypes', ShopLinksXtraImportService),
    ).toEqual([ShopLinksPort, AdminActivityService, TransactionPort]);
    for (const service of [ShopLinksService, ShopLinksXtraImportService]) {
      expect(
        Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, service) ?? [],
      ).toEqual([]);
    }
  });

  it.each([
    [
      'the shop list without the shop-links port',
      ShopLinksService,
      ShopLinksPort,
    ],
    [
      'the import without the shop-links port',
      ShopLinksXtraImportService,
      ShopLinksPort,
    ],
    [
      'the import without the transaction port',
      ShopLinksXtraImportService,
      TransactionPort,
    ],
  ])('refuses to boot %s', async (_name, service, port) => {
    const boot = Test.createTestingModule({ providers: [service] })
      .useMocker((token) => (token === port ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(port.name);
  });

  it('injects each model of the adapter by its own token', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoShopLinksAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .map((entry) => [entry.index, entry.param])
      .sort(([a], [b]) => (a as number) - (b as number));
    expect(declared).toEqual([
      [0, getModelToken(ShopLink.name)],
      [1, getModelToken(Offer.name)],
      [2, getModelToken(Conversion.name)],
      [3, getModelToken(InvolveShop.name)],
    ]);
  });

  it('provides the shop-links port by its MongoDB adapter, and the transaction port by its own', async () => {
    const { moduleRef } = await wired();
    expect(moduleRef.get(ShopLinksPort)).toBeInstanceOf(MongoShopLinksAdapter);
    expect(moduleRef.get(TransactionPort)).toBeInstanceOf(
      MongoTransactionAdapter,
    );
  });

  it('reads the shops, their programmes and their order counts from the models of their own tokens', async () => {
    const { shopLinks, stores } = await wired();
    const page = await shopLinks.list({}, HQ_ACCESS);
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({
      shop_name: 'Wired shop',
      programme: { name: 'Shopee TH - CPS' },
      orders_30d: 0,
    });
    expect(modelsOf(stores)).toEqual([
      'ShopLink.find',
      'ShopLink.countDocuments',
      'ShopLink.countDocuments',
      'Offer.find',
      'Conversion.aggregate',
    ]);
  });

  it('reads the feed, the stored links and the programmes of a preview from the models of their own tokens', async () => {
    const { xtraImport, stores } = await wired();
    const preview = await xtraImport.preview({ country: 'TH' }, HQ_ACCESS);
    expect(preview.counts).toEqual({ create: 1, update: 0, skip: 0 });
    expect(modelsOf(stores)).toEqual([
      'InvolveShop.find',
      'ShopLink.find',
      'Offer.find',
    ]);
  });

  it("runs an apply in a transaction of the connection, its writes on the shop-link model and its activity event on the run's session", async () => {
    const {
      xtraImport,
      stores,
      startSession,
      appendRequired,
      recordedSessions,
    } = await wired();
    const { plan_hash } = await xtraImport.preview(
      { country: 'TH' },
      HQ_ACCESS,
    );
    stores.calls.splice(0, stores.calls.length);
    await expect(
      xtraImport.apply(
        { country: 'TH', plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      ),
    ).resolves.toMatchObject({ created: 1, updated: 0 });
    expect(startSession).toHaveBeenCalledTimes(1);
    const session = (await startSession.mock.results[0].value) as unknown;
    expect(session).toBeInstanceOf(FakeShopLinksSession);
    const writes = stores.calls.filter((call) => call.method === 'bulkWrite');
    expect(writes.map((call) => call.model)).toEqual(['ShopLink']);
    expect((writes[0].args[1] as { session?: unknown }).session).toBe(session);
    expect(appendRequired).toHaveBeenCalledTimes(1);
    expect(recordedSessions).toEqual([session]);
    expect(
      stores
        .storedShopLinks()
        .map((row) => row.shop_key)
        .sort(),
    ).toEqual(['shopee.co.th/shop/1001', 'shopee.co.th/wired-feed']);
  });
});
