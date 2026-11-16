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
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoCompareAdapter } from './compare.mongo.adapter';
import { CompareService } from './compare.service';

/**
 * #6397 Part 1. What CompareService.rank returns and reads today, before
 * the offer and fee reads move behind a port. The fee read has no filter
 * and no sort. A duplicate slot throws before any read.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const OFFER_SHOPEE = '639700000000000000000010';
const OFFER_SHOPEE_LONG = '639700000000000000000011';
const OFFER_MISSING = '6397000000000000000000ff';
const FEE = '639700000000000000000020';
const OFFERS = 'offers';
const OFFERS_DOWN = 'offers_down';
const FEES = 'feerates';
const FEES_DOWN = 'feerates_down';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const oid = (hex: string) => new Types.ObjectId(hex);

describeLocalMongo('compare rank, recorded calls (#6397 Part 1)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let databaseName = '';
  let compare: CompareService;
  let compareOfferDown: CompareService;
  let compareFeeDown: CompareService;

  const conn = () => connection;
  const effects = catalogueEffects({
    databaseName: () => databaseName,
    connection: conn,
    collections: [OFFERS, OFFERS_DOWN, FEES, FEES_DOWN],
  });
  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/compare'),
    {
      effects: {
        warnings: effects.warnings(),
        offers: changedRowsIn(conn, OFFERS),
        fees: changedRowsIn(conn, FEES),
        commands: effects.commands(),
      },
    },
  );

  function openCompare(offer: Model<Offer>, fee: Model<FeeRate>) {
    return new CompareService(new MongoCompareAdapter(offer, fee));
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

  async function withFee(present: boolean) {
    await connection.collection(FEES).deleteMany({});
    if (!present) return;
    await connection.collection(FEES).insertOne({
      _id: oid(FEE),
      system: 30,
      max_cap: 500,
    });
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
    const database = `recorded_compare_6397_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    databaseName = connection.db!.databaseName;
    const offers = connection.model(Offer.name, OfferSchema);
    const fees = connection.model(FeeRate.name, FeeRateSchema);
    await offers.createCollection();
    await fees.createCollection();
    if (offers.collection.name !== OFFERS) {
      throw new Error(`offer collection is ${offers.collection.name}`);
    }
    if (fees.collection.name !== FEES) {
      throw new Error(`fee collection is ${fees.collection.name}`);
    }
    await createFailingView(connection, OFFERS, OFFERS_DOWN);
    await createFailingView(connection, FEES, FEES_DOWN);
    await connection.collection(OFFERS).insertMany([
      {
        _id: oid(OFFER_SHOPEE),
        source: 'involve',
        offer_id: 5031,
        merchant_id: 103877,
        offer_name: 'Shopee',
        offer_name_display: 'Shopee',
        lookup_value: 'shopee',
        commission_store: '7%',
        product_type: [],
        max_cap: 100,
        countries_iso: ['TH'],
        is_global: false,
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
      },
      {
        _id: oid(OFFER_SHOPEE_LONG),
        source: 'involve',
        offer_id: 5032,
        merchant_id: 103878,
        offer_name: 'Shopee Thailand Campaign',
        offer_name_display: 'Shopee Thailand Campaign',
        lookup_value: 'shopee-thailand-campaign',
        commission_store: '4%',
        product_type: [],
        countries_iso: ['TH'],
        is_global: false,
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
      },
    ]);
    const offerDown = connection.model('OfferDown', OfferSchema, OFFERS_DOWN);
    const feeDown = connection.model('FeeRateDown', FeeRateSchema, FEES_DOWN);
    compare = openCompare(offers, fees);
    compareOfferDown = openCompare(offerDown, fees);
    compareFeeDown = openCompare(offers, feeDown);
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

  const item = (extra: Record<string, unknown>) => ({
    slot: 0,
    sticker_minor: 100_000,
    ...extra,
  });

  const run = (service: CompareService, items: Record<string, unknown>[]) =>
    service
      .rank({ items: items as never, authenticated: false, country: 'TH' })
      .catch((error: unknown) => thrown(error));

  it('duplicate slot throws before a read', async () => {
    await withFee(true);
    await replay(
      'duplicate-slot',
      { service: 'CompareService', method: 'rank', case: 'duplicate-slot' },
      () =>
        run(compare, [
          item({ url: 'https://shopee.co.th/' }),
          item({ url: 'https://www.lazada.co.th/', slot: 0 }),
        ]),
    );
  });

  it('brand match with no fee hides estimates', async () => {
    await withFee(false);
    await replay(
      'brand-match-no-fee',
      { service: 'CompareService', method: 'rank', case: 'no-fee' },
      () => run(compare, [item({ url: 'https://shopee.co.th/' })]),
    );
  });

  it('shortest name wins when the fee is present', async () => {
    await withFee(true);
    await replay(
      'brand-match-with-fee',
      { service: 'CompareService', method: 'rank', case: 'with-fee' },
      () => run(compare, [item({ url: 'https://shopee.co.th/' })]),
    );
  });

  it('shop id hits one offer and does not scan by name', async () => {
    await withFee(true);
    await replay(
      'shop-id-found',
      { service: 'CompareService', method: 'rank', case: 'shop-id' },
      () => run(compare, [item({ shop_id: OFFER_SHOPEE })]),
    );
  });

  it('a missing shop id falls through to the url', async () => {
    await withFee(true);
    await replay(
      'shop-id-missing-then-url',
      { service: 'CompareService', method: 'rank', case: 'shop-then-url' },
      () =>
        run(compare, [
          item({ shop_id: OFFER_MISSING, url: 'https://shopee.co.th/' }),
        ]),
    );
  });

  it('an invalid url still reads the fee', async () => {
    await withFee(true);
    await replay(
      'invalid-url',
      { service: 'CompareService', method: 'rank', case: 'invalid-url' },
      () => run(compare, [item({ url: 'not a url' })]),
    );
  });

  it('a fee outage throws', async () => {
    await withFee(true);
    await replay(
      'fee-store-down',
      { service: 'CompareService', method: 'rank', case: 'fee-down' },
      () => run(compareFeeDown, [item({ url: 'https://shopee.co.th/' })]),
    );
  });

  it('an offer outage throws after the fee read', async () => {
    await withFee(true);
    await replay(
      'offer-store-down',
      { service: 'CompareService', method: 'rank', case: 'offer-down' },
      () => run(compareOfferDown, [item({ url: 'https://shopee.co.th/' })]),
    );
  });
});
