import path from 'node:path';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  ShopLink,
  ShopLinkSchema,
} from 'src/admin/shop-links/schemas/shop-link.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { catalogueEffects } from 'src/test-support/recorded/catalogue-small-effects';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { MongoShopLinksMemberAdapter } from './shop-links-member.mongo.adapter';
import { ShopLinksMemberService } from './shop-links-member.service';

/**
 * #6397 Part 1. What ShopLinksMemberService.liveShopsFor returns and reads
 * today, before those reads move behind a port. The switch is the literal
 * `1`. A read never writes.
 */
const PROGRAMME = '639700000000000000000030';
const SHOP = '639700000000000000000031';
const SHOP_OTHER = '639700000000000000000032';
const SHOP_DISABLED = '639700000000000000000033';
const OFFERS = 'offers';
const OFFERS_DOWN = 'offers_down';
const SHOPS = 'shop_links';
const SHOPS_DOWN = 'shop_links_down';
const ENV = 'SHOP_LINKS_MEMBER_ENABLED';
const QUERY = { source: 'involve', offer_id: 5031, merchant_id: 103877 };

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const oid = (hex: string) => new Types.ObjectId(hex);

describeLocalMongo('shop links member, recorded calls (#6397 Part 1)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let databaseName = '';
  let shops: ShopLinksMemberService;
  let offerDown: ShopLinksMemberService;
  let shopDown: ShopLinksMemberService;
  let previousEnv: string | undefined;

  const conn = () => connection;
  const effects = catalogueEffects({
    databaseName: () => databaseName,
    connection: conn,
    collections: [OFFERS, OFFERS_DOWN, SHOPS, SHOPS_DOWN],
  });
  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/shop-links'),
    {
      effects: {
        warnings: effects.warnings(),
        offers: changedRowsIn(conn, OFFERS),
        shops: changedRowsIn(conn, SHOPS),
        commands: effects.commands(),
      },
    },
  );

  function openShops(shop: Model<ShopLink>, offer: Model<Offer>) {
    return new ShopLinksMemberService(
      new MongoShopLinksMemberAdapter(shop, offer),
    );
  }

  const mask = (text: string) =>
    databaseName ? text.split(databaseName).join('db') : text;

  function thrown(error: unknown) {
    if (error instanceof HttpException) {
      const response = error.getResponse();
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: typeof response === 'string' ? mask(response) : response,
      };
    }
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: mask(error instanceof Error ? error.message : String(error)),
    };
  }

  beforeAll(async () => {
    previousEnv = process.env[ENV];
    const database = `recorded_shop_links_6397_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    databaseName = connection.db!.databaseName;
    const offers = connection.model(Offer.name, OfferSchema);
    const links = connection.model(ShopLink.name, ShopLinkSchema);
    await offers.createCollection();
    await links.createCollection();
    if (offers.collection.name !== OFFERS) {
      throw new Error(`offer collection is ${offers.collection.name}`);
    }
    if (links.collection.name !== SHOPS) {
      throw new Error(`shop collection is ${links.collection.name}`);
    }
    await createFailingView(connection, OFFERS, OFFERS_DOWN);
    await createFailingView(connection, SHOPS, SHOPS_DOWN);
    await connection.collection(OFFERS).insertOne({
      _id: oid(PROGRAMME),
      source: 'involve',
      offer_id: 5031,
      merchant_id: 103877,
      offer_name: 'Shopee TH - CPS',
      offer_name_display: 'Shopee',
      countries_iso: ['TH'],
      is_global: false,
      merchant_domains: ['shopee.co.th'],
      disabled: false,
      status: 'approved',
      partner_availability: 'available',
      cashback_allowed: true,
    });
    await connection.collection(SHOPS).insertMany([
      {
        _id: oid(SHOP),
        offer_id: oid(PROGRAMME),
        enabled: true,
        shop_name: 'Xiaomi Thailand',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/xiaomi.thailand',
        logo_url: null,
      },
      {
        _id: oid(SHOP_OTHER),
        offer_id: oid(PROGRAMME),
        enabled: true,
        shop_name: 'SG only',
        marketplace: 'shopee',
        country: 'SG',
        shop_url: 'https://shopee.sg/sg-shop',
        logo_url: null,
      },
      {
        _id: oid(SHOP_DISABLED),
        offer_id: oid(PROGRAMME),
        enabled: false,
        shop_name: 'Disabled shop',
        marketplace: 'shopee',
        country: 'TH',
        shop_url: 'https://shopee.co.th/disabled',
        logo_url: null,
      },
    ]);
    const offersFailing = connection.model(
      'OfferDown',
      OfferSchema,
      OFFERS_DOWN,
    );
    const shopsFailing = connection.model(
      'ShopLinkDown',
      ShopLinkSchema,
      SHOPS_DOWN,
    );
    shops = openShops(links, offers);
    offerDown = openShops(links, offersFailing);
    shopDown = openShops(shopsFailing, offers);
  });

  afterAll(async () => {
    if (previousEnv === undefined) delete process.env[ENV];
    else process.env[ENV] = previousEnv;
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    const orphans = replay.unreplayed();
    if (orphans.length > 0) {
      throw new Error(`No step replayed ${orphans.join(', ')}`);
    }
  });

  const run = (
    service: ShopLinksMemberService,
    query: { source: string; offer_id: number; merchant_id: number },
  ) => service.liveShopsFor(query).catch((error: unknown) => thrown(error));

  it('switch off reads nothing', async () => {
    delete process.env[ENV];
    await replay(
      'switch-off',
      {
        service: 'ShopLinksMemberService',
        method: 'liveShopsFor',
        switch: 'off',
      },
      () => run(shops, QUERY),
    );
  });

  it('a non-literal switch reads nothing', async () => {
    process.env[ENV] = 'true';
    await replay(
      'switch-not-literal',
      {
        service: 'ShopLinksMemberService',
        method: 'liveShopsFor',
        switch: 'true',
      },
      () => run(shops, QUERY),
    );
  });

  it('a live programme returns the covered shop', async () => {
    process.env[ENV] = '1';
    await replay(
      'found',
      { service: 'ShopLinksMemberService', method: 'liveShopsFor', ...QUERY },
      () => run(shops, QUERY),
    );
  });

  it('no programme reads no shops', async () => {
    process.env[ENV] = '1';
    await replay(
      'no-programme',
      {
        service: 'ShopLinksMemberService',
        method: 'liveShopsFor',
        source: 'involve',
        offer_id: 999999,
        merchant_id: 103877,
      },
      () =>
        run(shops, {
          source: 'involve',
          offer_id: 999999,
          merchant_id: 103877,
        }),
    );
  });

  it('an unknown source throws before a read', async () => {
    process.env[ENV] = '1';
    await replay(
      'unknown-source',
      {
        service: 'ShopLinksMemberService',
        method: 'liveShopsFor',
        source: 'nope',
        offer_id: 5031,
        merchant_id: 103877,
      },
      () => run(shops, { source: 'nope', offer_id: 5031, merchant_id: 103877 }),
    );
  });

  it('a non-positive id throws before a read', async () => {
    process.env[ENV] = '1';
    await replay(
      'invalid-id',
      {
        service: 'ShopLinksMemberService',
        method: 'liveShopsFor',
        source: 'involve',
        offer_id: 0,
        merchant_id: 103877,
      },
      () => run(shops, { source: 'involve', offer_id: 0, merchant_id: 103877 }),
    );
  });

  it('an offer outage throws', async () => {
    process.env[ENV] = '1';
    await replay(
      'offer-store-down',
      {
        service: 'ShopLinksMemberService',
        method: 'liveShopsFor',
        case: 'offer-down',
        ...QUERY,
      },
      () => run(offerDown, QUERY),
    );
  });

  it('a shop outage throws after the programme read', async () => {
    process.env[ENV] = '1';
    await replay(
      'shop-store-down',
      {
        service: 'ShopLinksMemberService',
        method: 'liveShopsFor',
        case: 'shop-down',
        ...QUERY,
      },
      () => run(shopDown, QUERY),
    );
  });
});
