import { Logger, ValidationPipe } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import axios from 'axios';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import request from 'supertest';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { CommissionsXtraScheduler } from './commissions-xtra.scheduler';
import { CommissionsXtraSyncService } from './commissions-xtra-sync.service';
import { ExploreController } from './explore.controller';
import { ExploreService } from './explore.service';
import {
  INVOLVE_CAMPAIGN_SOURCE,
  InvolveCampaign,
  InvolveCampaignSchema,
} from './schemas/involve-campaign.schema';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
  InvolveShopSchema,
} from './schemas/involve-shop.schema';

/**
 * #6398 Part 8. Every database call the Involve Xtra explore and sync paths
 * make today, before the module moves behind the data-access layer.
 */
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const RECORD_DIR = `${__dirname}/../test-support/recorded/involve-xtra`;
const WATCHED = [
  'involve_shops',
  'involve_campaigns',
  'offers',
  'feerates',
] as const;

const SHOPEEXTRA_FIXTURE = JSON.parse(
  readFileSync(
    join(__dirname, '__fixtures__', 'shopeextra-th.sample.json'),
    'utf8',
  ),
);

const OFFER_PARENT = new Types.ObjectId('65c000000000000000000001');
const OFFER_PLATFORM = new Types.ObjectId('65c000000000000000000002');
const NOW = RECORDED_NOW;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SHOP_LIVE = {
  source: INVOLVE_SHOP_SOURCE,
  marketplace: INVOLVE_SHOP_MARKETPLACE,
  shopId: 2001,
  shopName: 'Recorded Alpha',
  shopType: 'mall',
  shopLink: 'https://shopee.co.th/recorded-alpha',
  parentOfferName: 'Shopee Thailand',
  offerId: OFFER_PLATFORM,
  country: 'Thailand',
  cashbackRate: 0.02,
  trackingLink: 'https://invl.me/recorded-alpha',
  active: true,
  periodEnd: new Date('2026-12-31T23:59:59.000Z'),
  syncedAt: NOW,
};

const SHOP_STALE = {
  ...SHOP_LIVE,
  shopId: 2002,
  shopName: 'Stale Shop',
  periodEnd: new Date('2026-01-01T00:00:00.000Z'),
};

const SHOP_COVERAGE = {
  ...SHOP_LIVE,
  shopId: 2422275,
  shopName: 'Coverage Shop',
  cashbackRate: 0.03,
  trackingLink: 'https://invl.me/coverage',
};

const CAMPAIGN_TH = {
  source: INVOLVE_CAMPAIGN_SOURCE,
  campaignBannerId: 901,
  offerName: 'Shopee Thailand',
  campaignName: 'TH Voucher',
  voucherCode: 'THSAVE',
  trackingLink: 'https://invl.me/th-deal',
  country: 'Thailand',
  categoryKey: 'fashion',
  active: true,
  dateEnd: new Date('2026-12-31T23:59:59.000Z'),
  offerId: OFFER_PLATFORM,
  syncedAt: NOW,
};

const CAMPAIGN_VN = {
  ...CAMPAIGN_TH,
  campaignBannerId: 902,
  country: 'Vietnam',
  campaignName: 'VN Voucher',
  voucherCode: 'VNSAVE',
};

function shopOid(n: number) {
  return new Types.ObjectId(`65e${String(n).padStart(21, '0')}`);
}

function pinObjectId() {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([6, 3, 9, 8, 0]);
  objectId.index = 0;
}

type PartnerMode = 'shopeextra' | 'empty-shops' | 'empty-campaigns';

describeLocalMongo(
  'involve-xtra, recorded before the port (#6398 Part 8)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    let shops: Model<unknown>;
    let campaigns: Model<unknown>;
    let offers: Model<unknown>;
    let feeRates: Model<unknown>;
    let explore: ExploreService;
    let exploreNoFee: ExploreService;
    let sync: CommissionsXtraSyncService;
    let scheduler: CommissionsXtraScheduler;
    let httpServer: () => Parameters<typeof request>[0];
    const analyticsCalls: unknown[] = [];
    const partnerCalls: unknown[] = [];
    let partnerMode: PartnerMode = 'shopeextra';
    let postSpy: jest.SpyInstance | undefined;
    const OLD_ENV = { ...process.env };

    const conn = () => connection;
    const replay = recordedServiceCalls(RECORD_DIR, {
      effects: {
        logs: loggerLines(),
        commands: watchedCommands(() => connection, WATCHED),
        partnerCalls: {
          begin() {
            partnerCalls.length = 0;
          },
          end() {
            return partnerCalls.splice(0);
          },
        },
        analyticsCalls: {
          begin() {
            analyticsCalls.length = 0;
          },
          end() {
            return analyticsCalls.splice(0);
          },
        },
      },
    });

    const stepClock = (name: string) => {
      const minutes = parseInt(name, 10);
      if (!Number.isNaN(minutes)) {
        jest.setSystemTime(new Date(RECORDED_NOW.getTime() + minutes * 60_000));
      }
    };

    const replayStep = async (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) => {
      stepClock(name);
      await replay(name, call, run, prepare);
    };

    function buildExplore(feeModel: unknown = feeRates) {
      return new ExploreService(
        shops as never,
        campaigns as never,
        feeModel as never,
      );
    }

    function buildSync() {
      const involve = {
        getAccessToken: async () => 'synthetic-token',
        signIn: async () => ({ data: { token: 'synthetic-token-2' } }),
      };
      const analytics = {
        capture: async (...args: unknown[]) => {
          analyticsCalls.push(args);
        },
      };
      return new CommissionsXtraSyncService(
        shops as never,
        campaigns as never,
        offers as never,
        involve as never,
        analytics as never,
      );
    }

    function installPartnerStub() {
      postSpy?.mockRestore();
      postSpy = jest
        .spyOn(axios, 'post')
        .mockImplementation(async (url, body) => {
          partnerCalls.push({ url, body });
          const path = String(url).replace('https://api.involve.asia/api', '');
          if (path === '/shopeextra/all') {
            if (partnerMode === 'empty-shops') {
              return {
                data: {
                  status: 'success',
                  data: { count: 0, nextPage: null, data: [] },
                },
              };
            }
            return { data: SHOPEEXTRA_FIXTURE };
          }
          if (path === '/campaigns/all') {
            if (partnerMode === 'empty-campaigns') {
              return {
                data: {
                  status: 'success',
                  data: { count: 0, nextPage: null, data: [] },
                },
              };
            }
            const country = (body as { filters?: { country?: string } })?.filters
              ?.country;
            return {
              data: {
                status: 'success',
                data: {
                  count: 1,
                  nextPage: null,
                  data: [
                    {
                      campaign_banner_id: country === 'Vietnam' ? 77 : 55,
                      offer_name: `Shopee ${country ?? 'Thailand'}`,
                      voucher_code: 'SAVE20',
                      tracking_link: 'https://invl.me/deal',
                    },
                  ],
                },
              },
            };
          }
          throw new Error(`Unstubbed Involve path ${path}`);
        });
    }

    async function seedExploreWorld() {
      await shops.collection.deleteMany({});
      await campaigns.collection.deleteMany({});
      await feeRates.collection.deleteMany({});
      await offers.collection.deleteMany({});
      await feeRates.collection.insertOne({ system: 25 } as never);
      await offers.collection.insertMany([
        {
          _id: OFFER_PARENT,
          offer_name: 'Shopee Thailand',
          offer_name_display: 'Shopee Thailand',
          countries: 'Thailand',
          source: 'involve',
        },
        {
          _id: OFFER_PLATFORM,
          offer_name: 'Shopee Platform',
          source: 'involve',
        },
      ] as never);
      await shops.collection.insertMany([
        { ...SHOP_LIVE, _id: shopOid(1) },
        { ...SHOP_STALE, _id: shopOid(2) },
        { ...SHOP_COVERAGE, _id: shopOid(3) },
      ] as never);
      await campaigns.collection.insertMany([
        { ...CAMPAIGN_TH, _id: shopOid(10) },
        { ...CAMPAIGN_VN, _id: shopOid(11) },
      ] as never);
    }

    async function seedSyncBaseline() {
      partnerMode = 'shopeextra';
      await shops.collection.deleteMany({});
      await campaigns.collection.deleteMany({});
      await offers.collection.deleteMany({});
      await shops.collection.insertMany([
        {
          source: INVOLVE_SHOP_SOURCE,
          shopId: 9001,
          active: true,
          shopName: 'Old Shop',
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopLink: 'https://shopee.co.th/old',
          country: 'Thailand',
          cashbackRate: 0.01,
          trackingLink: 'https://invl.me/old',
        },
      ] as never);
      await campaigns.collection.insertMany([
        {
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 8001,
          active: true,
          country: 'Thailand',
          trackingLink: 'https://invl.me/old-deal',
          voucherCode: 'OLD',
        },
      ] as never);
    }

    async function routeAnswer(path: string) {
      const res = await request(httpServer()).get(path);
      return { status: res.status, body: res.body };
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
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
      installPartnerStub();
      const database = `recorded_involve_xtra_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      shops = model(connection, InvolveShop.name, InvolveShopSchema);
      campaigns = model(connection, InvolveCampaign.name, InvolveCampaignSchema);
      offers = model(connection, Offer.name, OfferSchema);
      feeRates = model(connection, FeeRate.name, FeeRateSchema);
      for (const target of [shops, campaigns, offers, feeRates]) {
        await target.createCollection();
      }
      explore = buildExplore();
      exploreNoFee = buildExplore(undefined);
      sync = buildSync();
      scheduler = new CommissionsXtraScheduler(sync);

      const moduleRef = await Test.createTestingModule({
        controllers: [ExploreController],
        providers: [
          ExploreService,
          { provide: getModelToken(InvolveShop.name), useValue: shops },
          { provide: getModelToken(InvolveCampaign.name), useValue: campaigns },
          { provide: getModelToken(FeeRate.name), useValue: feeRates },
        ],
      }).compile();
      const app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.init();
      httpServer = () => app.getHttpServer();
    });

    beforeEach(() => {
      pinObjectId();
      partnerMode = 'shopeextra';
      delete process.env.INVOLVE_XTRA_MARKETS;
      delete process.env.CRON_ENABLED;
    });

    afterAll(async () => {
      process.env = { ...OLD_ENV };
      postSpy?.mockRestore();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    it('records every entry point', async () => {
      await replayStep(
        '01-list-shops-default',
        { method: 'listShops' },
        () => explore.listShops({}, NOW),
        seedExploreWorld,
      );
      await replayStep(
        '02-list-shops-search-and-floor',
        { method: 'listShops', filters: 'search+cashbackMin' },
        () =>
          explore.listShops(
            {
              search: 'Alpha',
              cashbackMin: 0.01,
              shopType: 'mall',
              sort: 'lowest_cashback',
              page: 1,
              limit: 5,
            },
            NOW,
          ),
        seedExploreWorld,
      );
      await replayStep(
        '03-list-shops-platform-offer',
        { method: 'listShops', platformOfferId: true },
        () =>
          explore.listShops(
            { platformOfferId: OFFER_PLATFORM.toHexString() },
            NOW,
          ),
        seedExploreWorld,
      );
      await replayStep(
        '04-list-shops-exact-shop-id',
        { method: 'listShops', shopId: 2422275 },
        () => explore.listShops({ shopId: 2422275 }, NOW),
        seedExploreWorld,
      );
      await replayStep(
        '05-list-deals-default',
        { method: 'listDeals' },
        () => explore.listDeals({}, NOW),
        seedExploreWorld,
      );
      await replayStep(
        '06-list-deals-vn',
        { method: 'listDeals', country: 'VN' },
        () => explore.listDeals({ country: 'VN', category: 'fashion' }, NOW),
        seedExploreWorld,
      );
      await replayStep(
        '07-list-deals-unknown-market',
        { method: 'listDeals', country: 'SG' },
        () => explore.listDeals({ country: 'SG', page: 2, limit: 5 }, NOW),
        seedExploreWorld,
      );
      await replayStep(
        '08-list-shops-by-ids',
        { method: 'listShopsByIds' },
        () => explore.listShopsByIds([2001, 2002, 9999], 'Thailand', NOW),
        seedExploreWorld,
      );
      await replayStep(
        '09-list-shops-by-ids-empty',
        { method: 'listShopsByIds', shopIds: [] },
        () => explore.listShopsByIds([], undefined, NOW),
        seedExploreWorld,
      );
      await replayStep(
        '10-find-shop-coverage-hit',
        { method: 'findShopCoverage', shopId: 2422275 },
        () => explore.findShopCoverage(2422275, NOW),
        seedExploreWorld,
      );
      await replayStep(
        '11-find-shop-coverage-miss',
        { method: 'findShopCoverage', shopId: 1 },
        () => explore.findShopCoverage(1, NOW),
        seedExploreWorld,
      );
      await replayStep(
        '12-member-rate-without-fee-model',
        { method: 'memberRateFeePercent', feeModel: 'absent' },
        () => exploreNoFee.memberRateFeePercent(),
        seedExploreWorld,
      );
      await replayStep(
        '20-sync-shopee-xtra',
        { method: 'syncShopeeXtra' },
        () => sync.syncShopeeXtra(),
        async () => {
          await seedSyncBaseline();
          await offers.collection.insertOne({
            _id: OFFER_PARENT,
            offer_name: 'Shopee Thailand',
            countries: 'Thailand',
          } as never);
        },
      );
      await replayStep(
        '21-sync-shopee-empty-guard',
        { method: 'syncShopeeXtra', emptyFeed: true },
        () => sync.syncShopeeXtra(),
        async () => {
          partnerMode = 'empty-shops';
          await seedSyncBaseline();
        },
      );
      await replayStep(
        '22-sync-campaigns-th-vn',
        { method: 'syncCampaigns', markets: 'TH,VN' },
        async () => {
          process.env.INVOLVE_XTRA_MARKETS = 'TH,VN';
          return sync.syncCampaigns();
        },
        seedSyncBaseline,
      );
      await replayStep(
        '23-sync-campaigns-empty-guard',
        { method: 'syncCampaigns', emptyFeed: true },
        () => sync.syncCampaigns(),
        async () => {
          partnerMode = 'empty-campaigns';
          await seedSyncBaseline();
        },
      );
      await replayStep(
        '30-scheduler-cron-disabled-shops',
        { method: 'nightlyShopeeXtra', CRON_ENABLED: 'false' },
        async () => {
          process.env.CRON_ENABLED = 'false';
          await scheduler.nightlyShopeeXtra();
        },
        seedSyncBaseline,
      );
      await replayStep(
        '31-scheduler-cron-disabled-campaigns',
        { method: 'dailyCampaigns', CRON_ENABLED: 'false' },
        async () => {
          process.env.CRON_ENABLED = 'false';
          await scheduler.dailyCampaigns();
        },
        seedSyncBaseline,
      );
      await replayStep(
        '32-scheduler-cron-enabled-shops',
        { method: 'nightlyShopeeXtra', CRON_ENABLED: 'unset' },
        async () => {
          delete process.env.CRON_ENABLED;
          await scheduler.nightlyShopeeXtra();
        },
        async () => {
          await seedSyncBaseline();
          await offers.collection.insertOne({
            _id: OFFER_PARENT,
            offer_name: 'Shopee Thailand',
            countries: 'Thailand',
          } as never);
        },
      );
      await replayStep(
        '40-get-explore-shops',
        { method: 'GET', path: '/explore/shops?limit=5' },
        () => routeAnswer('/explore/shops?limit=5'),
        seedExploreWorld,
      );
      await replayStep(
        '41-get-explore-deals',
        { method: 'GET', path: '/explore/deals?country=VN&limit=5' },
        () => routeAnswer('/explore/deals?country=VN&limit=5'),
        seedExploreWorld,
      );
      await replayStep(
        '50-admin-sync-shops',
        { method: 'syncShopeeXtra', entry: 'admin/manual' },
        () => sync.syncShopeeXtra(),
        async () => {
          await seedSyncBaseline();
          await offers.collection.insertOne({
            _id: OFFER_PARENT,
            offer_name: 'Shopee Thailand',
            countries: 'Thailand',
          } as never);
        },
      );
      await replayStep(
        '51-admin-sync-campaigns',
        { method: 'syncCampaigns', entry: 'admin/manual' },
        () => sync.syncCampaigns(),
        seedSyncBaseline,
      );
    });
  },
);

function model(
  connection: Connection,
  name: string,
  schema: mongoose.Schema,
): Model<unknown> {
  return connection.model(name, schema) as never;
}

function watchedCommands(
  connection: () => Connection,
  collections: readonly string[],
) {
  const names = new Set(collections);
  const seen: unknown[] = [];
  let listener:
    | ((event: { commandName: string; command: Record<string, unknown> }) => void)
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
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection !== 'string' || !names.has(collection)) continue;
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

function loggerLines() {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({ level, message: String(message) });
            }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}