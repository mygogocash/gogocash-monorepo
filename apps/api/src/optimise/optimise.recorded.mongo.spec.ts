import 'reflect-metadata';
import { createHash } from 'node:crypto';
import path from 'node:path';

import { HttpException, type INestApplication, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { resetSharedSecretWarningsForTests } from 'src/common/shared-secret-token';
import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import {
  callLog,
  recordedResponses,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { OptimisePostbackTokenGuard } from './optimise-postback-token.guard';
import { OptimiseController } from './optimise.controller';
import { MongoOptimiseAdapter } from './optimise.mongo.adapter';
import { OptimiseService } from './optimise.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';

/**
 * #6397 Part 3. What the two postback routes answer, and what OptimiseService
 * reads and writes, on the code before those store calls move behind a port.
 * The Optimise HTTP client stays in the service: catalogue and deeplink
 * minting are stubbed here so the recording is the store call, not the
 * partner. 12:00 on 17 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-17T05:00:00.000Z');
const POSTBACK_SECRET = 'recorded-optimise-postback';
const USER = '6397000000000000000000b1';
const OTHER = '6397000000000000000000b2';
const TARGET = 'https://shop.example/item';
const TARGET_HASH = createHash('sha256').update(TARGET, 'utf8').digest('hex');
const MINTED = 'https://clk.omgt1.com/?pid=1001';

const HIDDEN = '6397000000000000000000a1';
const DECOY = '6397000000000000000000a2';
const LIVE = '6397000000000000000000a3';
const DRAFT = '6397000000000000000000a4';
const OLD_HIDDEN = '6397000000000000000000a5';
const LINK = '6397000000000000000000c1';
const OTHER_LINK = '6397000000000000000000c2';

const OFFERS = 'offers';
const OFFERS_DOWN = 'offers_down';
const DEEPLINKS = 'deeplinks';
const DEEPLINKS_DOWN = 'deeplinks_down';
const FEES = 'feerates';
const FEES_DOWN = 'feerates_down';
const BASELINES = 'partner_feed_baselines';
const BASELINES_DOWN = 'partner_feed_baselines_down';
const COLLECTIONS = [
  OFFERS,
  OFFERS_DOWN,
  DEEPLINKS,
  DEEPLINKS_DOWN,
  FEES,
  FEES_DOWN,
  BASELINES,
  BASELINES_DOWN,
];

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const oid = (hex: string) => new Types.ObjectId(hex);

const CAMPAIGN = {
  productId: 1001,
  name: 'Hidden Campaign',
  status: 'live',
  advertiserId: '778',
};

function serviceCommands(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const names = new Set(collections);
  const seen: unknown[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        for (const row of summarizeMongoCommand(
          event.commandName,
          event.command,
        )) {
          const command = row as {
            collection?: unknown;
            op?: string;
            filter?: unknown;
            limit?: unknown;
          };
          if (
            typeof command.collection !== 'string' ||
            !names.has(command.collection)
          ) {
            continue;
          }
          const filter = command.filter;
          const empty =
            filter != null &&
            typeof filter === 'object' &&
            !Array.isArray(filter) &&
            Object.keys(filter as object).length === 0;
          // changedRowsIn reads the whole collection. That find is not a service call.
          if (command.op === 'find' && empty && command.limit == null) continue;
          seen.push(row);
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}

function thrown(error: unknown, mask: (text: string) => string) {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    return {
      ok: false as const,
      name: error.constructor.name,
      status: error.getStatus(),
      response: typeof response === 'string' ? mask(response) : response,
    };
  }
  return {
    ok: false as const,
    name: error instanceof Error ? error.name : 'unknown',
    message: mask(error instanceof Error ? error.message : String(error)),
  };
}

async function settleWrites() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setTimeout(resolve, 40));
}

describeLocalMongo(
  'optimise postback routes, recorded answers (#6397 Part 3)',
  () => {
    jest.setTimeout(120_000);
    let app: INestApplication;
    const ingest = callLog();
    let failIngest = false;
    const savedSecret = process.env.OPTIMISE_POSTBACK_SECRET;

    const replay = recordedResponses(
      () => app.getHttpServer(),
      path.join(__dirname, '../test-support/recorded/optimise-postback'),
      {
        effects: {
          warnings: loggerWarnings(),
          ingest: ingest.source,
        },
      },
    );

    beforeAll(async () => {
      jest.useFakeTimers({ now: RECORDED_AT, doNotFake: DO_NOT_FAKE });
      const moduleRef = await Test.createTestingModule({
        controllers: [OptimiseController],
        providers: [
          OptimisePostbackTokenGuard,
          RateLimitGuard,
          Reflector,
          {
            provide: ConversionIngestService,
            useValue: {
              upsertFromNetworkPostback: async (...args: unknown[]) => {
                ingest.record(...args);
                if (failIngest) throw new Error('ingest down');
              },
            },
          },
        ],
      }).compile();
      app = moduleRef.createNestApplication({ logger: false });
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
      if (savedSecret === undefined)
        delete process.env.OPTIMISE_POSTBACK_SECRET;
      else process.env.OPTIMISE_POSTBACK_SECRET = savedSecret;
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    beforeEach(() => {
      failIngest = false;
      process.env.OPTIMISE_POSTBACK_SECRET = POSTBACK_SECRET;
    });

    const get = (query: string): RecordedRequest => ({
      method: 'GET',
      path: `/optimise/postback?${query}`,
    });

    it('GET with a conversion id asks ingest to store it and answers OK', async () => {
      await replay(
        'get-ok',
        get(
          `token=${POSTBACK_SECRET}&conversionId=OPT-100&productId=42&status=validated&commission=5&uid=66a1b2c3d4e5f67890123456&conversionDate=2026-11-17T05:00:00.000Z`,
        ),
      );
    });

    it('GET without a conversion id answers SKIPPED and does not call ingest', async () => {
      await replay('get-skipped', get(`token=${POSTBACK_SECRET}`));
    });

    it('GET with the wrong token is refused', async () => {
      await replay(
        'get-invalid-token',
        get('token=wrong-token&conversionId=OPT-100'),
      );
    });

    it('GET with no configured secret is refused', async () => {
      delete process.env.OPTIMISE_POSTBACK_SECRET;
      resetSharedSecretWarningsForTests();
      await replay(
        'get-secret-unset',
        get('token=anything&conversionId=OPT-100'),
      );
    });

    it('POST with a conversion id asks ingest to store it and answers OK', async () => {
      await replay('post-ok', {
        method: 'POST',
        path: `/optimise/postback?token=${POSTBACK_SECRET}`,
        body: {
          conversionId: 'OPT-200',
          productId: 50,
          status: 'pending',
          orderValue: 200,
          commission: 10,
          conversionDate: '2026-11-17T05:00:00.000Z',
          uniqueIds: { uid: '66a1b2c3d4e5f67890123456' },
        },
      });
    });

    it('POST without a conversion id answers SKIPPED', async () => {
      await replay('post-skipped', {
        method: 'POST',
        path: `/optimise/postback?token=${POSTBACK_SECRET}`,
        body: { status: 'pending' },
      });
    });

    it('POST with the wrong token is refused', async () => {
      await replay('post-invalid-token', {
        method: 'POST',
        path: '/optimise/postback?token=wrong-token',
        body: { conversionId: 'OPT-200' },
      });
    });

    it('GET when ingest fails returns the failure and still names the conversion', async () => {
      failIngest = true;
      await replay(
        'get-ingest-down',
        get(
          `token=${POSTBACK_SECRET}&conversionId=OPT-100&productId=42&status=validated&conversionDate=2026-11-17T05:00:00.000Z`,
        ),
      );
    });
  },
);

describeLocalMongo('optimise service, recorded calls (#6397 Part 3)', () => {
  jest.setTimeout(180_000);
  let connection: Connection;
  let databaseName = '';
  let offers: Model<Offer>;
  let deeplinks: Model<Deeplink>;
  let baselines: Model<PartnerFeedBaseline>;
  let fees: Model<FeeRate>;
  let service: OptimiseService;
  let offerDown: OptimiseService;
  let baselineDown: OptimiseService;
  let feeDown: OptimiseService;
  let deeplinkDown: OptimiseService;
  let tapDown: OptimiseService;

  const conn = () => connection;
  const mask = (text: string) =>
    databaseName ? text.split(databaseName).join('db') : text;
  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/optimise'),
    {
      effects: {
        warnings: loggerWarnings(),
        offers: changedRowsIn(conn, OFFERS),
        deeplinks: changedRowsIn(conn, DEEPLINKS, { omitInsertedId: true }),
        baselines: changedRowsIn(conn, BASELINES),
        fees: changedRowsIn(conn, FEES),
        commands: serviceCommands(conn, COLLECTIONS),
      },
    },
  );

  function openService(
    offer: Model<Offer>,
    deeplink: Model<Deeplink> | DeeplinkStandIn,
    baseline: Model<PartnerFeedBaseline>,
    fee: Model<FeeRate>,
  ) {
    return new OptimiseService(
      new MongoOptimiseAdapter(
        offer,
        deeplink as Model<Deeplink>,
        new MongoAffiliateCatalogueAdapter(offer as never, baseline as never),
        fee,
      ),
    );
  }

  beforeAll(async () => {
    jest.useFakeTimers({ now: RECORDED_AT, doNotFake: DO_NOT_FAKE });
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    delete process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED;
    const database = `recorded_optimise_6397_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    databaseName = connection.db!.databaseName;
    offers = connection.model(Offer.name, OfferSchema);
    deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
    baselines = connection.model(
      PartnerFeedBaseline.name,
      PartnerFeedBaselineSchema,
    );
    fees = connection.model(FeeRate.name, FeeRateSchema);
    await offers.createCollection();
    await deeplinks.createCollection();
    await baselines.createCollection();
    await fees.createCollection();
    for (const [model, name] of [
      [offers, OFFERS],
      [deeplinks, DEEPLINKS],
      [baselines, BASELINES],
      [fees, FEES],
    ] as const) {
      if (model.collection.name !== name) {
        throw new Error(
          `${model.modelName} collection is ${model.collection.name}`,
        );
      }
    }
    await createFailingView(connection, OFFERS, OFFERS_DOWN);
    await createFailingView(connection, DEEPLINKS, DEEPLINKS_DOWN);
    await createFailingView(connection, FEES, FEES_DOWN);
    await createFailingView(connection, BASELINES, BASELINES_DOWN);
    const offerView = connection.model('OfferDown', OfferSchema, OFFERS_DOWN);
    const deeplinkView = connection.model(
      'DeeplinkDown',
      DeeplinkSchema,
      DEEPLINKS_DOWN,
    );
    const baselineView = connection.model(
      'PartnerFeedBaselineDown',
      PartnerFeedBaselineSchema,
      BASELINES_DOWN,
    );
    const feeView = connection.model('FeeRateDown', FeeRateSchema, FEES_DOWN);
    service = openService(offers, deeplinks, baselines, fees);
    offerDown = openService(offerView, deeplinks, baselines, fees);
    baselineDown = openService(offers, deeplinks, baselineView, fees);
    feeDown = openService(offers, deeplinks, baselines, feeView);
    deeplinkDown = openService(offers, deeplinkView, baselines, fees);
    tapDown = openService(
      offers,
      tapFailingDeeplinks(deeplinks),
      baselines,
      fees,
    );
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

  beforeEach(() => {
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    delete process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED;
  });

  async function resetOffers(rows: Record<string, unknown>[]) {
    await connection.collection(OFFERS).deleteMany({});
    if (rows.length > 0) await connection.collection(OFFERS).insertMany(rows);
  }

  async function resetBaselines(row: Record<string, unknown> | null) {
    await connection.collection(BASELINES).deleteMany({});
    if (row) await connection.collection(BASELINES).insertOne(row);
  }

  async function resetDeeplinks(rows: Record<string, unknown>[]) {
    await connection.collection(DEEPLINKS).deleteMany({});
    if (rows.length > 0)
      await connection.collection(DEEPLINKS).insertMany(rows);
  }

  const hiddenCatalogue = () => [
    {
      _id: oid(HIDDEN),
      source: 'optimise',
      offer_id: 1001,
      merchant_id: 778,
      offer_name: 'Hidden Campaign',
      status: 'approved',
      disabled: false,
      partner_availability: 'unavailable',
    },
    {
      _id: oid(DECOY),
      source: 'involve',
      offer_id: 1001,
      offer_name: 'Involve Twin',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
    },
    {
      _id: oid(LIVE),
      source: 'optimise',
      offer_id: 2002,
      offer_name: 'Live Shop',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
    },
    {
      _id: oid(DRAFT),
      source: 'optimise',
      offer_id: 2003,
      offer_name: 'Draft Shop',
      status: 'pending_review',
      disabled: true,
      partner_availability: 'available',
    },
    {
      _id: oid(OLD_HIDDEN),
      source: 'optimise',
      offer_id: 2004,
      offer_name: 'Old Hidden',
      status: 'approved',
      disabled: false,
      partner_availability: 'unavailable',
      partner_hidden_reason: 'link_paused',
      partner_hidden_at: new Date('2026-10-01T00:00:00.000Z'),
      partner_hidden_by_type: 'system',
      partner_hidden_by_id: 'earlier-sync',
      partner_hidden_by_label: 'Earlier sync',
      partner_hidden_was_live: true,
    },
  ];

  async function runSync(
    target: OptimiseService,
    campaigns: Record<string, unknown>[],
    complete = true,
  ) {
    jest
      .spyOn(target, 'fetchCampaignFeed')
      .mockResolvedValue({ campaigns, complete });
    try {
      return await target.syncOffers();
    } catch (error) {
      return thrown(error, mask);
    }
  }

  it('an upsert of a listed hidden campaign leaves it hidden and hides the ones the list dropped', async () => {
    await replay(
      'sync-hidden-stays-hidden',
      {
        service: 'OptimiseService',
        method: 'syncOffers',
        case: 'hidden-stays-hidden',
      },
      () => runSync(service, [CAMPAIGN], true),
      async () => {
        await resetOffers(hiddenCatalogue());
        await resetBaselines({
          _id: 'optimise',
          last_good_count: 1,
          last_good_at: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
    );
  });

  it('an empty complete list writes nothing and hides nothing', async () => {
    await replay(
      'sync-empty-list',
      { service: 'OptimiseService', method: 'syncOffers', case: 'empty-list' },
      () => runSync(service, [], true),
      async () => {
        await resetOffers(hiddenCatalogue());
        await resetBaselines(null);
      },
    );
  });

  it('an incomplete list upserts and refuses to hide', async () => {
    await replay(
      'sync-incomplete',
      { service: 'OptimiseService', method: 'syncOffers', case: 'incomplete' },
      () => runSync(service, [CAMPAIGN], false),
      async () => {
        await resetOffers(hiddenCatalogue());
        await resetBaselines({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
    );
  });

  it('a baseline store that cannot be read upserts and hides nothing', async () => {
    await replay(
      'sync-baseline-down',
      {
        service: 'OptimiseService',
        method: 'syncOffers',
        case: 'baseline-down',
      },
      () => runSync(baselineDown, [CAMPAIGN], true),
      async () => {
        await resetOffers([hiddenCatalogue()[0]]);
        await resetBaselines(null);
      },
    );
  });

  it('an offer store that cannot be read throws', async () => {
    await replay(
      'sync-offer-down',
      { service: 'OptimiseService', method: 'syncOffers', case: 'offer-down' },
      () => runSync(offerDown, [CAMPAIGN], true),
      async () => {
        await resetOffers([]);
        await resetBaselines(null);
      },
    );
  });

  it('a fee store that cannot be read still upserts', async () => {
    await replay(
      'sync-fee-down',
      { service: 'OptimiseService', method: 'syncOffers', case: 'fee-down' },
      async () => {
        process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
        return runSync(feeDown, [CAMPAIGN], true);
      },
      async () => {
        await resetOffers([hiddenCatalogue()[0]]);
        await resetBaselines({
          _id: 'optimise',
          last_good_count: 1,
          last_good_at: new Date('2026-11-01T00:00:00.000Z'),
        });
      },
    );
  });

  it('a cached deeplink is the one for that member, and the tap is appended', async () => {
    await replay(
      'deeplink-cached',
      {
        service: 'OptimiseService',
        method: 'readCachedDestinationLink',
        case: 'cached',
      },
      async () => {
        const value = await service.readCachedDestinationLink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          targetUrl: TARGET,
        });
        value?.recordTap?.();
        await settleWrites();
        return {
          deeplink: value?.deeplink ?? null,
          tapped: Boolean(value?.recordTap),
        };
      },
      () =>
        resetDeeplinks([
          {
            _id: oid(LINK),
            source: 'optimise',
            user_id: oid(USER),
            offer_id: 1001,
            merchant_id: 778,
            destination_hash: TARGET_HASH,
            destination_url: TARGET,
            deeplink: `${MINTED}&uid=${USER}`,
            click_date: [new Date('2026-11-01T00:00:00.000Z')],
          },
          {
            _id: oid(OTHER_LINK),
            source: 'optimise',
            user_id: oid(OTHER),
            offer_id: 1001,
            merchant_id: 778,
            destination_hash: TARGET_HASH,
            destination_url: TARGET,
            deeplink: `${MINTED}&uid=${OTHER}`,
            click_date: [new Date('2026-11-01T00:00:00.000Z')],
          },
        ]),
    );
  });

  it('a missing deeplink reads nothing back', async () => {
    await replay(
      'deeplink-missing',
      {
        service: 'OptimiseService',
        method: 'readCachedDestinationLink',
        case: 'missing',
      },
      () =>
        service.readCachedDestinationLink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          targetUrl: TARGET,
        }),
      () => resetDeeplinks([]),
    );
  });

  it('a mint inserts one deeplink for that member', async () => {
    await replay(
      'deeplink-mint',
      {
        service: 'OptimiseService',
        method: 'createTrackingLink',
        case: 'mint',
      },
      async () => {
        jest
          .spyOn(
            service as unknown as {
              generateDeeplink: (
                offerId: number,
                url: string,
              ) => Promise<string>;
            },
            'generateDeeplink',
          )
          .mockResolvedValue(MINTED);
        try {
          return await service.createTrackingLink({
            userId: USER,
            offerId: 1001,
            merchantId: 778,
            targetUrl: TARGET,
          });
        } catch (error) {
          return thrown(error, mask);
        }
      },
      () => resetDeeplinks([]),
    );
  });

  it('an empty mint answers a gateway error and inserts nothing', async () => {
    await replay(
      'deeplink-empty-mint',
      {
        service: 'OptimiseService',
        method: 'createTrackingLink',
        case: 'empty-mint',
      },
      async () => {
        jest
          .spyOn(
            service as unknown as {
              generateDeeplink: (
                offerId: number,
                url: string,
              ) => Promise<string>;
            },
            'generateDeeplink',
          )
          .mockResolvedValue('');
        try {
          return await service.createTrackingLink({
            userId: USER,
            offerId: 1001,
            merchantId: 778,
            targetUrl: TARGET,
          });
        } catch (error) {
          return thrown(error, mask);
        }
      },
      () => resetDeeplinks([]),
    );
  });

  it('an invalid member id throws before a deeplink read', async () => {
    await replay(
      'deeplink-invalid-user',
      {
        service: 'OptimiseService',
        method: 'readCachedDestinationLink',
        case: 'invalid-user',
      },
      async () => {
        try {
          return await service.readCachedDestinationLink({
            userId: 'not-a-user',
            offerId: 1001,
            merchantId: 778,
            targetUrl: TARGET,
          });
        } catch (error) {
          return thrown(error, mask);
        }
      },
      () => resetDeeplinks([]),
    );
  });

  it('a deeplink store that cannot be read throws', async () => {
    await replay(
      'deeplink-store-down',
      {
        service: 'OptimiseService',
        method: 'readCachedDestinationLink',
        case: 'store-down',
      },
      async () => {
        try {
          return await deeplinkDown.readCachedDestinationLink({
            userId: USER,
            offerId: 1001,
            merchantId: 778,
            targetUrl: TARGET,
          });
        } catch (error) {
          return thrown(error, mask);
        }
      },
      () => resetDeeplinks([]),
    );
  });

  it('a tap that cannot be written still returns the cached link', async () => {
    await replay(
      'deeplink-tap-down',
      {
        service: 'OptimiseService',
        method: 'readCachedDestinationLink',
        case: 'tap-down',
      },
      async () => {
        const value = await tapDown.readCachedDestinationLink({
          userId: USER,
          offerId: 1001,
          merchantId: 778,
          targetUrl: TARGET,
        });
        value?.recordTap?.();
        await settleWrites();
        return { deeplink: value?.deeplink ?? null };
      },
      () =>
        resetDeeplinks([
          {
            _id: oid(LINK),
            source: 'optimise',
            user_id: oid(USER),
            offer_id: 1001,
            merchant_id: 778,
            destination_hash: TARGET_HASH,
            destination_url: TARGET,
            deeplink: `${MINTED}&uid=${USER}`,
            click_date: [new Date('2026-11-01T00:00:00.000Z')],
          },
        ]),
    );
  });
});

const DO_NOT_FAKE: FakeableAPI[] = [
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
];

function loggerWarnings(): EffectSource {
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
        call.map((part) => String(part)),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

type DeeplinkStandIn = {
  findOne: Model<Deeplink>['findOne'];
  create: Model<Deeplink>['create'];
  updateOne: () => Promise<never>;
};

function tapFailingDeeplinks(model: Model<Deeplink>): DeeplinkStandIn {
  return {
    findOne: (...args) => model.findOne(...args),
    create: ((doc: Partial<Deeplink>) =>
      model.create(doc)) as Model<Deeplink>['create'],
    updateOne: () => Promise.reject(new Error('tap store down')),
  };
}

void request;
void mongoCommandLog;
