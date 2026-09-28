import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  type INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose from 'mongoose';
import request from 'supertest';
import type { Model } from 'mongoose';
import {
  findForbiddenEngagementFields,
  parseIso2,
  type FlashSaleCurrentResponse,
} from '@gogocash/contracts';

import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../src/admin/activity/schemas/admin-activity-event.schema';
import { AdminActivityService } from '../src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../src/admin/jwt-auth-admin.guard';
import { RolesGuard } from '../src/admin/roles.guard';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_WEB_SESSION_CHANNEL,
} from '../src/admin/session/admin-session.service';
import { USER_ADMIN_COLLECTION } from '../src/admin/user-admin/schemas/user-admin.schema';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../src/admin/scope/admin-geo-scope';
import { Brand, BrandSchema } from '../src/brand/schemas/brand.schema';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import type { CountriesService } from '../src/countries/countries.service';
import { FlashSaleCampaignDto } from '../src/flash-sale/dto/flash-sale-campaign.dto';
import { FlashSaleAdminController } from '../src/flash-sale/flash-sale-admin.controller';
import { FlashSaleAdminService } from '../src/flash-sale/flash-sale-admin.service';
import { FlashSaleController } from '../src/flash-sale/flash-sale.controller';
import { FlashSaleService } from '../src/flash-sale/flash-sale.service';
import {
  FlashSaleCampaignRecord,
  FlashSaleCampaignRecordSchema,
} from '../src/flash-sale/schemas/flash-sale-campaign.schema';
import {
  FlashSaleMarketLock,
  FlashSaleMarketLockSchema,
} from '../src/flash-sale/schemas/flash-sale-market-lock.schema';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from '../src/involve-xtra/schemas/involve-campaign.schema';
import { HomeFeedService } from '../src/offer/home-feed.service';
import { Coupon, CouponSchema } from '../src/offer/schemas/coupon.schema';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { resolveOfferCashbackLabel } from '../src/offer/top-brand.contract';

import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * Stress suite for the Flash Sale API (plan D10) against a REAL replica set:
 * the real `FlashSaleService` / `FlashSaleAdminService`, real transactions,
 * the real per-market lock row and the real indexes. A mock cannot prove that
 * 50 concurrent admin saves serialise, that a thrown audit write rolls the
 * campaign back, or that the public read's hot query uses an index.
 *
 * Runs only when MONGO_URI is a loopback URI (describe.skip otherwise, so CI
 * stays green), in a per-run database dropped afterwards (local-mongo-e2e.ts):
 *   MONGO_URI='mongodb://127.0.0.1:27017/<db>?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- flash-sale-stress
 * Every collection is suffixed with this run's id and dropped in afterAll.
 */
const suite = describeLocalMongo;

const RUN = Date.now();
/** Index builds on a fresh database can be slow on a loaded machine. */
const SETUP_TIMEOUT_MS = 120_000;
const HOUR = 3_600_000;
const ON = { FLASH_SALE_ENABLED: '1', HOME_FEED_ENABLED: '1' };
const ACTOR = { id: `e2e-admin-${RUN}`, label: 'E2E Admin' };
const REGISTERED = ['TH', 'VN', 'PH', 'MY', 'ID', 'SG', 'LA', 'KH', 'MM'];
/**
 * Wall-clock budget for one read over the 1000+ document fixtures. The
 * explain() assertions are the deterministic index guard; this catches an
 * order-of-magnitude regression while tolerating a loaded CI or dev machine
 * (a healthy run takes tens of milliseconds).
 */
const TIME_BUDGET_MS = 1500;

/** Bangkok midnight 2026-10-01 is 2026-09-30T17:00:00Z. */
const BKK_MIDNIGHT_ISO = '2026-10-01T00:00:00+07:00';
const BKK_MIDNIGHT = Date.parse('2026-09-30T17:00:00.000Z');
const BEFORE_EVERYTHING = new Date('2026-09-01T00:00:00.000Z');

const oid = () => new mongoose.Types.ObjectId();
const at = (ms: number) => new Date(ms);

let offerSeq = 10_000;

function offerDoc(market: string, overrides: Record<string, unknown> = {}) {
  offerSeq += 1;
  return {
    _id: oid(),
    source: 'involve',
    offer_id: offerSeq,
    merchant_id: offerSeq,
    offer_name: `Brand ${offerSeq}`,
    offer_name_display: `Brand ${offerSeq}`,
    status: 'approved',
    disabled: false,
    is_global: false,
    countries_iso: [market],
    commission_store: '5%',
    commissions: [],
    tracking_link: 'https://invol.co/secret-tracking',
    competitor_rates: [{ name: 'rival', rate: '9%' }],
    logo: 'https://media.gogocash.co/offers/logo.webp',
    ...overrides,
  };
}

function couponDoc(
  offerId: mongoose.Types.ObjectId,
  overrides: Record<string, unknown> = {},
) {
  return {
    _id: oid(),
    name: '฿50 off orders over ฿500 🎉',
    offer_id: offerId,
    code: 'SECRET-VOUCHER',
    code_enabled: true,
    link: 'https://merchant.example/landing',
    start_date: '2026-09-01',
    end_date: '2030-12-31',
    discount: 50,
    discount_type: 'cash',
    discount_currency: 'THB',
    unlimited_amount_enabled: true,
    disabled: false,
    ...overrides,
  };
}

function statusOf(error: unknown): number | string {
  if (error instanceof HttpException) return error.getStatus();
  return error instanceof Error ? `${error.name}: ${error.message}` : 'unknown';
}

/** Every stage name in an explain plan tree. */
function planStages(plan: unknown): string[] {
  const stages: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.stage === 'string') stages.push(record.stage);
    for (const key of ['inputStage', 'queryPlan']) walk(record[key]);
    for (const key of ['inputStages']) {
      if (Array.isArray(record[key])) (record[key] as unknown[]).forEach(walk);
    }
  };
  walk(plan);
  return stages;
}

function winningStages(explain: Record<string, any>): string[] {
  return planStages(explain.queryPlanner?.winningPlan);
}

suite('flash sale — real Mongo stress', () => {
  let connection: mongoose.Connection;
  let campaignModel: Model<FlashSaleCampaignRecord>;
  let lockModel: Model<FlashSaleMarketLock>;
  let offerModel: Model<Offer>;
  let couponModel: Model<Coupon>;
  let brandModel: Model<Brand>;
  let dealModel: Model<InvolveCampaign>;
  let activityModel: Model<AdminActivityEvent>;
  let activity: AdminActivityService;
  let countries: CountriesService;

  const newPublic = () =>
    new FlashSaleService(campaignModel, couponModel, offerModel, brandModel);
  const newAdmin = (
    publicService = newPublic(),
    activityService: AdminActivityService = activity,
  ) =>
    new FlashSaleAdminService(
      campaignModel,
      couponModel,
      offerModel,
      lockModel,
      connection,
      activityService,
      countries,
      publicService,
    );

  function body(overrides: Record<string, unknown> = {}) {
    return {
      market: 'TH',
      title: 'Midnight Flash Sale',
      subtitle: null,
      startsAt: BKK_MIDNIGHT_ISO,
      endsAt: '2026-10-01T03:00:00+07:00',
      enabled: true,
      items: [],
      ...overrides,
    } as unknown as FlashSaleCampaignDto;
  }

  beforeAll(async () => {
    connection = await mongoose
      // autoIndex off: only the collections whose plans this suite asserts
      // get their production indexes (below), which keeps setup light.
      .createConnection(perRunDatabaseUri('flash_sale'), { autoIndex: false })
      .asPromise();
    campaignModel = connection.model(
      FlashSaleCampaignRecord.name,
      FlashSaleCampaignRecordSchema,
      `flash_sale_campaigns_e2e_${RUN}`,
    );
    lockModel = connection.model(
      FlashSaleMarketLock.name,
      FlashSaleMarketLockSchema,
      `flash_sale_market_locks_e2e_${RUN}`,
    );
    offerModel = connection.model(
      Offer.name,
      OfferSchema,
      `offers_flash_e2e_${RUN}`,
    );
    couponModel = connection.model(
      Coupon.name,
      CouponSchema,
      `coupons_flash_e2e_${RUN}`,
    );
    brandModel = connection.model(
      Brand.name,
      BrandSchema,
      `brands_flash_e2e_${RUN}`,
    );
    dealModel = connection.model(
      InvolveCampaign.name,
      InvolveCampaignSchema,
      `involve_campaigns_flash_e2e_${RUN}`,
    );
    activityModel = connection.model(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
      `admin_activity_events_flash_e2e_${RUN}`,
    );
    // Collections exist before any transaction touches them; the campaign
    // collection carries its production index for the explain() checks.
    for (const model of [
      campaignModel,
      lockModel,
      offerModel,
      couponModel,
      brandModel,
      dealModel,
      activityModel,
    ] as Model<any>[]) {
      await model.createCollection();
    }
    await campaignModel.createIndexes();
    activity = new AdminActivityService(activityModel);
    countries = {
      assertRegistered: async (value: string) => {
        const code = parseIso2(value);
        if (!code || !REGISTERED.includes(code)) {
          throw new BadRequestException('Unknown market.');
        }
        return code;
      },
    } as unknown as CountriesService;
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    if (!connection) return;
    for (const model of [
      campaignModel,
      lockModel,
      offerModel,
      couponModel,
      brandModel,
      dealModel,
      activityModel,
    ] as Model<any>[]) {
      await model?.collection.drop().catch(() => undefined);
    }
    await dropPerRunDatabase(connection);
    await connection.close();
  }, SETUP_TIMEOUT_MS);

  async function seedOffers(docs: Record<string, unknown>[]) {
    await offerModel.collection.insertMany(docs as never[]);
  }

  describe('window boundaries in Bangkok time', () => {
    const market = 'LA';
    let campaignId: string;

    beforeAll(async () => {
      const brand = offerDoc(market);
      await seedOffers([brand]);
      const saved = await newAdmin().create(
        body({
          market,
          items: [{ kind: 'offer', refId: String(brand._id) }],
        }),
        ACTOR,
        HQ_ACCESS,
        BEFORE_EVERYTHING,
      );
      campaignId = saved.id;
      expect(saved.startsAt).toBe('2026-09-30T17:00:00.000Z');
      expect(saved.endsAt).toBe('2026-09-30T20:00:00.000Z');
    }, SETUP_TIMEOUT_MS);

    const start = BKK_MIDNIGHT;
    const end = BKK_MIDNIGHT + 3 * HOUR;
    const cases: [string, number, FlashSaleCurrentResponse['status']][] = [
      ['12 h lead minus 1 ms', start - 12 * HOUR - 1, 'none'],
      ['exactly 12 h before start', start - 12 * HOUR, 'upcoming'],
      ['1 ms before Bangkok midnight', start - 1, 'upcoming'],
      ['exactly Bangkok midnight (start inclusive)', start, 'live'],
      ['1 ms before end', end - 1, 'live'],
      ['exactly end (end exclusive)', end, 'none'],
    ];

    it.each(cases)('%s -> %s', async (_label, nowMs, expected) => {
      const response = await newPublic().getCurrent('la', at(nowMs), ON);
      expect(response.status).toBe(expected);
      expect(response.serverNow).toBe(at(nowMs).toISOString());
      if (expected === 'none') {
        expect(response.campaign).toBeNull();
      } else {
        expect(response.campaign?.id).toBe(campaignId);
        if (expected === 'upcoming') {
          expect(response.campaign?.items).toBeUndefined();
        } else {
          expect(response.campaign?.items).toHaveLength(1);
        }
      }
    });

    it('a warm cache flips upcoming -> live exactly at start and live -> none exactly at end', async () => {
      const service = newPublic();
      expect((await service.getCurrent('LA', at(start - 1), ON)).status).toBe(
        'upcoming',
      );
      expect((await service.getCurrent('LA', at(start), ON)).status).toBe(
        'live',
      );
      expect((await service.getCurrent('LA', at(end - 1), ON)).status).toBe(
        'live',
      );
      expect((await service.getCurrent('LA', at(end), ON)).status).toBe('none');
    });

    it('fails closed: flag off, unknown market and a malformed country never read', async () => {
      const service = newPublic();
      const spy = jest.spyOn(campaignModel, 'findOne');
      try {
        for (const env of [{}, { FLASH_SALE_ENABLED: 'true' }]) {
          expect(await service.getCurrent('LA', at(start), env)).toEqual({
            status: 'none',
            serverNow: at(start).toISOString(),
            campaign: null,
          });
        }
        for (const country of ['Laos', 'L', '{"$gt":""}', 'LA ; drop']) {
          expect(
            (await service.getCurrent(country, at(start), ON)).status,
          ).toBe('none');
        }
        expect(spy).not.toHaveBeenCalled();
        // Another market never sees the Laos campaign.
        expect((await service.getCurrent('TH', at(start), ON)).status).toBe(
          'none',
        );
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('overlapping, expired and future campaigns', () => {
    const market = 'KH';
    const now = BKK_MIDNIGHT + 30 * 24 * HOUR;
    let items: {
      kind: 'offer';
      ref_id: mongoose.Types.ObjectId;
      position: number;
    }[];

    beforeAll(async () => {
      const brand = offerDoc(market);
      await seedOffers([brand]);
      items = [{ kind: 'offer', ref_id: brand._id, position: 0 }];
    }, SETUP_TIMEOUT_MS);

    afterEach(async () => {
      await campaignModel.deleteMany({ market });
    });

    function raw(
      title: string,
      startMs: number,
      endMs: number,
      enabled = true,
    ) {
      return {
        _id: oid(),
        market,
        title,
        subtitle: null,
        starts_at: at(startMs),
        ends_at: at(endMs),
        enabled,
        items,
        created_by: 'seed',
        updated_by: 'seed',
      };
    }

    it('serves the live campaign over expired, disabled, future and far-future ones', async () => {
      await campaignModel.collection.insertMany([
        raw('expired', now - 5 * HOUR, now - 1),
        raw('disabled live', now - 2 * HOUR, now + 2 * HOUR, false),
        raw('live', now - 1 * HOUR, now + 1 * HOUR),
        raw('upcoming', now + 3 * HOUR, now + 5 * HOUR),
        raw('far future', now + 20 * HOUR, now + 22 * HOUR),
      ] as never[]);

      const live = await newPublic().getCurrent(market, at(now), ON);
      expect(live.status).toBe('live');
      expect(live.campaign?.title).toBe('live');

      // The instant the live one ends, the next one is upcoming.
      const next = await newPublic().getCurrent(market, at(now + HOUR), ON);
      expect(next.status).toBe('upcoming');
      expect(next.campaign?.title).toBe('upcoming');
    });

    it('resolves a race-inserted overlap deterministically: earliest start, then lowest _id', async () => {
      const first = raw('B second id', now - HOUR, now + HOUR);
      const second = raw('A first id', now - HOUR, now + 2 * HOUR);
      // Same start: the lower ObjectId wins, whatever the insertion order.
      const [low, high] =
        String(first._id) < String(second._id)
          ? [first, second]
          : [second, first];
      await campaignModel.collection.insertMany([high, low] as never[]);
      for (let i = 0; i < 5; i += 1) {
        const response = await newPublic().getCurrent(market, at(now), ON);
        expect(response.campaign?.id).toBe(String(low._id));
      }
    });

    it('only an expired or only a >12 h future campaign answers none', async () => {
      await campaignModel.collection.insertMany([
        raw('expired', now - 5 * HOUR, now),
        raw('too far', now + 12 * HOUR + 1, now + 14 * HOUR),
      ] as never[]);
      expect((await newPublic().getCurrent(market, at(now), ON)).status).toBe(
        'none',
      );
    });
  });

  describe('admin concurrency and duplicate delivery', () => {
    it('50 parallel identical enabled creates: exactly one commits, 49 get 409, no 500s', async () => {
      const market = 'VN';
      const brand = offerDoc(market);
      await seedOffers([brand]);
      const admin = newAdmin();
      const results = await Promise.allSettled(
        Array.from({ length: 50 }, () =>
          admin.create(
            body({
              market,
              items: [{ kind: 'offer', refId: String(brand._id) }],
            }),
            ACTOR,
            HQ_ACCESS,
            BEFORE_EVERYTHING,
          ),
        ),
      );
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const statuses = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => statusOf(r.reason));
      expect(fulfilled).toHaveLength(1);
      expect(statuses).toEqual(Array(49).fill(409));
      expect(await campaignModel.countDocuments({ market })).toBe(1);
      expect(
        await activityModel.countDocuments({
          action: 'flash_sale.created',
          'metadata.market': market,
        }),
      ).toBe(1);
    }, 120_000);

    it('30 parallel creates of back-to-back windows all commit (half-open windows do not overlap)', async () => {
      const market = 'PH';
      const brand = offerDoc(market);
      await seedOffers([brand]);
      const admin = newAdmin();
      const base = BKK_MIDNIGHT + 60 * 24 * HOUR;
      const results = await Promise.allSettled(
        Array.from({ length: 30 }, (_, i) =>
          admin.create(
            body({
              market,
              title: `Slot ${i}`,
              startsAt: new Date(base + i * HOUR).toISOString(),
              endsAt: new Date(base + (i + 1) * HOUR).toISOString(),
              items: [{ kind: 'offer', refId: String(brand._id) }],
            }),
            ACTOR,
            HQ_ACCESS,
            BEFORE_EVERYTHING,
          ),
        ),
      );
      const failures = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => statusOf(r.reason));
      expect(failures).toEqual([]);
      expect(await campaignModel.countDocuments({ market })).toBe(30);
    }, 120_000);

    it('interleaved updates and creates never leave two enabled overlapping campaigns', async () => {
      const market = 'MY';
      const brand = offerDoc(market);
      await seedOffers([brand]);
      const admin = newAdmin();
      const base = BKK_MIDNIGHT + 90 * 24 * HOUR;
      const item = [{ kind: 'offer', refId: String(brand._id) }];
      const seeded = await Promise.all(
        [0, 10, 20].map((offsetHours, i) =>
          admin.create(
            body({
              market,
              title: `Seed ${i}`,
              startsAt: new Date(base + offsetHours * HOUR).toISOString(),
              endsAt: new Date(base + (offsetHours + 2) * HOUR).toISOString(),
              items: item,
            }),
            ACTOR,
            HQ_ACCESS,
            BEFORE_EVERYTHING,
          ),
        ),
      );
      const ops: Promise<unknown>[] = [];
      for (let i = 0; i < 40; i += 1) {
        const startH = (i * 7) % 30;
        const window = {
          startsAt: new Date(base + startH * HOUR).toISOString(),
          endsAt: new Date(base + (startH + 3) * HOUR).toISOString(),
        };
        ops.push(
          i % 2 === 0
            ? admin.update(
                seeded[i % 3].id,
                body({ market, title: `Move ${i}`, items: item, ...window }),
                ACTOR,
                HQ_ACCESS,
                BEFORE_EVERYTHING,
              )
            : admin.create(
                body({ market, title: `New ${i}`, items: item, ...window }),
                ACTOR,
                HQ_ACCESS,
                BEFORE_EVERYTHING,
              ),
        );
      }
      const results = await Promise.allSettled(ops);
      const unexpected = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => statusOf(r.reason))
        .filter((status) => status !== 409);
      expect(unexpected).toEqual([]);

      const enabled = await campaignModel
        .find({ market, enabled: true })
        .sort({ starts_at: 1 })
        .lean();
      for (let i = 1; i < enabled.length; i += 1) {
        expect(enabled[i].starts_at.getTime()).toBeGreaterThanOrEqual(
          enabled[i - 1].ends_at.getTime(),
        );
      }
    }, 120_000);
  });

  describe('update / delete races on one campaign', () => {
    it('20 parallel updates racing 5 deletes end in success, 404 or 409 only, and no orphan audit rows', async () => {
      const market = 'MY';
      const brand = offerDoc(market);
      await seedOffers([brand]);
      const admin = newAdmin();
      const base = BKK_MIDNIGHT + 150 * 24 * HOUR;
      const saved = await admin.create(
        body({
          market,
          title: 'Race target',
          startsAt: new Date(base).toISOString(),
          endsAt: new Date(base + 2 * HOUR).toISOString(),
          items: [{ kind: 'offer', refId: String(brand._id) }],
        }),
        ACTOR,
        HQ_ACCESS,
        BEFORE_EVERYTHING,
      );
      const ops = [
        ...Array.from({ length: 20 }, (_, i) =>
          admin.update(
            saved.id,
            body({
              market,
              title: `Race ${i}`,
              startsAt: new Date(base).toISOString(),
              endsAt: new Date(base + 2 * HOUR).toISOString(),
              items: [{ kind: 'offer', refId: String(brand._id) }],
            }),
            ACTOR,
            HQ_ACCESS,
            BEFORE_EVERYTHING,
          ),
        ),
        ...Array.from({ length: 5 }, () =>
          admin.remove(saved.id, ACTOR, HQ_ACCESS),
        ),
      ];
      const results = await Promise.allSettled(ops);
      const unexpected = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => statusOf(r.reason))
        .filter((status) => status !== 404 && status !== 409);
      expect(unexpected).toEqual([]);
      const deletes = results.slice(20).filter((r) => r.status === 'fulfilled');
      expect(deletes).toHaveLength(1);
      expect(await campaignModel.countDocuments({ _id: saved.id })).toBe(0);
      const updatesCommitted = results
        .slice(0, 20)
        .filter((r) => r.status === 'fulfilled').length;
      expect(
        await activityModel.countDocuments({
          entity_id: saved.id,
          action: 'flash_sale.updated',
        }),
      ).toBe(updatesCommitted);
      expect(
        await activityModel.countDocuments({
          entity_id: saved.id,
          action: 'flash_sale.deleted',
        }),
      ).toBe(1);
    }, 120_000);
  });

  describe('failure injection: the audit write throws mid-transaction', () => {
    const market = 'ID';
    let brandId: string;

    beforeAll(async () => {
      const brand = offerDoc(market);
      await seedOffers([brand]);
      brandId = String(brand._id);
    }, SETUP_TIMEOUT_MS);

    function failingActivity() {
      const failing = new AdminActivityService(activityModel);
      jest
        .spyOn(failing, 'appendRequired')
        .mockRejectedValue(new Error('audit store down'));
      return failing;
    }

    it('create: no campaign row and the market lock bump is rolled back', async () => {
      const admin = newAdmin(newPublic(), failingActivity());
      await lockModel.updateOne(
        { _id: market },
        { $setOnInsert: { rev: 0 } },
        { upsert: true },
      );
      const lockBefore = await lockModel.findById(market).lean();
      await expect(
        admin.create(
          body({ market, items: [{ kind: 'offer', refId: brandId }] }),
          ACTOR,
          HQ_ACCESS,
          BEFORE_EVERYTHING,
        ),
      ).rejects.toThrow('audit store down');
      expect(await campaignModel.countDocuments({ market })).toBe(0);
      expect((await lockModel.findById(market).lean())?.rev).toBe(
        lockBefore?.rev,
      );
    });

    it('update and delete: the stored campaign is untouched', async () => {
      const saved = await newAdmin().create(
        body({ market, items: [{ kind: 'offer', refId: brandId }] }),
        ACTOR,
        HQ_ACCESS,
        BEFORE_EVERYTHING,
      );
      const before = await campaignModel.findById(saved.id).lean();
      const broken = newAdmin(newPublic(), failingActivity());
      await expect(
        broken.update(
          saved.id,
          body({
            market,
            title: 'Should not land',
            enabled: false,
            items: [{ kind: 'offer', refId: brandId }],
          }),
          ACTOR,
          HQ_ACCESS,
          BEFORE_EVERYTHING,
        ),
      ).rejects.toThrow('audit store down');
      await expect(broken.remove(saved.id, ACTOR, HQ_ACCESS)).rejects.toThrow(
        'audit store down',
      );
      const after = await campaignModel.findById(saved.id).lean();
      expect(after?.title).toBe(before?.title);
      expect(after?.enabled).toBe(true);
      const stamp = (row: unknown) =>
        (row as { updatedAt?: Date } | null)?.updatedAt?.getTime();
      expect(stamp(after)).toBe(stamp(before));
    });
  });

  describe('validation: boundaries, malicious input and unknown fields', () => {
    const market = 'SG';
    let brandId: string;
    let otherMarketBrandId: string;
    let manualBrandId: string;
    let archivedCouponId: string;

    beforeAll(async () => {
      const brand = offerDoc(market);
      const otherMarket = offerDoc('TH');
      const manual = offerDoc(market, { source: 'manual' });
      await seedOffers([brand, otherMarket, manual]);
      const archived = couponDoc(brand._id, { archived_at: new Date() });
      await couponModel.collection.insertOne(archived as never);
      brandId = String(brand._id);
      otherMarketBrandId = String(otherMarket._id);
      manualBrandId = String(manual._id);
      archivedCouponId = String(archived._id);
    }, SETUP_TIMEOUT_MS);

    afterEach(async () => {
      await campaignModel.deleteMany({ market });
    });

    type Overrides = Record<string, unknown>;
    // Built lazily: `ValidationPipe` loads class-validator on construction.
    const viaPipe = (value: unknown) =>
      new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS).transform(value, {
        type: 'body',
        metatype: FlashSaleCampaignDto,
      });

    async function attempt(overrides: Record<string, unknown>) {
      try {
        await newAdmin().create(
          body({
            market,
            items: [{ kind: 'offer', refId: brandId }],
            ...overrides,
          }),
          ACTOR,
          HQ_ACCESS,
          BEFORE_EVERYTHING,
        );
        return 'created';
      } catch (error) {
        return statusOf(error);
      }
    }

    it.each([
      ['end before start', { endsAt: '2026-09-30T23:00:00+07:00' }, 400],
      ['end equals start', { endsAt: BKK_MIDNIGHT_ISO }, 400],
      ['59 min 59.999 s', { endsAt: '2026-10-01T00:59:59.999+07:00' }, 400],
      ['exactly 1 h', { endsAt: '2026-10-01T01:00:00+07:00' }, 'created'],
      ['exactly 48 h', { endsAt: '2026-10-03T00:00:00+07:00' }, 'created'],
      ['48 h + 1 ms', { endsAt: '2026-10-03T00:00:00.001+07:00' }, 400],
      ['no offset (local time)', { startsAt: '2026-10-01T00:00:00' }, 400],
      ['offset beyond +14:00', { startsAt: '2026-10-01T00:00:00+14:01' }, 400],
      ['impossible date', { startsAt: '2026-02-30T00:00:00+07:00' }, 400],
      ['hour 24', { startsAt: '2026-10-01T24:00:00+07:00' }, 400],
      ['unregistered market', { market: 'ZZ' }, 400],
      ['blank title', { title: '   ' }, 400],
      ['41-character title', { title: 'x'.repeat(41) }, 400],
      ['21 emoji (42 UTF-16 units)', { title: '🔥'.repeat(21) }, 400],
      ['61-character subtitle', { subtitle: 'y'.repeat(61) }, 400],
      [
        '13 items',
        {
          items: Array.from({ length: 13 }, () => ({
            kind: 'offer',
            refId: String(oid()),
          })),
        },
        400,
      ],
      [
        'duplicate item by id case',
        () => ({
          items: [
            { kind: 'offer', refId: brandId },
            { kind: 'offer', refId: brandId.toUpperCase() },
          ],
        }),
        400,
      ],
      [
        'brand from another market',
        () => ({ items: [{ kind: 'offer', refId: otherMarketBrandId }] }),
        400,
      ],
      [
        'manual brand (no shop page)',
        () => ({ items: [{ kind: 'offer', refId: manualBrandId }] }),
        400,
      ],
      [
        'archived coupon',
        () => ({ items: [{ kind: 'coupon', refId: archivedCouponId }] }),
        400,
      ],
      [
        'unknown record id',
        { items: [{ kind: 'offer', refId: String(oid()) }] },
        400,
      ],
      [
        'operator object as kind',
        () => ({ items: [{ kind: { $ne: null }, refId: brandId }] }),
        400,
      ],
      [
        'operator object as refId',
        { items: [{ kind: 'offer', refId: { $gt: '' } }] },
        400,
      ],
      [
        'enabled but already ended',
        {
          startsAt: '2026-08-01T00:00:00+07:00',
          endsAt: '2026-08-01T03:00:00+07:00',
        },
        400,
      ],
    ] as [string, Overrides | (() => Overrides), number | string][])(
      'service: %s -> %s',
      async (_label, overrides, expected) => {
        const resolved =
          typeof overrides === 'function' ? overrides() : overrides;
        expect(await attempt(resolved)).toBe(expected);
      },
    );
    it('stores a lowercase market upper-cased and a 40-character Thai title with combining marks', async () => {
      const thai = 'แฟลชเซลล์ลดกระหน่ำ'.padEnd(40, 'ก');
      expect(thai.length).toBe(40);
      expect(await attempt({ market: 'sg', title: thai })).toBe('created');
      const row = await campaignModel.findOne({ market }).lean();
      expect(row?.market).toBe('SG');
      expect(row?.title).toBe(thai);
    });

    it.each([
      ['market operator', { market: { $gt: '' } }],
      ['title operator', { title: { $ne: null } }],
      ['startsAt operator', { startsAt: { $gt: '' } }],
      ['enabled as string', { enabled: 'true' }],
      ['items not an array', { items: { $size: 0 } }],
      ['refId operator', { items: [{ kind: 'offer', refId: { $gt: '' } }] }],
      ['refId not a record id', { items: [{ kind: 'offer', refId: 'abc' }] }],
      [
        'kind outside enum',
        { items: [{ kind: 'user', refId: '64b000000000000000000003' }] },
      ],
      ['unknown top-level field', { created_by: 'attacker' }],
      [
        'unknown item field',
        {
          items: [
            { kind: 'offer', refId: '64b000000000000000000003', position: 99 },
          ],
        },
      ],
      ['title with a newline', { title: 'Flash\nSale' }],
      ['title over 40', { title: 'x'.repeat(41) }],
      [
        'oversized instant',
        { startsAt: `2026-10-01T00:00:00.000+07:00${' '.repeat(20)}` },
      ],
    ])('HTTP pipe refuses: %s', async (_label, overrides) => {
      const value = {
        market: 'TH',
        title: 'Flash',
        subtitle: null,
        startsAt: BKK_MIDNIGHT_ISO,
        endsAt: '2026-10-01T03:00:00+07:00',
        enabled: true,
        items: [{ kind: 'offer', refId: '64b000000000000000000003' }],
        ...overrides,
      };
      await expect(viaPipe(value)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('HTTP pipe drops __proto__ / constructor keys without polluting anything', async () => {
      const value = JSON.parse(
        '{"market":"TH","title":"Flash","subtitle":null,"startsAt":"2026-10-01T00:00:00+07:00","endsAt":"2026-10-01T03:00:00+07:00","enabled":true,"items":[{"kind":"offer","refId":"64b000000000000000000003"}],"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}',
      );
      const dto = (await viaPipe(value)) as Record<string, unknown>;
      expect(dto.appearance).toBeUndefined();
      expect(Object.keys(dto).sort()).toEqual(
        [
          'appearance',
          'enabled',
          'endsAt',
          'items',
          'market',
          'startsAt',
          'subtitle',
          'title',
        ].sort(),
      );
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(dto.polluted).toBeUndefined();
    });
  });

  describe('authorization and IDOR', () => {
    const vnOnly: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['vn-only'] },
      countrySet: ['VN'],
    };
    const countryTeam: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    let thCampaignId: string;
    let thBrandId: string;
    let vnBrandId: string;

    beforeAll(async () => {
      const th = offerDoc('TH');
      const vn = offerDoc('VN');
      await seedOffers([th, vn]);
      thBrandId = String(th._id);
      vnBrandId = String(vn._id);
      const saved = await newAdmin().create(
        body({
          market: 'TH',
          title: 'TH only',
          enabled: false,
          items: [{ kind: 'offer', refId: thBrandId }],
        }),
        ACTOR,
        HQ_ACCESS,
        BEFORE_EVERYTHING,
      );
      thCampaignId = saved.id;
    }, SETUP_TIMEOUT_MS);

    it('a VN-scoped lead cannot read, update or delete a TH campaign', async () => {
      const admin = newAdmin();
      const listed = await admin.list(undefined, vnOnly);
      expect(listed.campaigns.map((c) => c.market)).not.toContain('TH');
      expect((await admin.list('TH', vnOnly)).campaigns).toEqual([]);

      const updateError = await admin
        .update(
          thCampaignId,
          body({
            market: 'VN',
            enabled: false,
            items: [{ kind: 'offer', refId: vnBrandId }],
          }),
          ACTOR,
          vnOnly,
          BEFORE_EVERYTHING,
        )
        .catch((error) => error);
      expect(updateError).toBeInstanceOf(ForbiddenException);
      const removeError = await admin
        .remove(thCampaignId, ACTOR, vnOnly)
        .catch((error) => error);
      expect(removeError).toBeInstanceOf(ForbiddenException);

      const row = await campaignModel.findById(thCampaignId).lean();
      expect(row?.market).toBe('TH');
      expect(row?.title).toBe('TH only');
    });

    it('a VN-scoped lead cannot create in TH, and a country team cannot write at all', async () => {
      const admin = newAdmin();
      const results = await Promise.all([
        admin
          .create(
            body({
              market: 'TH',
              enabled: false,
              items: [{ kind: 'offer', refId: thBrandId }],
            }),
            ACTOR,
            vnOnly,
            BEFORE_EVERYTHING,
          )
          .catch((error) => error),
        admin
          .create(
            body({
              market: 'TH',
              enabled: false,
              items: [{ kind: 'offer', refId: thBrandId }],
            }),
            ACTOR,
            countryTeam,
            BEFORE_EVERYTHING,
          )
          .catch((error) => error),
      ]);
      for (const result of results) {
        expect(result).toBeInstanceOf(ForbiddenException);
      }
    });

    it('rejects malformed and operator-shaped ids before any read', async () => {
      const admin = newAdmin();
      for (const id of ['{"$gt":""}', 'not-an-id', `${thCampaignId}x`, '']) {
        await expect(admin.remove(id, ACTOR, HQ_ACCESS)).rejects.toBeInstanceOf(
          BadRequestException,
        );
      }
      await expect(admin.list('{"$gt":""}', HQ_ACCESS)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('public payload and cashbackRate parity', () => {
    const market = 'TH';
    const now = BKK_MIDNIGHT + 200 * 24 * HOUR;
    const offers = {
      store: offerDoc(market, { commission_store: '7.5%' }),
      partner: offerDoc(market, {
        commission_store: '',
        commissions: [{ rate: '10%' }, { note: 'up to 12.5 % on app' }],
      }),
      bare: offerDoc(market, { commission_store: '12' }),
      none: offerDoc(market, { commission_store: '0', commissions: [] }),
    };
    let response: FlashSaleCurrentResponse;

    beforeAll(async () => {
      await seedOffers(Object.values(offers));
      const coupon = couponDoc(offers.store._id);
      await couponModel.collection.insertOne(coupon as never);
      await campaignModel.collection.insertOne({
        _id: oid(),
        market,
        title: 'Parity',
        subtitle: null,
        starts_at: at(now - HOUR),
        ends_at: at(now + HOUR),
        enabled: true,
        items: [
          { kind: 'coupon', ref_id: coupon._id, position: 0 },
          ...Object.values(offers).map((offer, index) => ({
            kind: 'offer',
            ref_id: offer._id,
            position: index + 1,
          })),
        ],
        created_by: 'seed-admin',
        updated_by: 'seed-admin',
      } as never);
      response = await newPublic().getCurrent(market, at(now), ON);
    }, SETUP_TIMEOUT_MS);

    it('strips admin fields, tracking links, voucher codes and competitor rates', () => {
      expect(response.status).toBe('live');
      expect(Object.keys(response.campaign ?? {}).sort()).toEqual(
        ['endsAt', 'id', 'items', 'startsAt', 'subtitle', 'title'].sort(),
      );
      expect(findForbiddenEngagementFields(response)).toEqual([]);
      const text = JSON.stringify(response);
      for (const secret of [
        'SECRET-VOUCHER',
        'invol.co',
        'merchant.example',
        'rival',
        'seed-admin',
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    it('each brand card carries exactly the offer label the home feed and the resolver produce', async () => {
      const feed = new HomeFeedService(
        offerModel,
        brandModel,
        couponModel,
        dealModel,
      );
      const feedItems = [];
      let cursor: string | undefined;
      do {
        const page = await feed.getPage(
          { country: market, limit: '30', cursor },
          at(now),
          ON,
        );
        feedItems.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);

      const brandCards = (response.campaign?.items ?? []).filter(
        (item) => item.kind === 'brand',
      );
      expect(brandCards).toHaveLength(4);
      for (const [key, offer] of Object.entries(offers)) {
        const card = brandCards.find((item) => item.id === String(offer._id));
        const feedCard = feedItems.find(
          (item) => item.kind === 'brand' && item.id === String(offer._id),
        ) as { cashbackRate: string | null } | undefined;
        const expected = resolveOfferCashbackLabel(offer) || null;
        expect({ key, rate: card?.cashbackRate }).toEqual({
          key,
          rate: expected,
        });
        expect({ key, rate: feedCard?.cashbackRate }).toEqual({
          key,
          rate: expected,
        });
      }
      expect(
        brandCards.find((item) => item.id === String(offers.store._id))
          ?.cashbackRate,
      ).toBe('7.5%');
      expect(
        brandCards.find((item) => item.id === String(offers.partner._id))
          ?.cashbackRate,
      ).toBe('8.75%');
      expect(
        brandCards.find((item) => item.id === String(offers.none._id))
          ?.cashbackRate,
      ).toBeNull();
      const coupon = response.campaign?.items?.[0];
      expect(coupon?.kind).toBe('coupon');
      expect(coupon?.value).toEqual({
        type: 'cash',
        amountMinor: 5000,
        currency: 'THB',
      });
      expect(coupon).not.toHaveProperty('cashbackRate');
    });
  });

  describe('coupon expiry at Bangkok midnight inside a warm cache', () => {
    const market = 'ID';

    it('drops a coupon the instant it ends, even when the answer was cached seconds before', async () => {
      await campaignModel.deleteMany({ market });
      const brand = offerDoc(market, { commission_store: '3%' });
      await seedOffers([brand]);
      // No end_time: live through 23:59:59.999 Bangkok on 2026-10-01.
      const coupon = couponDoc(brand._id, { end_date: '2026-10-01' });
      await couponModel.collection.insertOne(coupon as never);
      const couponEnd = Date.parse('2026-10-01T16:59:59.999Z');
      await campaignModel.collection.insertOne({
        _id: oid(),
        market,
        title: 'Across midnight',
        subtitle: null,
        starts_at: at(couponEnd - 2 * HOUR),
        ends_at: at(couponEnd + 2 * HOUR),
        enabled: true,
        items: [
          { kind: 'coupon', ref_id: coupon._id, position: 0 },
          { kind: 'offer', ref_id: brand._id, position: 1 },
        ],
        created_by: 'seed',
        updated_by: 'seed',
      } as never);

      const service = newPublic();
      const before = await service.getCurrent(
        market,
        at(couponEnd - 10_000),
        ON,
      );
      expect(before.campaign?.items?.map((item) => item.kind)).toEqual([
        'coupon',
        'brand',
      ]);
      // 5 s after Bangkok midnight: well inside the 30 s cache TTL.
      const after = await service.getCurrent(market, at(couponEnd + 5_001), ON);
      expect(after.status).toBe('live');
      expect(after.campaign?.items?.map((item) => item.kind)).toEqual([
        'brand',
      ]);
    });
  });

  describe('performance and index use', () => {
    const market = 'KH';
    const now = BKK_MIDNIGHT + 400 * 24 * HOUR;
    const itemIds: mongoose.Types.ObjectId[] = [];

    beforeAll(async () => {
      await campaignModel.deleteMany({ market });
      const docs = Array.from({ length: 1200 }, (_, i) =>
        offerDoc(i % 4 === 0 ? 'VN' : market, {
          commission_store: `${(i % 20) + 1}%`,
        }),
      );
      await seedOffers(docs);
      const inMarket = docs.filter((doc) => doc.countries_iso[0] === market);
      const coupons = inMarket
        .slice(0, 300)
        .map((offer) => couponDoc(offer._id));
      await couponModel.collection.insertMany(coupons as never[]);
      itemIds.push(...coupons.slice(0, 6).map((coupon) => coupon._id));
      const brandItems = inMarket.slice(500, 506).map((offer) => offer._id);
      // 1000 historical campaigns across markets, then the live one.
      const history = Array.from({ length: 1000 }, (_, i) => ({
        _id: oid(),
        market: REGISTERED[i % REGISTERED.length],
        title: `History ${i}`,
        subtitle: null,
        starts_at: at(now - (i + 2) * 49 * HOUR),
        ends_at: at(now - (i + 2) * 49 * HOUR + HOUR),
        enabled: i % 3 !== 0,
        items: [],
        created_by: 'seed',
        updated_by: 'seed',
      }));
      await campaignModel.collection.insertMany(history as never[]);
      await campaignModel.collection.insertOne({
        _id: oid(),
        market,
        title: 'Big catalogue',
        subtitle: null,
        starts_at: at(now - HOUR),
        ends_at: at(now + HOUR),
        enabled: true,
        items: [
          ...itemIds.map((id, position) => ({
            kind: 'coupon',
            ref_id: id,
            position,
          })),
          ...brandItems.map((id, i) => ({
            kind: 'offer',
            ref_id: id,
            position: 6 + i,
          })),
        ],
        created_by: 'seed',
        updated_by: 'seed',
      } as never);
    }, SETUP_TIMEOUT_MS);

    it('the public read over 1200 offers and 1000 campaigns returns 12 items inside the time budget', async () => {
      const started = performance.now();
      const response = await newPublic().getCurrent(market, at(now), ON);
      const elapsed = performance.now() - started;
      expect(response.status).toBe('live');
      expect(response.campaign?.items).toHaveLength(12);
      expect(elapsed).toBeLessThan(TIME_BUDGET_MS);
    });

    it('200 parallel cold reads share one campaign query', async () => {
      const service = newPublic();
      const spy = jest.spyOn(campaignModel, 'findOne');
      try {
        const responses = await Promise.all(
          Array.from({ length: 200 }, () =>
            service.getCurrent(market, at(now), ON),
          ),
        );
        expect(spy).toHaveBeenCalledTimes(1);
        const ids = new Set(responses.map((r) => r.campaign?.id));
        expect(ids.size).toBe(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('hot queries use an index (IXSCAN / id lookup), never a COLLSCAN', async () => {
      const campaignPlan = (await campaignModel.collection
        .find({
          market,
          enabled: true,
          ends_at: { $gt: at(now) },
          starts_at: { $lte: at(now + 12 * HOUR) },
        })
        .sort({ starts_at: 1, _id: 1 })
        .limit(1)
        .explain('queryPlanner')) as Record<string, any>;
      const campaignStages = winningStages(campaignPlan);
      expect(campaignStages).toContain('IXSCAN');
      expect(campaignStages).not.toContain('COLLSCAN');
      expect(JSON.stringify(campaignPlan.queryPlanner.winningPlan)).toContain(
        'flash_sale_market_window',
      );

      for (const collection of [
        couponModel.collection,
        offerModel.collection,
      ]) {
        const plan = (await collection
          .find({ _id: { $in: itemIds } })
          .explain('queryPlanner')) as Record<string, any>;
        const stages = winningStages(plan);
        expect(stages).not.toContain('COLLSCAN');
        expect(
          stages.some((stage) =>
            ['IXSCAN', 'IDHACK', 'EXPRESS_IXSCAN'].includes(stage),
          ),
        ).toBe(true);
      }

      // Admin list filtered by market is bounded by the market index.
      const listPlan = (await campaignModel.collection
        .find({ market })
        .sort({ starts_at: -1, _id: -1 })
        .limit(200)
        .explain('queryPlanner')) as Record<string, any>;
      expect(winningStages(listPlan)).not.toContain('COLLSCAN');
    });

    it('the admin list of 1000+ campaigns is capped at 200 and answers inside the time budget', async () => {
      const started = performance.now();
      const { campaigns } = await newAdmin().list(undefined, HQ_ACCESS);
      expect(performance.now() - started).toBeLessThan(TIME_BUDGET_MS);
      expect(campaigns).toHaveLength(200);
    });
  });

  describe('HTTP: admin-only writes behind the real guards', () => {
    const market = 'MM';
    const previousSecret = process.env.JWT_ADMIN_SECRET;
    const previousFlag = process.env.FLASH_SALE_ENABLED;
    // A throwaway per-run signing key for this suite only.
    const secret = randomBytes(32).toString('hex');
    const jwt = new JwtService();
    const admins = {
      viewer: new mongoose.Types.ObjectId(),
      support: new mongoose.Types.ObjectId(),
      revoked: new mongoose.Types.ObjectId(),
    };
    let app: INestApplication;
    let brandId: string;
    // The guards read the real, un-suffixed admin collection. Created here
    // only if it did not exist, and then dropped again in afterAll.
    let adminCollectionExisted = true;

    const token = (
      sub: mongoose.Types.ObjectId | string,
      overrides: Record<string, unknown> = {},
      signingSecret = secret,
    ) =>
      jwt.sign(
        {
          sub: String(sub),
          typ: ADMIN_ACCESS_TOKEN_TYPE,
          session_channel: ADMIN_WEB_SESSION_CHANNEL,
          session_version: 0,
          ...overrides,
        },
        { secret: signingSecret, expiresIn: '5m' },
      );
    const httpBody = (overrides: Record<string, unknown> = {}) => ({
      market,
      title: 'HTTP Flash Sale',
      subtitle: null,
      startsAt: '2099-10-01T00:00:00+07:00',
      endsAt: '2099-10-01T03:00:00+07:00',
      enabled: true,
      items: [{ kind: 'offer', refId: brandId }],
      ...overrides,
    });

    beforeAll(async () => {
      process.env.JWT_ADMIN_SECRET = secret;
      process.env.FLASH_SALE_ENABLED = '1';
      const brand = offerDoc(market);
      await seedOffers([brand]);
      brandId = String(brand._id);
      adminCollectionExisted =
        (
          await connection
            .db!.listCollections({ name: USER_ADMIN_COLLECTION })
            .toArray()
        ).length > 0;
      await connection.collection(USER_ADMIN_COLLECTION).insertMany([
        { _id: admins.viewer, username: 'viewer@e2e', role: 'viewer' },
        { _id: admins.support, username: 'support@e2e', role: 'support' },
        {
          _id: admins.revoked,
          username: 'revoked@e2e',
          role: 'superadmin',
          session_version: 3,
        },
      ] as never[]);

      const publicService = newPublic();
      const moduleRef = await Test.createTestingModule({
        controllers: [FlashSaleController, FlashSaleAdminController],
        providers: [
          Reflector,
          JwtService,
          AuthAdminGuard,
          RolesGuard,
          { provide: getConnectionToken(), useValue: connection },
          { provide: FlashSaleService, useValue: publicService },
          { provide: FlashSaleAdminService, useValue: newAdmin(publicService) },
        ],
      }).compile();
      app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.init();
    }, SETUP_TIMEOUT_MS);

    afterAll(async () => {
      if (previousSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
      else process.env.JWT_ADMIN_SECRET = previousSecret;
      if (previousFlag === undefined) delete process.env.FLASH_SALE_ENABLED;
      else process.env.FLASH_SALE_ENABLED = previousFlag;
      await connection
        .collection(USER_ADMIN_COLLECTION)
        .deleteMany({ _id: { $in: Object.values(admins) } } as never);
      if (!adminCollectionExisted) {
        await connection
          .collection(USER_ADMIN_COLLECTION)
          .drop()
          .catch(() => undefined);
      }
      if (app) await app.close();
    });

    it('refuses anonymous, forged, customer-shaped, unknown-admin and revoked tokens with 401', async () => {
      const server = app.getHttpServer();
      const before = await campaignModel.countDocuments({ market });
      const bad = [
        undefined,
        'Bearer not-a-jwt',
        `Bearer ${token(admins.support, {}, randomBytes(32).toString('hex'))}`,
        `Bearer ${token(admins.support, { typ: 'access' })}`,
        `Bearer ${token(admins.support, { session_channel: 'mobile' })}`,
        `Bearer ${token(new mongoose.Types.ObjectId())}`,
        `Bearer ${token(admins.revoked, { session_version: 2 })}`,
        `Bearer ${token('{"$gt":""}')}`,
      ];
      for (const authorization of bad) {
        const call = request(server)
          .post('/admin/flash-sales')
          .send(httpBody());
        if (authorization) call.set('authorization', authorization);
        const response = await call;
        expect({ authorization, status: response.status }).toEqual({
          authorization,
          status: 401,
        });
      }
      expect(await campaignModel.countDocuments({ market })).toBe(before);
    });

    it('a viewer can list but every write is 403 and nothing lands', async () => {
      const server = app.getHttpServer();
      const auth = `Bearer ${token(admins.viewer)}`;
      const before = await campaignModel.countDocuments({ market });
      await request(server)
        .get('/admin/flash-sales')
        .set('authorization', auth)
        .expect(200);
      const id = String(new mongoose.Types.ObjectId());
      await request(server)
        .post('/admin/flash-sales')
        .set('authorization', auth)
        .send(httpBody())
        .expect(403);
      await request(server)
        .put(`/admin/flash-sales/${id}`)
        .set('authorization', auth)
        .send(httpBody())
        .expect(403);
      await request(server)
        .delete(`/admin/flash-sales/${id}`)
        .set('authorization', auth)
        .expect(403);
      expect(await campaignModel.countDocuments({ market })).toBe(before);
    });

    it('a support admin writes; operator-shaped and unknown fields are 400 before the service', async () => {
      const server = app.getHttpServer();
      const auth = `Bearer ${token(admins.support)}`;
      for (const overrides of [
        { market: { $gt: '' } },
        { items: [{ kind: 'offer', refId: { $ne: null } }] },
        { created_by: 'attacker' },
        { endsAt: '2099-09-30T23:00:00+07:00' },
      ]) {
        await request(server)
          .post('/admin/flash-sales')
          .set('authorization', auth)
          .send(httpBody(overrides))
          .expect(400);
      }
      const created = await request(server)
        .post('/admin/flash-sales')
        .set('authorization', auth)
        .send(httpBody())
        .expect(201);
      expect(created.body).toMatchObject({ market, enabled: true });
      const row = await campaignModel.findById(created.body.id).lean();
      expect(row?.created_by).toBe(String(admins.support));

      await request(server)
        .post('/admin/flash-sales')
        .set('authorization', auth)
        .send(httpBody({ title: 'Overlap' }))
        .expect(409);
      await request(server)
        .delete(`/admin/flash-sales/${created.body.id}`)
        .set('authorization', auth)
        .expect(200);
    });

    it('the public read needs no token and is never cacheable', async () => {
      const response = await request(app.getHttpServer())
        .get(`/flash-sale/current?country=${market}`)
        .expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body.status).toBe('none');
      await request(app.getHttpServer())
        .get('/flash-sale/current?country[$gt]=')
        .expect(400);
    });

    it('persists authenticated appearance edits, survives a fresh reader, preserves old payloads and resets', async () => {
      const server = app.getHttpServer();
      const auth = `Bearer ${token(admins.support)}`;
      const liveBody = httpBody({
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 2 * HOUR).toISOString(),
      });
      const created = await request(server)
        .post('/admin/flash-sales')
        .set('authorization', auth)
        .send({ ...liveBody, appearance: { preset: 'green' } })
        .expect(201);
      const id = created.body.id;
      expect(
        (await newPublic().getCurrent(market)).campaign?.appearance,
      ).toEqual({ preset: 'green' });
      await request(server)
        .put(`/admin/flash-sales/${id}`)
        .set('authorization', auth)
        .send(liveBody)
        .expect(200);
      expect((await campaignModel.findById(id).lean())?.appearance).toEqual({
        preset: 'green',
      });
      await request(server)
        .put(`/admin/flash-sales/${id}`)
        .set('authorization', `Bearer ${token(admins.viewer)}`)
        .send({ ...liveBody, appearance: null })
        .expect(403);
      await request(server)
        .put(`/admin/flash-sales/${id}`)
        .set('authorization', auth)
        .send({ ...liveBody, appearance: null })
        .expect(200);
      expect(
        (await newPublic().getCurrent(market)).campaign?.appearance,
      ).toBeNull();
      await request(server)
        .put(`/admin/flash-sales/${id}`)
        .set('authorization', auth)
        .send({ ...liveBody, enabled: false })
        .expect(200);
      expect((await newPublic().getCurrent(market)).status).toBe('none');
      await request(server)
        .delete(`/admin/flash-sales/${id}`)
        .set('authorization', auth)
        .expect(200);
    });
  });
});
