import { Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import axios from 'axios';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { CommissionsXtraScheduler } from './commissions-xtra.scheduler';
import { CommissionsXtraSyncController } from './commissions-xtra-sync.controller';
import { CommissionsXtraSyncService } from './commissions-xtra-sync.service';
import { ExploreController } from './explore.controller';
import { ExploreService } from './explore.service';
import { MongoInvolveXtraAdapter } from './involve-xtra.mongo.adapter';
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

function normalizeFixtureUtcTimestamp(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? `${raw.replace(' ', 'T')}.000Z`
    : raw;
}

const RAW_SHOPEEXTRA_FIXTURE = JSON.parse(
  readFileSync(
    join(__dirname, '__fixtures__', 'shopeextra-th.sample.json'),
    'utf8',
  ),
) as {
  status: string;
  message: string;
  data: {
    page: number;
    limit: number;
    count: number;
    nextPage: number | null;
    data: Array<Record<string, unknown>>;
  };
};

// `toDate()` in the mapper calls `new Date(v)`, which parses zone-less strings
// in process-local time, while `process.env.TZ = 'UTC'` inside a Jest file is
// inert. Pin UTC on the spec's in-memory copy so replay is zone-stable without
// altering the shared fixture that unit specs read.
const SHOPEEXTRA_FIXTURE = {
  ...RAW_SHOPEEXTRA_FIXTURE,
  data: {
    ...RAW_SHOPEEXTRA_FIXTURE.data,
    data: RAW_SHOPEEXTRA_FIXTURE.data.data.map((row) => ({
      ...row,
      period_start_time: normalizeFixtureUtcTimestamp(row.period_start_time),
      period_end_time: normalizeFixtureUtcTimestamp(row.period_end_time),
    })),
  },
};

const OFFER_PARENT = new Types.ObjectId('65c000000000000000000001');
const OFFER_PLATFORM = new Types.ObjectId('65c000000000000000000002');
const OFFER_VN = new Types.ObjectId('65c000000000000000000003');
const OFFER_DISPLAY = new Types.ObjectId('65c000000000000000000004');
const OFFER_NULL_NAME = new Types.ObjectId('65c000000000000000000005');
// An offer named like the feed's parent offer that has no `countries` field.
// Its `_id` sorts before OFFER_PARENT's and the steps store it first, so a
// lookup that takes it reads it ahead of the Thai offer in either order.
const OFFER_NO_COUNTRIES = new Types.ObjectId('65c000000000000000000000');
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

// A second Thai shop id for the coverage read. Step 10 answers its
// `periodEnd: null` row; step 19 answers a row of this id that has no
// `periodEnd` field at all.
const SHOP_COVERAGE_TWO = {
  ...SHOP_LIVE,
  shopId: 2422276,
  shopName: 'Coverage Two Dated',
  cashbackRate: 0.03,
  trackingLink: 'https://invl.me/coverage-two',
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

function withoutField<T extends Record<string, unknown>>(
  doc: T,
  field: keyof T,
): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...doc };
  delete copy[field as string];
  return copy;
}

function pinObjectId() {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([6, 3, 9, 8, 0]);
  objectId.index = 0;
}

type PartnerMode =
  | 'shopeextra'
  | 'empty-shops'
  | 'empty-campaigns'
  | 'campaigns-mixed'
  | 'paged-retry'
  | 'error';

describeLocalMongo(
  'involve-xtra, recorded behind the port (#6398 Part 8)',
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
    let pagedRetryAttempt = 0;
    let analyticsFailOnce = false;
    let commandsPaused = false;
    let postSpy: jest.SpyInstance | undefined;
    const OLD_ENV = { ...process.env };
    const failures: string[] = [];

    const withoutCommandWatch = async <T>(
      fn: () => Promise<T> | T,
    ): Promise<T> => {
      commandsPaused = true;
      try {
        return await fn();
      } finally {
        commandsPaused = false;
      }
    };

    const baseShopRows = () =>
      changedRowsIn(() => connection, 'involve_shops', {
        omitInsertedId: true,
      });
    const baseCampaignRows = () =>
      changedRowsIn(() => connection, 'involve_campaigns', {
        omitInsertedId: true,
      });
    let shopRowsTracker: ReturnType<typeof changedRowsIn>;
    let campaignRowsTracker: ReturnType<typeof changedRowsIn>;

    const replayHarness = recordedServiceCalls(RECORD_DIR, {
      effects: {
        logs: loggerLines(),
        commands: watchedCommands(
          () => connection,
          WATCHED,
          () => commandsPaused,
        ),
        shopRows: {
          begin: () => withoutCommandWatch(() => shopRowsTracker.begin()),
          end: async () =>
            canonicalizeRowChanges(
              await withoutCommandWatch(() => shopRowsTracker.end()),
            ),
        },
        campaignRows: {
          begin: () => withoutCommandWatch(() => campaignRowsTracker.begin()),
          end: async () =>
            canonicalizeRowChanges(
              await withoutCommandWatch(() => campaignRowsTracker.end()),
            ),
        },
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

    async function withEnv(
      vars: Record<string, string | null>,
      run: () => Promise<unknown>,
    ) {
      const saved = new Map<string, string | undefined>();
      for (const [key, value] of Object.entries(vars)) {
        saved.set(
          key,
          Object.prototype.hasOwnProperty.call(process.env, key)
            ? process.env[key]
            : undefined,
        );
        if (value === null) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        return await run();
      } finally {
        for (const [key, prev] of saved) {
          if (prev === undefined) delete process.env[key];
          else process.env[key] = prev;
        }
      }
    }

    const replayStep = async (
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
      env?: Record<string, string | null>,
    ) => {
      pinObjectId();
      stepClock(name);
      const wrapped = () => (env ? withEnv(env, run) : run());
      try {
        await replayHarness(name, call, wrapped, prepare);
      } catch (error) {
        failures.push(
          `${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    // `undefined` would trigger the default parameter and load the real fee
    // model. Callers that want the absent-model fallback pass this symbol.
    const NO_FEE_MODEL = Symbol('absent-fee-model');

    function buildStore(feeModel: unknown = feeRates) {
      const model = feeModel === NO_FEE_MODEL ? undefined : feeModel;
      return new MongoInvolveXtraAdapter(
        shops as never,
        campaigns as never,
        offers as never,
        model as never,
      );
    }

    function buildExplore(feeModel: unknown = feeRates) {
      return new ExploreService(buildStore(feeModel));
    }

    function buildSync() {
      const involve = {
        getAccessToken: async () => 'synthetic-token',
        signIn: async () => ({ data: { token: 'synthetic-token-2' } }),
      };
      const analytics = {
        capture: async (...args: unknown[]) => {
          analyticsCalls.push(args);
          if (analyticsFailOnce) {
            analyticsFailOnce = false;
            throw new Error('analytics unavailable');
          }
        },
      };
      return new CommissionsXtraSyncService(
        buildStore(),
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
            if (partnerMode === 'error') {
              throw new Error('partner down');
            }
            if (partnerMode === 'empty-shops') {
              return {
                data: {
                  status: 'success',
                  data: { count: 0, nextPage: null, data: [] },
                },
              };
            }
            if (partnerMode === 'paged-retry') {
              pagedRetryAttempt += 1;
              if (pagedRetryAttempt === 1) {
                const err = new Error('unauthorized') as Error & {
                  response?: { status: number };
                };
                err.response = { status: 401 };
                throw err;
              }
              if (pagedRetryAttempt === 2) {
                const err = new Error('rate limited') as Error & {
                  response?: { status: number };
                };
                err.response = { status: 429 };
                throw err;
              }
              const pageNum = (body as { page?: number })?.page ?? 1;
              if (pageNum === 1) {
                return {
                  data: {
                    status: 'success',
                    data: {
                      count: 2,
                      nextPage: 2,
                      data: [SHOPEEXTRA_FIXTURE.data.data[0]],
                    },
                  },
                };
              }
              return {
                data: {
                  status: 'success',
                  data: {
                    count: 2,
                    nextPage: null,
                    data: [SHOPEEXTRA_FIXTURE.data.data[1]],
                  },
                },
              };
            }
            return { data: SHOPEEXTRA_FIXTURE };
          }
          if (path === '/campaigns/all') {
            if (partnerMode === 'error') {
              throw new Error('partner down');
            }
            if (partnerMode === 'empty-campaigns') {
              return {
                data: {
                  status: 'success',
                  data: { count: 0, nextPage: null, data: [] },
                },
              };
            }
            const country = (body as { filters?: { country?: string } })
              ?.filters?.country;
            if (partnerMode === 'campaigns-mixed' && country !== 'Vietnam') {
              return {
                data: {
                  status: 'success',
                  data: {
                    count: 3,
                    nextPage: null,
                    data: [
                      {
                        campaign_banner_id: 55,
                        offer_name: 'Shopee Thailand',
                        voucher_code: 'SAVE20',
                        tracking_link: 'https://invl.me/deal',
                      },
                      {
                        campaign_banner_id: 56,
                        voucher_code: 'NONAME',
                        tracking_link: 'https://invl.me/noname',
                      },
                      {
                        campaign_banner_id: 99,
                        offer_name: 'Shopee Thailand',
                        tracking_link: '',
                      },
                    ],
                  },
                },
              };
            }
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
      const pagingShops = Array.from({ length: 19 }, (_, index) => ({
        ...SHOP_LIVE,
        _id: shopOid(200 + index),
        shopId: 2200 + index,
        shopName: `Listed Shop ${index + 1}`,
        cashbackRate: 0.01 + index * 0.001,
      }));
      const openEndedMissing = {
        ...SHOP_LIVE,
        _id: shopOid(312),
        shopId: 9912,
        shopName: 'Open Ended Missing',
        cashbackRate: 0.0204,
      } as Record<string, unknown>;
      delete openEndedMissing.periodEnd;

      const decoys = [
        {
          ...SHOP_LIVE,
          _id: shopOid(301),
          shopId: 9901,
          shopName: 'Decoy Inactive',
          active: false,
        },
        {
          ...SHOP_STALE,
          _id: shopOid(302),
          shopId: 9902,
          shopName: 'Decoy Expired Window',
        },
        {
          ...SHOP_LIVE,
          _id: shopOid(303),
          shopId: 9903,
          shopName: 'Decoy Vietnam',
          country: 'Vietnam',
        },
        {
          ...SHOP_LIVE,
          _id: shopOid(304),
          shopId: 9904,
          shopName: 'Decoy Marketplace',
          marketplace: 'lazada',
        },
        {
          ...SHOP_LIVE,
          _id: shopOid(305),
          shopId: 9905,
          shopName: 'Decoy Search Miss',
        },
        {
          ...SHOP_LIVE,
          _id: shopOid(306),
          shopId: 9906,
          shopName: 'Decoy Preferred Type',
          shopType: 'preferred',
        },
        {
          ...SHOP_LIVE,
          _id: shopOid(307),
          shopId: 9907,
          shopName: 'Decoy Floor Miss',
          cashbackRate: 0.001,
        },
        {
          ...SHOP_LIVE,
          _id: shopOid(308),
          shopId: 9908,
          shopName: 'Decoy Other Offer',
          offerId: OFFER_PARENT,
        },
        {
          ...SHOP_LIVE,
          _id: shopOid(310),
          shopId: 9910,
          shopName: 'Decoy Other Source',
          source: 'other_source',
        },
        {
          ...SHOP_LIVE,
          _id: shopOid(311),
          shopId: 9911,
          shopName: 'Open Ended Null',
          periodEnd: null,
          cashbackRate: 0.0205,
        },
        openEndedMissing,
        {
          ...SHOP_LIVE,
          _id: shopOid(313),
          shopId: 9913,
          shopName: 'Boundary Now',
          periodEnd: NOW,
          cashbackRate: 0.0203,
        },
      ];
      // Insert the high-_id tie (9909) before SHOP_LIVE (2001) so natural
      // insertion order disagrees with `_id: 1`; dropping `_id` tie-break
      // changes `01-list-shops-default`.
      await shops.collection.insertMany([
        {
          ...SHOP_LIVE,
          _id: shopOid(309),
          shopId: 9909,
          shopName: 'Sort Tie High Id',
          cashbackRate: SHOP_LIVE.cashbackRate,
        },
        { ...SHOP_LIVE, _id: shopOid(1) },
        { ...SHOP_STALE, _id: shopOid(2) },
        { ...SHOP_COVERAGE, _id: shopOid(3) },
        ...pagingShops,
        ...decoys,
      ] as never);
      for (const missingRow of [
        withoutField(
          {
            ...SHOP_LIVE,
            _id: shopOid(314),
            shopId: 9914,
            shopName: 'Decoy Missing Active',
            cashbackRate: 0.05,
          },
          'active',
        ),
        withoutField(
          {
            ...SHOP_LIVE,
            _id: shopOid(315),
            shopId: 9915,
            shopName: 'Decoy Missing Source',
            cashbackRate: 0.05,
          },
          'source',
        ),
        withoutField(
          {
            ...SHOP_LIVE,
            _id: shopOid(316),
            shopId: 9916,
            shopName: 'Decoy Missing Marketplace',
            cashbackRate: 0.05,
          },
          'marketplace',
        ),
      ]) {
        await shops.collection.insertOne(missingRow as never);
      }
      await campaigns.collection.insertMany([
        { ...CAMPAIGN_TH, _id: shopOid(10) },
        { ...CAMPAIGN_VN, _id: shopOid(11) },
        {
          ...CAMPAIGN_TH,
          _id: shopOid(12),
          campaignBannerId: 903,
          active: false,
          voucherCode: 'DECOY-OFF',
        },
        {
          ...CAMPAIGN_TH,
          _id: shopOid(13),
          campaignBannerId: 904,
          dateEnd: new Date('2020-01-01T00:00:00.000Z'),
          voucherCode: 'DECOY-OLD',
        },
        {
          ...CAMPAIGN_TH,
          _id: shopOid(14),
          campaignBannerId: 905,
          country: 'Singapore',
          voucherCode: 'DECOY-SG',
        },
        {
          ...CAMPAIGN_TH,
          _id: shopOid(16),
          campaignBannerId: 907,
          source: 'other_source',
          voucherCode: 'DECOY-SOURCE',
        },
        {
          ...CAMPAIGN_VN,
          _id: shopOid(17),
          campaignBannerId: 908,
          categoryKey: 'electronics',
          campaignName: 'VN Electronics Voucher',
          voucherCode: 'VN-ELEC',
        },
        {
          ...CAMPAIGN_TH,
          _id: shopOid(18),
          campaignBannerId: 909,
          offerId: OFFER_PARENT,
          campaignName: 'TH Other Offer Voucher',
          voucherCode: 'DECOY-OFFER',
        },
      ] as never);
      for (const extraCampaign of [
        withoutField(
          {
            ...CAMPAIGN_TH,
            _id: shopOid(19),
            campaignBannerId: 910,
            campaignName: 'TH Missing Country',
            voucherCode: 'DECOY-NO-COUNTRY',
          },
          'country',
        ),
        {
          ...CAMPAIGN_TH,
          _id: shopOid(28),
          campaignBannerId: 919,
          country: null,
          campaignName: 'TH Null Country',
          voucherCode: 'DECOY-NULL-COUNTRY',
        },
        {
          ...CAMPAIGN_TH,
          _id: shopOid(20),
          campaignBannerId: 911,
          dateEnd: null,
          campaignName: 'TH Open Null',
          voucherCode: 'TH-OPEN-NULL',
        },
        withoutField(
          {
            ...CAMPAIGN_TH,
            _id: shopOid(21),
            campaignBannerId: 912,
            campaignName: 'TH Open Missing',
            voucherCode: 'TH-OPEN-MISSING',
          },
          'dateEnd',
        ),
        {
          ...CAMPAIGN_VN,
          _id: shopOid(22),
          campaignBannerId: 913,
          categoryKey: null,
          campaignName: 'VN Cat Null',
          voucherCode: 'VN-CAT-NULL',
        },
        withoutField(
          {
            ...CAMPAIGN_VN,
            _id: shopOid(23),
            campaignBannerId: 914,
            campaignName: 'VN Cat Missing',
            voucherCode: 'VN-CAT-MISSING',
          },
          'categoryKey',
        ),
        withoutField(
          {
            ...CAMPAIGN_TH,
            _id: shopOid(24),
            campaignBannerId: 915,
            campaignName: 'TH Missing Offer',
            voucherCode: 'DECOY-NO-OFFER',
          },
          'offerId',
        ),
        {
          ...CAMPAIGN_TH,
          _id: shopOid(25),
          campaignBannerId: 916,
          offerId: null,
          campaignName: 'TH Null Offer',
          voucherCode: 'DECOY-NULL-OFFER',
        },
        withoutField(
          {
            ...CAMPAIGN_TH,
            _id: shopOid(26),
            campaignBannerId: 917,
            campaignName: 'TH Missing Active',
            voucherCode: 'DECOY-NO-ACTIVE',
          },
          'active',
        ),
        withoutField(
          {
            ...CAMPAIGN_TH,
            _id: shopOid(27),
            campaignBannerId: 918,
            campaignName: 'TH Missing Source',
            voucherCode: 'DECOY-NO-SOURCE',
          },
          'source',
        ),
      ]) {
        await campaigns.collection.insertOne(extraCampaign as never);
      }
    }

    async function seedSyncBaseline() {
      // Restores the normal feed for the next step in this same test.
      // A step that needs an empty feed or a partner error sets partnerMode
      // after this returns; setting it before is wiped.
      partnerMode = 'shopeextra';
      pagedRetryAttempt = 0;
      analyticsFailOnce = false;
      await shops.collection.deleteMany({});
      await campaigns.collection.deleteMany({});
      await offers.collection.deleteMany({});
      // Store the other_source decoy before the same-source feed match so a
      // source-less upsert updates the wrong row first and changes shopRows.
      await shops.collection.insertOne({
        _id: shopOid(906),
        source: 'other_source',
        shopId: 1001,
        active: false,
        shopName: 'Other Source Same ShopId',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/other-1001',
        country: 'Thailand',
        cashbackRate: 0.005,
        trackingLink: 'https://invl.me/other-1001',
      } as never);
      // A row with the feed's shopId and NO `source` (written before the
      // schema default existed), stored before 900 and sorting before it by
      // `_id`. An equality on `source` never matches a missing field, so
      // MongoDB updates 900 and leaves this row as it is. An upsert key that
      // also takes a source-less row updates this one and changes shopRows.
      await shops.collection.insertOne({
        _id: shopOid(899),
        shopId: 1001,
        active: false,
        shopName: 'No Source Same ShopId',
        marketplace: INVOLVE_SHOP_MARKETPLACE,
        shopLink: 'https://shopee.co.th/no-source-1001',
        country: 'Thailand',
        cashbackRate: 0.005,
        trackingLink: 'https://invl.me/no-source-1001',
      } as never);
      await shops.collection.insertMany([
        {
          _id: shopOid(900),
          source: INVOLVE_SHOP_SOURCE,
          shopId: 1001,
          active: false,
          shopName: 'Stale Alpha',
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopLink: 'https://shopee.co.th/stale-alpha',
          country: 'Thailand',
          cashbackRate: 0.005,
          trackingLink: 'https://invl.me/stale-alpha',
        },
        {
          _id: shopOid(901),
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
        {
          _id: shopOid(902),
          source: INVOLVE_SHOP_SOURCE,
          shopId: 9002,
          active: false,
          shopName: 'Already Inactive Shop',
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopLink: 'https://shopee.co.th/inactive',
          country: 'Thailand',
          cashbackRate: 0.01,
          trackingLink: 'https://invl.me/inactive',
        },
        {
          _id: shopOid(903),
          source: 'other_source',
          shopId: 9003,
          active: true,
          shopName: 'Other Source Shop',
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopLink: 'https://shopee.co.th/other',
          country: 'Thailand',
          cashbackRate: 0.01,
          trackingLink: 'https://invl.me/other',
        },
      ] as never);
      for (const extraShop of [
        {
          _id: shopOid(904),
          source: INVOLVE_SHOP_SOURCE,
          active: true,
          shopName: 'No ShopId Active',
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopLink: 'https://shopee.co.th/no-id',
          country: 'Thailand',
          cashbackRate: 0.01,
          trackingLink: 'https://invl.me/no-id',
        },
        {
          _id: shopOid(905),
          source: INVOLVE_SHOP_SOURCE,
          shopId: 9004,
          shopName: 'Missing Active Shop',
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopLink: 'https://shopee.co.th/no-active',
          country: 'Thailand',
          cashbackRate: 0.01,
          trackingLink: 'https://invl.me/no-active',
        },
        // Active, absent from the feed, and with NO `source`. The sweep's
        // `source` equality leaves it active on MongoDB. A sweep that also
        // takes a source-less row deactivates it: soft_deleted goes 2 to 3.
        {
          _id: shopOid(907),
          shopId: 9005,
          active: true,
          shopName: 'No Source Active Shop',
          marketplace: INVOLVE_SHOP_MARKETPLACE,
          shopLink: 'https://shopee.co.th/no-source',
          country: 'Thailand',
          cashbackRate: 0.01,
          trackingLink: 'https://invl.me/no-source',
        },
      ]) {
        await shops.collection.insertOne(extraShop as never);
      }
      // Same M5 decoy for campaigns: stored before banner 55 so a source-less
      // upsert updates this row instead of 800.
      await campaigns.collection.insertOne({
        _id: shopOid(806),
        source: 'other_source',
        campaignBannerId: 55,
        active: false,
        country: 'Thailand',
        trackingLink: 'https://invl.me/other-55',
        voucherCode: 'OTHER55',
      } as never);
      // The campaign twin of shop 899: banner 55 with NO `source`, stored
      // before 800 and sorting before it by `_id`. MongoDB updates 800; an
      // upsert key that also takes a source-less row updates this one.
      await campaigns.collection.insertOne({
        _id: shopOid(799),
        campaignBannerId: 55,
        active: false,
        country: 'Thailand',
        trackingLink: 'https://invl.me/no-source-55',
        voucherCode: 'NOSOURCE55',
      } as never);
      await campaigns.collection.insertMany([
        {
          _id: shopOid(800),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 55,
          active: false,
          country: 'Thailand',
          trackingLink: 'https://invl.me/old-55',
          voucherCode: 'OLD55',
        },
        {
          _id: shopOid(801),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 8001,
          active: true,
          country: 'Thailand',
          trackingLink: 'https://invl.me/old-deal',
          voucherCode: 'OLD',
        },
        {
          _id: shopOid(802),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 8002,
          active: false,
          country: 'Thailand',
          trackingLink: 'https://invl.me/inactive-deal',
          voucherCode: 'INACTIVE',
        },
        {
          _id: shopOid(803),
          source: 'other_source',
          campaignBannerId: 8003,
          active: true,
          country: 'Thailand',
          trackingLink: 'https://invl.me/other-deal',
          voucherCode: 'OTHER',
        },
      ] as never);
      for (const extraCampaign of [
        {
          _id: shopOid(804),
          source: INVOLVE_CAMPAIGN_SOURCE,
          active: true,
          country: 'Thailand',
          trackingLink: 'https://invl.me/no-banner-id',
          voucherCode: 'NOBANNERID',
        },
        {
          _id: shopOid(805),
          source: INVOLVE_CAMPAIGN_SOURCE,
          campaignBannerId: 8004,
          country: 'Thailand',
          trackingLink: 'https://invl.me/no-active-deal',
          voucherCode: 'NOACTIVE',
        },
        // The campaign twin of shop 907: active, absent from the feed, and
        // with NO `source`. MongoDB's sweep leaves it active.
        {
          _id: shopOid(807),
          campaignBannerId: 8005,
          active: true,
          country: 'Thailand',
          trackingLink: 'https://invl.me/no-source-deal',
          voucherCode: 'NOSOURCE',
        },
      ]) {
        await campaigns.collection.insertOne(extraCampaign as never);
      }
    }

    // The shop offer lookup filters `countries` by the feed row's country. A
    // regex never matches a missing field, so MongoDB passes this offer by
    // and links the shops to OFFER_PARENT. A lookup that reads "no countries"
    // as "any country" links them to this offer and changes every synced
    // row's offerId. Each shop sync step stores it before OFFER_PARENT.
    async function seedOfferWithoutCountries() {
      await offers.collection.insertOne({
        _id: OFFER_NO_COUNTRIES,
        offer_name: 'Shopee Thailand',
      } as never);
    }

    async function routeAnswer(path: string) {
      const res = await request(httpServer()).get(path);
      return { status: res.status, body: res.body };
    }

    async function adminPostAnswer(path: string, role: string = 'superadmin') {
      const res = await request(httpServer())
        .post(path)
        .set('x-test-admin-role', role);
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
      campaigns = model(
        connection,
        InvolveCampaign.name,
        InvolveCampaignSchema,
      );
      offers = model(connection, Offer.name, OfferSchema);
      feeRates = model(connection, FeeRate.name, FeeRateSchema);
      for (const target of [shops, campaigns, offers, feeRates]) {
        await target.createCollection();
      }
      shopRowsTracker = baseShopRows();
      campaignRowsTracker = baseCampaignRows();
      explore = buildExplore();
      exploreNoFee = buildExplore(NO_FEE_MODEL);
      sync = buildSync();
      scheduler = new CommissionsXtraScheduler(sync);

      const moduleRef = await Test.createTestingModule({
        controllers: [ExploreController, CommissionsXtraSyncController],
        providers: [
          { provide: ExploreService, useValue: explore },
          { provide: CommissionsXtraSyncService, useValue: sync },
          RolesGuard,
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue({
          canActivate(context: {
            switchToHttp: () => {
              getRequest: () => {
                headers?: Record<string, unknown>;
                user?: unknown;
              };
            };
          }) {
            const req = context.switchToHttp().getRequest();
            const roleHeader = req.headers?.['x-test-admin-role'];
            req.user = {
              role: typeof roleHeader === 'string' ? roleHeader : 'superadmin',
            };
            return true;
          },
        })
        .overrideGuard(RateLimitGuard)
        .useValue({ canActivate: () => true })
        .compile();
      const app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.init();
      httpServer = () => app.getHttpServer();
    });

    beforeEach(() => {
      pinObjectId();
      partnerMode = 'shopeextra';
      pagedRetryAttempt = 0;
      analyticsFailOnce = false;
      delete process.env.INVOLVE_XTRA_MARKETS;
      delete process.env.CRON_ENABLED;
    });

    afterEach(() => {
      const failed = failures.splice(0);
      if (failed.length > 0) {
        throw new Error(
          `${failed.length} recorded step(s) failed:\n\n${failed.join('\n\n')}`,
        );
      }
    });

    afterAll(async () => {
      for (const key of Object.keys(process.env)) {
        if (!Object.prototype.hasOwnProperty.call(OLD_ENV, key)) {
          delete process.env[key];
        }
      }
      for (const [key, value] of Object.entries(OLD_ENV)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      postSpy?.mockRestore();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
    });

    async function caught(run: () => Promise<unknown>) {
      try {
        const value = await run();
        return { ok: true, value: value === undefined ? null : value };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }

    async function runStep(
      filter: ((name: string) => boolean) | undefined,
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
      env?: Record<string, string | null>,
    ) {
      if (filter && !filter(name)) return;
      await replayStep(name, call, run, prepare, env);
    }

    async function recordAllSteps(filter?: (name: string) => boolean) {
      await runStep(
        filter,
        '01-list-shops-default',
        { method: 'listShops', limit: 20 },
        () => explore.listShops({ limit: 20, page: 1 }, NOW),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '02-list-shops-search-and-floor',
        {
          method: 'listShops',
          filters: 'search+cashbackMin+shopType',
          sort: 'lowest_cashback',
          limit: 1,
        },
        () =>
          explore.listShops(
            {
              search: 'Alpha',
              cashbackMin: 0.01,
              shopType: 'mall',
              sort: 'lowest_cashback',
              page: 1,
              limit: 1,
            },
            NOW,
          ),
        async () => {
          await seedExploreWorld();
          // One page of one row. The winner changes if lowest_cashback's
          // ascending sort flips, if shopType is dropped, or if the floor is
          // dropped. Recorded Alpha is 0.02 mall; these three sit under it.
          await shops.collection.insertMany([
            {
              ...SHOP_LIVE,
              _id: shopOid(401),
              shopId: 9101,
              shopName: 'Alpha Budget',
              shopType: 'mall',
              cashbackRate: 0.016,
            },
            {
              ...SHOP_LIVE,
              _id: shopOid(402),
              shopId: 9102,
              shopName: 'Alpha Preferred',
              shopType: 'preferred',
              cashbackRate: 0.014,
            },
            {
              ...SHOP_LIVE,
              _id: shopOid(403),
              shopId: 9103,
              shopName: 'Alpha Tiny',
              shopType: 'mall',
              cashbackRate: 0.005,
            },
          ] as never);
          for (const typeDecoy of [
            withoutField(
              {
                ...SHOP_LIVE,
                _id: shopOid(404),
                shopId: 9104,
                shopName: 'Alpha Missing Type',
                cashbackRate: 0.015,
              },
              'shopType',
            ),
            {
              ...SHOP_LIVE,
              _id: shopOid(406),
              shopId: 9106,
              shopName: 'Alpha Null Type',
              shopType: null,
              cashbackRate: 0.0145,
            },
          ]) {
            await shops.collection.insertOne(typeDecoy as never);
          }
        },
      );
      await runStep(
        filter,
        '14-list-shops-latest',
        { method: 'listShops', sort: 'latest', limit: 2 },
        () =>
          explore.listShops(
            { search: 'Clock', sort: 'latest', page: 1, limit: 2 },
            NOW,
          ),
        async () => {
          await seedExploreWorld();
          // `latest` keeps query order. Two syncedAt values make a direction
          // flip reverse the answer; equal rates so the member-rate reorder
          // (which latest skips) cannot hide it.
          await shops.collection.insertMany([
            {
              ...SHOP_LIVE,
              _id: shopOid(501),
              shopId: 9301,
              shopName: 'Clock Older',
              cashbackRate: 0.02,
              syncedAt: new Date('2026-11-14T00:00:00.000Z'),
            },
            {
              ...SHOP_LIVE,
              _id: shopOid(502),
              shopId: 9302,
              shopName: 'Clock Newer',
              cashbackRate: 0.02,
              syncedAt: new Date('2026-11-16T00:00:00.000Z'),
            },
          ] as never);
        },
      );
      await runStep(
        filter,
        '15-list-shops-country-fallback',
        { method: 'listShops', country: 'ZZ' },
        () => explore.listShops({ country: 'ZZ', limit: 5, page: 1 }, NOW),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '03-list-shops-platform-offer',
        { method: 'listShops', platformOfferId: true },
        () =>
          explore.listShops(
            { platformOfferId: OFFER_PLATFORM.toHexString() },
            NOW,
          ),
        async () => {
          await seedExploreWorld();
          for (const offerDecoy of [
            withoutField(
              {
                ...SHOP_LIVE,
                _id: shopOid(405),
                shopId: 9105,
                shopName: 'Platform Missing Offer',
              },
              'offerId',
            ),
            {
              ...SHOP_LIVE,
              _id: shopOid(407),
              shopId: 9107,
              shopName: 'Platform Null Offer',
              offerId: null,
            },
          ]) {
            await shops.collection.insertOne(offerDecoy as never);
          }
        },
      );
      await runStep(
        filter,
        '04-list-shops-exact-shop-id',
        { method: 'listShops', shopId: 2422275 },
        () => explore.listShops({ shopId: 2422275 }, NOW),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '13-list-shops-page-two',
        { method: 'listShops', page: 2, limit: 20 },
        () => explore.listShops({ limit: 20, page: 2 }, NOW),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '05-list-deals-default',
        { method: 'listDeals' },
        () => explore.listDeals({}, NOW),
        async () => {
          await seedExploreWorld();
          // A second live TH voucher that ends sooner, still inside the window
          // (the clock is 2026-11-15). dateEnd descending puts December ahead
          // of 20 November; flipping that sort reverses the answer.
          await campaigns.collection.insertOne({
            ...CAMPAIGN_TH,
            _id: shopOid(15),
            campaignBannerId: 906,
            campaignName: 'TH Voucher Sooner',
            voucherCode: 'THSOON',
            dateEnd: new Date('2026-11-20T00:00:00.000Z'),
          } as never);
        },
      );
      await runStep(
        filter,
        '06-list-deals-vn',
        { method: 'listDeals', country: 'VN', category: 'fashion' },
        () => explore.listDeals({ country: 'VN', category: 'fashion' }, NOW),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '16-list-deals-platform-offer',
        { method: 'listDeals', platformOfferId: true },
        () =>
          explore.listDeals(
            { platformOfferId: OFFER_PLATFORM.toHexString() },
            NOW,
          ),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '07-list-deals-unknown-market',
        { method: 'listDeals', country: 'SG' },
        () => explore.listDeals({ country: 'SG', page: 2, limit: 5 }, NOW),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '08-list-shops-by-ids',
        { method: 'listShopsByIds' },
        () =>
          explore.listShopsByIds(
            [2205, 2001, 9911, 9912, 9914, 9915, 9916, 9999],
            'Thailand',
            NOW,
          ),
        async () => {
          await seedExploreWorld();
          // Duplicate shopId 2205 after shopOid(205): first-wins keeps Listed Shop 6,
          // while last-wins returns Listed Shop 6 Duplicate.
          await shops.collection.insertOne({
            ...SHOP_LIVE,
            _id: shopOid(299),
            shopId: 2205,
            shopName: 'Listed Shop 6 Duplicate',
            cashbackRate: 0.019,
          } as never);
        },
      );
      await runStep(
        filter,
        '09-list-shops-by-ids-empty',
        { method: 'listShopsByIds', shopIds: [] },
        () => explore.listShopsByIds([], undefined, NOW),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '10-find-shop-coverage-hit',
        { method: 'findShopCoverage', shopId: 2422275 },
        () => explore.findShopCoverage(2422275, NOW),
        async () => {
          await seedExploreWorld();
          // Same shop id, lower rate. limit 1 plus cashbackRate descending
          // keeps the open-ended row ahead of Coverage Shop, while flipping
          // the sort returns Coverage Shop Low.
          await shops.collection.insertOne({
            ...SHOP_COVERAGE,
            _id: shopOid(399),
            shopName: 'Coverage Shop Low',
            cashbackRate: 0.01,
          } as never);
          for (const extraCoverage of [
            {
              ...SHOP_COVERAGE,
              _id: shopOid(398),
              shopName: 'Coverage Shop Open Null',
              cashbackRate: 0.05,
              periodEnd: null,
            },
            withoutField(
              {
                ...SHOP_COVERAGE,
                _id: shopOid(397),
                shopName: 'Coverage Shop Open Missing',
                cashbackRate: 0.04,
              },
              'periodEnd',
            ),
            withoutField(
              {
                ...SHOP_COVERAGE,
                _id: shopOid(394),
                shopName: 'Coverage Shop Missing Active',
                cashbackRate: 0.09,
              },
              'active',
            ),
            withoutField(
              {
                ...SHOP_COVERAGE,
                _id: shopOid(395),
                shopName: 'Coverage Shop Missing Source',
                cashbackRate: 0.09,
              },
              'source',
            ),
            withoutField(
              {
                ...SHOP_COVERAGE,
                _id: shopOid(396),
                shopName: 'Coverage Shop Missing Marketplace',
                cashbackRate: 0.09,
              },
              'marketplace',
            ),
          ]) {
            await shops.collection.insertOne(extraCoverage as never);
          }
        },
      );
      await runStep(
        filter,
        '19-find-shop-coverage-open-missing',
        { method: 'findShopCoverage', shopId: 2422276 },
        () => explore.findShopCoverage(2422276, NOW),
        async () => {
          await seedExploreWorld();
          // The coverage read takes one row. In step 10 the `periodEnd: null`
          // row is that row, so the row with no `periodEnd` under it is never
          // the answer. Here the row with no `periodEnd` is the highest of
          // its shop id: a read that drops it answers the null row, and a
          // read that drops both answers the dated row.
          for (const openCoverage of [
            { ...SHOP_COVERAGE_TWO, _id: shopOid(381) },
            {
              ...SHOP_COVERAGE_TWO,
              _id: shopOid(382),
              shopName: 'Coverage Two Open Null',
              cashbackRate: 0.05,
              periodEnd: null,
            },
            withoutField(
              {
                ...SHOP_COVERAGE_TWO,
                _id: shopOid(383),
                shopName: 'Coverage Two Open Missing',
                cashbackRate: 0.06,
              },
              'periodEnd',
            ),
          ]) {
            await shops.collection.insertOne(openCoverage as never);
          }
        },
      );
      await runStep(
        filter,
        '11-find-shop-coverage-miss',
        { method: 'findShopCoverage', shopId: 1 },
        () => explore.findShopCoverage(1, NOW),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '12-member-rate-without-fee-model',
        { method: 'memberRateFeePercent', feeModel: 'absent' },
        () => exploreNoFee.memberRateFeePercent(),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '17-member-rate-empty-feerates',
        { method: 'memberRateFeePercent', feeRow: 'empty' },
        () => explore.memberRateFeePercent(),
        async () => {
          await feeRates.collection.deleteMany({});
        },
      );
      await runStep(
        filter,
        '18-member-rate-missing-system',
        { method: 'memberRateFeePercent', feeRow: 'missing-system' },
        () => explore.memberRateFeePercent(),
        async () => {
          await feeRates.collection.deleteMany({});
          await feeRates.collection.insertOne({
            _id: shopOid(701),
            label: 'legacy',
          } as never);
        },
      );
      await runStep(
        filter,
        '20-sync-shopee-xtra',
        { method: 'syncShopeeXtra' },
        () => sync.syncShopeeXtra(),
        async () => {
          await seedSyncBaseline();
          await offers.collection.insertOne({
            _id: OFFER_VN,
            offer_name: 'Shopee Thailand',
            countries: 'Vietnam',
          } as never);
          await seedOfferWithoutCountries();
          await offers.collection.insertOne({
            _id: OFFER_PARENT,
            offer_name: 'Shopee Thailand',
            countries: 'Thailand',
          } as never);
        },
      );
      await runStep(
        filter,
        '21-sync-shopee-empty-guard',
        { method: 'syncShopeeXtra', emptyFeed: true },
        () => sync.syncShopeeXtra(),
        async () => {
          await seedSyncBaseline();
          partnerMode = 'empty-shops';
        },
      );
      await runStep(
        filter,
        '24-sync-shopee-partner-error',
        { method: 'syncShopeeXtra', partnerError: true },
        () => caught(() => sync.syncShopeeXtra()),
        async () => {
          await seedSyncBaseline();
          partnerMode = 'error';
          await offers.collection.insertOne({
            _id: OFFER_PARENT,
            offer_name: 'Shopee Thailand',
            countries: 'Thailand',
          } as never);
        },
      );
      await runStep(
        filter,
        '25-sync-shopee-pages-retry-and-unknown-market',
        {
          method: 'syncShopeeXtra',
          markets: 'XX, ,TH',
          pagedRetry: true,
          analyticsError: true,
        },
        () => sync.syncShopeeXtra(),
        async () => {
          await seedSyncBaseline();
          partnerMode = 'paged-retry';
          analyticsFailOnce = true;
          await seedOfferWithoutCountries();
          await offers.collection.insertOne({
            _id: OFFER_PARENT,
            offer_name: 'Shopee Thailand',
            countries: 'Thailand',
          } as never);
        },
        { INVOLVE_XTRA_MARKETS: 'XX, ,TH' },
      );
      await runStep(
        filter,
        '22-sync-campaigns-th-vn',
        { method: 'syncCampaigns', markets: 'TH,VN', mixedRows: true },
        () => sync.syncCampaigns(),
        async () => {
          await seedSyncBaseline();
          partnerMode = 'campaigns-mixed';
          await offers.collection.insertMany([
            {
              _id: OFFER_DISPLAY,
              offer_name: 'Shopee TH Canonical',
              offer_name_display: 'Shopee Thailand',
              countries: 'Vietnam',
            },
            {
              _id: OFFER_NULL_NAME,
              offer_name: null,
              offer_name_display: null,
            },
          ] as never);
        },
        { INVOLVE_XTRA_MARKETS: 'TH,VN' },
      );
      await runStep(
        filter,
        '23-sync-campaigns-empty-guard',
        { method: 'syncCampaigns', emptyFeed: true },
        () => sync.syncCampaigns(),
        async () => {
          await seedSyncBaseline();
          partnerMode = 'empty-campaigns';
        },
      );
      await runStep(
        filter,
        '30-scheduler-cron-disabled-shops',
        { method: 'nightlyShopeeXtra', CRON_ENABLED: 'false' },
        () => scheduler.nightlyShopeeXtra(),
        seedSyncBaseline,
        { CRON_ENABLED: 'false' },
      );
      await runStep(
        filter,
        '31-scheduler-cron-disabled-campaigns',
        { method: 'dailyCampaigns', CRON_ENABLED: 'false' },
        () => scheduler.dailyCampaigns(),
        seedSyncBaseline,
        { CRON_ENABLED: 'false' },
      );
      await runStep(
        filter,
        '32-scheduler-cron-enabled-shops',
        { method: 'nightlyShopeeXtra', CRON_ENABLED: 'unset' },
        () => scheduler.nightlyShopeeXtra(),
        async () => {
          await seedSyncBaseline();
          await seedOfferWithoutCountries();
          await offers.collection.insertOne({
            _id: OFFER_PARENT,
            offer_name: 'Shopee Thailand',
            countries: 'Thailand',
          } as never);
        },
        { CRON_ENABLED: null },
      );
      await runStep(
        filter,
        '33-scheduler-cron-enabled-campaigns',
        { method: 'dailyCampaigns', CRON_ENABLED: 'unset' },
        () => scheduler.dailyCampaigns(),
        seedSyncBaseline,
        { CRON_ENABLED: null },
      );
      await runStep(
        filter,
        '34-scheduler-cron-nightly-error',
        {
          method: 'nightlyShopeeXtra',
          CRON_ENABLED: 'unset',
          partnerError: true,
        },
        () => scheduler.nightlyShopeeXtra(),
        async () => {
          await seedSyncBaseline();
          partnerMode = 'error';
        },
        { CRON_ENABLED: null },
      );
      await runStep(
        filter,
        '35-scheduler-cron-daily-error',
        { method: 'dailyCampaigns', CRON_ENABLED: 'unset', partnerError: true },
        () => scheduler.dailyCampaigns(),
        async () => {
          await seedSyncBaseline();
          partnerMode = 'error';
        },
        { CRON_ENABLED: null },
      );
      await runStep(
        filter,
        '40-get-explore-shops',
        { method: 'GET', path: '/explore/shops?limit=5' },
        () => routeAnswer('/explore/shops?limit=5'),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '41-get-explore-deals',
        { method: 'GET', path: '/explore/deals?country=VN&limit=5' },
        () => routeAnswer('/explore/deals?country=VN&limit=5'),
        seedExploreWorld,
      );
      await runStep(
        filter,
        '50-admin-sync-shops',
        { method: 'POST', path: '/admin/involve-xtra/sync-shops' },
        () => adminPostAnswer('/admin/involve-xtra/sync-shops', 'superadmin'),
        async () => {
          await seedSyncBaseline();
          await seedOfferWithoutCountries();
          await offers.collection.insertOne({
            _id: OFFER_PARENT,
            offer_name: 'Shopee Thailand',
            countries: 'Thailand',
          } as never);
        },
      );
      await runStep(
        filter,
        '51-admin-sync-campaigns',
        { method: 'POST', path: '/admin/involve-xtra/sync-campaigns' },
        () =>
          adminPostAnswer('/admin/involve-xtra/sync-campaigns', 'superadmin'),
        seedSyncBaseline,
      );
      await runStep(
        filter,
        '52-admin-sync-shops-forbidden',
        {
          method: 'POST',
          path: '/admin/involve-xtra/sync-shops',
          role: 'admin',
        },
        () => adminPostAnswer('/admin/involve-xtra/sync-shops', 'admin'),
        seedSyncBaseline,
      );
    }

    const STEP_NAMES = [
      '01-list-shops-default',
      '02-list-shops-search-and-floor',
      '14-list-shops-latest',
      '15-list-shops-country-fallback',
      '03-list-shops-platform-offer',
      '04-list-shops-exact-shop-id',
      '13-list-shops-page-two',
      '05-list-deals-default',
      '06-list-deals-vn',
      '16-list-deals-platform-offer',
      '07-list-deals-unknown-market',
      '08-list-shops-by-ids',
      '09-list-shops-by-ids-empty',
      '10-find-shop-coverage-hit',
      '19-find-shop-coverage-open-missing',
      '11-find-shop-coverage-miss',
      '12-member-rate-without-fee-model',
      '17-member-rate-empty-feerates',
      '18-member-rate-missing-system',
      '20-sync-shopee-xtra',
      '21-sync-shopee-empty-guard',
      '24-sync-shopee-partner-error',
      '25-sync-shopee-pages-retry-and-unknown-market',
      '22-sync-campaigns-th-vn',
      '23-sync-campaigns-empty-guard',
      '30-scheduler-cron-disabled-shops',
      '31-scheduler-cron-disabled-campaigns',
      '32-scheduler-cron-enabled-shops',
      '33-scheduler-cron-enabled-campaigns',
      '34-scheduler-cron-nightly-error',
      '35-scheduler-cron-daily-error',
      '40-get-explore-shops',
      '41-get-explore-deals',
      '50-admin-sync-shops',
      '51-admin-sync-campaigns',
      '52-admin-sync-shops-forbidden',
    ] as const;

    it('records every entry point', async () => {
      await recordAllSteps();
      const orphans = replayHarness.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    it.each([...STEP_NAMES])('replays %s alone', async (only) => {
      await recordAllSteps((name) => name === only);
    });

    it('uses each step number once', () => {
      const numbers = STEP_NAMES.map((name) => parseInt(name, 10));
      expect(new Set(numbers).size).toBe(numbers.length);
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

/**
 * The MongoDB driver stores `sort` as a `Map`. `Object.entries` on a `Map`
 * is empty, so `summarizeMongoCommand` would record `{}` unless Maps are
 * expanded to plain objects first.
 */
function mapsToObjects(value: unknown): unknown {
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) out[String(key)] = mapsToObjects(inner);
    return out;
  }
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    typeof value !== 'object' ||
    value === null ||
    ArrayBuffer.isView(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(mapsToObjects);
  if ((value as { _bsontype?: string })._bsontype) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = mapsToObjects(inner);
  }
  return out;
}

function watchedCommands(
  connection: () => Connection,
  collections: readonly string[],
  isPaused: () => boolean,
) {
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
        if (isPaused()) return;
        const command = mapsToObjects(event.command) as Record<string, unknown>;
        for (const row of summarizeMongoCommand(event.commandName, command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection !== 'string' || !names.has(collection))
            continue;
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

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function canonicalizeRowChanges(changes: unknown): unknown {
  if (!Array.isArray(changes)) return changes;
  const normalized = changes.map((entry) => {
    const item = entry as { op?: string; row?: unknown };
    return {
      op: item.op,
      row: sortKeysDeep(item.row),
    };
  });
  normalized.sort((a, b) => {
    const left = JSON.stringify(a);
    const right = JSON.stringify(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return normalized;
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
