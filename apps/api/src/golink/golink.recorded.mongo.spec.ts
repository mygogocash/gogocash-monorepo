import path from 'node:path';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { catalogueEffects } from 'src/test-support/recorded/catalogue-small-effects';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { GolinkResolveService } from './golink-resolve.service';
import { MongoGolinkAdapter } from './golink.mongo.adapter';
import type { GoLinkOpenGraphPreview } from './golink-preview.util';

/**
 * #6397 Part 1. What GolinkResolveService returns, warns and reads today,
 * before the catalog match moves behind a port. ExploreService stays a
 * stub: a product URL never falls back to the parent campaign.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const OFFER_SHOPEE = '639700000000000000000010';
const OFFER_SHOPEE_LONG = '639700000000000000000011';
const OFFER_OPPO = '639700000000000000000012';
const OFFER_OPPO_DOMAIN = '639700000000000000000013';
const OFFER_LAZADA = '639700000000000000000014';
const OFFER_LAZADA_LONG = '639700000000000000000015';
const OFFER_UNIQLO_VN = '639700000000000000000016';
const OFFERS = 'offers';
const OFFERS_DOWN = 'offers_down';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const oid = (hex: string) => new Types.ObjectId(hex);
const preview: Promise<GoLinkOpenGraphPreview> = Promise.resolve({
  title: null,
  imageUrl: null,
  description: null,
  price: null,
  resolvedUrl: null,
});

function liveOffer(
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: oid(id),
    source: 'involve',
    offer_id: 5031,
    merchant_id: 103877,
    offer_name: name,
    offer_name_display: name,
    lookup_value: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    commission_store: '7%',
    product_type: [],
    countries_iso: ['TH'],
    is_global: false,
    disabled: false,
    status: 'approved',
    partner_availability: 'available',
    cashback_allowed: true,
    ...extra,
  };
}

describeLocalMongo('golink resolve, recorded calls (#6397 Part 1)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let databaseName = '';
  let resolve: GolinkResolveService;
  let resolveDown: GolinkResolveService;

  const conn = () => connection;
  const effects = catalogueEffects({
    databaseName: () => databaseName,
    connection: conn,
    collections: [OFFERS, OFFERS_DOWN],
  });
  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/golink'),
    {
      effects: {
        warnings: effects.warnings(),
        offers: changedRowsIn(conn, OFFERS),
        commands: effects.commands(),
      },
    },
  );

  const explore = {
    findShopCoverage: async () => null,
    memberRateFeePercent: async () => 30,
  };

  function openGolink(offer: Model<Offer>) {
    return new GolinkResolveService(
      new MongoGolinkAdapter(offer),
      explore as never,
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
    const database = `recorded_golink_6397_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    databaseName = connection.db!.databaseName;
    const offers = connection.model(Offer.name, OfferSchema);
    await offers.createCollection();
    if (offers.collection.name !== OFFERS) {
      throw new Error(`offer collection is ${offers.collection.name}`);
    }
    await createFailingView(connection, OFFERS, OFFERS_DOWN);
    await connection.collection(OFFERS).insertMany([
      liveOffer(OFFER_SHOPEE, 'Shopee'),
      liveOffer(OFFER_SHOPEE_LONG, 'Shopee Thailand Campaign'),
      liveOffer(OFFER_OPPO, 'Oppo'),
      liveOffer(OFFER_OPPO_DOMAIN, 'Oppo Official Store', {
        merchant_domains: ['oppo.com'],
      }),
      liveOffer(OFFER_LAZADA, 'Lazada', { merchant_domains: ['lazada.co.th'] }),
      liveOffer(OFFER_LAZADA_LONG, 'Lazada Marketplace Extra', {
        merchant_domains: ['lazada.co.th'],
      }),
      liveOffer(OFFER_UNIQLO_VN, 'Uniqlo', { countries_iso: ['VN'] }),
    ]);
    const down = connection.model('OfferDown', OfferSchema, OFFERS_DOWN);
    resolve = openGolink(offers);
    resolveDown = openGolink(down);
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

  const call = (url: string, country: string | null = 'TH') => ({
    service: 'GolinkResolveService',
    method: 'resolve',
    url,
    country,
  });

  const run = (service: GolinkResolveService, url: string, country?: string) =>
    service
      .resolve(url, { country, preview })
      .catch((error: unknown) => thrown(error));

  it('shortest display name wins the brand token', () =>
    replay('catalog-match-shortest-name', call('https://shopee.co.th/'), () =>
      run(resolve, 'https://shopee.co.th/'),
    ));

  it('no catalog row', () =>
    replay('unmatched-host', call('https://notabrand.test/'), () =>
      run(resolve, 'https://notabrand.test/'),
    ));

  it('a reviewed merchant domain beats the shorter name', () =>
    replay('domain-preferred', call('https://www.oppo.com/th/'), () =>
      run(resolve, 'https://www.oppo.com/th/'),
    ));

  it('two domain rows leave the token match', () =>
    replay('domain-ambiguous', call('https://www.lazada.co.th/'), () =>
      run(resolve, 'https://www.lazada.co.th/'),
    ));

  it('a country miss reads and matches nothing', () =>
    replay('country-miss', call('https://www.uniqlo.com/', 'TH'), () =>
      run(resolve, 'https://www.uniqlo.com/', 'TH'),
    ));

  it('an invalid url reads nothing', () =>
    replay('invalid-url', call('not a url'), () => run(resolve, 'not a url')));

  it('ShopeeFood is refused before a catalog read', () =>
    replay('shopee-food', call('https://spf.shopee.co.th/order'), () =>
      run(resolve, 'https://spf.shopee.co.th/order'),
    ));

  it('a product url does not fall back to the parent', () =>
    replay(
      'product-not-covered',
      call('https://shopee.co.th/product/123/456'),
      () => run(resolve, 'https://shopee.co.th/product/123/456'),
    ));

  it('a catalog outage resolves to null', () =>
    replay('store-down', call('https://shopee.co.th/'), () =>
      run(resolveDown, 'https://shopee.co.th/'),
    ));
});
