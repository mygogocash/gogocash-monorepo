import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import mongoose from 'mongoose';
import type { Model } from 'mongoose';
import {
  HOME_FEED_SNAPSHOT_TTL_MS,
  encodeHomeFeedCursor,
  findForbiddenEngagementFields,
  homeFeedSnapshotBucket,
  type HomeFeedItem,
  type HomeFeedResponse,
} from '@gogocash/contracts';

import { Brand, BrandSchema } from '../src/brand/schemas/brand.schema';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import {
  INVOLVE_CAMPAIGN_SOURCE,
  InvolveCampaign,
  InvolveCampaignSchema,
} from '../src/involve-xtra/schemas/involve-campaign.schema';
import { HomeFeedQueryDto } from '../src/offer/dto/home-feed-query.dto';
import { HomeFeedService } from '../src/offer/home-feed.service';
import { Coupon, CouponSchema } from '../src/offer/schemas/coupon.schema';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';

import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * Stress suite for "More from GoGoCash" (`GET /offer/home-feed`, plan D9)
 * against a REAL replica set: the real `HomeFeedService` over real models,
 * real indexes and real query plans. It pages the feed under concurrent
 * catalogue writes, hammers the snapshot with parallel requests, forges
 * cursors, and checks market isolation and the Bangkok-midnight horizon.
 *
 * Runs only when MONGO_URI is a loopback URI (describe.skip otherwise, so CI
 * stays green), in a per-run database dropped afterwards (local-mongo-e2e.ts):
 *   MONGO_URI='mongodb://127.0.0.1:27017/<db>?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- home-feed-stress
 * Every collection is suffixed with this run's id and dropped in afterAll.
 */
const suite = describeLocalMongo;

const RUN = Date.now();
/** Index builds on a fresh database can be slow on a loaded machine. */
const SETUP_TIMEOUT_MS = 120_000;
const ON = { HOME_FEED_ENABLED: '1' };
/** 2026-10-01 12:00:10 Bangkok, 10 s into a 5-minute snapshot bucket. */
const BUCKET_START = Date.parse('2026-10-01T05:00:00.000Z');
const NOW = new Date(BUCKET_START + 10_000);

const oid = () => new mongoose.Types.ObjectId();
let offerSeq = 50_000;

function offerDoc(market: string, overrides: Record<string, unknown> = {}) {
  offerSeq += 1;
  return {
    _id: oid(),
    source: 'involve',
    offer_id: offerSeq,
    merchant_id: offerSeq,
    offer_name: `Feed Brand ${offerSeq}`,
    offer_name_display: `Feed Brand ${offerSeq}`,
    status: 'approved',
    disabled: false,
    is_global: false,
    countries_iso: [market],
    commission_store: `${(offerSeq % 15) + 1}%`,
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
    name: 'ลด ฿50 เมื่อช้อปครบ ฿500 🎁',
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

function dealDoc(
  offerId: mongoose.Types.ObjectId,
  country: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    _id: oid(),
    source: INVOLVE_CAMPAIGN_SOURCE,
    campaignBannerId: `banner-${String(oid())}`,
    country,
    active: true,
    offerId,
    campaignName: 'Mega deal day',
    voucherCode: 'DEAL-SECRET',
    trackingLink: 'https://invol.co/deal-secret',
    bannerImageUrl: 'https://cdn.example/deal.webp',
    dateStart: new Date('2026-09-01T00:00:00Z'),
    dateEnd: new Date('2030-12-31T00:00:00Z'),
    ...overrides,
  };
}

function planStages(plan: unknown): string[] {
  const stages: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.stage === 'string') stages.push(record.stage);
    for (const key of ['inputStage', 'queryPlan']) walk(record[key]);
    if (Array.isArray(record.inputStages)) record.inputStages.forEach(walk);
  };
  walk(plan);
  return stages;
}

suite('home feed — real Mongo stress', () => {
  let connection: mongoose.Connection;
  let offerModel: Model<Offer>;
  let couponModel: Model<Coupon>;
  let brandModel: Model<Brand>;
  let dealModel: Model<InvolveCampaign>;

  const newFeed = () =>
    new HomeFeedService(offerModel, brandModel, couponModel, dealModel);

  /** Every page from the first, following nextCursor. */
  async function pageAll(
    feed: HomeFeedService,
    country: string,
    limit: number,
    now: Date = NOW,
    between?: (pageIndex: number) => Promise<void>,
  ): Promise<{ items: HomeFeedItem[]; pages: HomeFeedResponse[] }> {
    const pages: HomeFeedResponse[] = [];
    let cursor: string | undefined;
    do {
      const page = await feed.getPage(
        { country, limit: String(limit), cursor },
        now,
        ON,
      );
      pages.push(page);
      cursor = page.nextCursor ?? undefined;
      if (between) await between(pages.length);
    } while (cursor && pages.length < 200);
    return { items: pages.flatMap((page) => page.items), pages };
  }

  const key = (item: HomeFeedItem) => `${item.kind}:${item.id}`;

  beforeAll(async () => {
    connection = await mongoose
      // autoIndex off: indexes are built explicitly below, once.
      .createConnection(perRunDatabaseUri('home_feed'), { autoIndex: false })
      .asPromise();
    offerModel = connection.model(
      Offer.name,
      OfferSchema,
      `offers_feed_e2e_${RUN}`,
    );
    couponModel = connection.model(
      Coupon.name,
      CouponSchema,
      `coupons_feed_e2e_${RUN}`,
    );
    brandModel = connection.model(
      Brand.name,
      BrandSchema,
      `brands_feed_e2e_${RUN}`,
    );
    dealModel = connection.model(
      InvolveCampaign.name,
      InvolveCampaignSchema,
      `involve_campaigns_feed_e2e_${RUN}`,
    );
    for (const model of [
      offerModel,
      couponModel,
      brandModel,
      dealModel,
    ] as Model<any>[]) {
      await model.createCollection();
    }
    // Production indexes on the two collections whose plans are asserted.
    await offerModel.createIndexes();
    await dealModel.createIndexes();
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    if (!connection) return;
    for (const model of [
      offerModel,
      couponModel,
      brandModel,
      dealModel,
    ] as Model<any>[]) {
      await model?.collection.drop().catch(() => undefined);
    }
    await dropPerRunDatabase(connection);
    await connection.close();
  }, SETUP_TIMEOUT_MS);

  describe('Thailand catalogue with traps', () => {
    const servable: ReturnType<typeof offerDoc>[] = [];
    const trapIds = new Set<string>();
    let vnOfferId = '';

    beforeAll(async () => {
      for (let i = 0; i < 40; i += 1) servable.push(offerDoc('TH'));
      // A second market variant of the same Brand collapses to one card.
      const sharedBrand = oid();
      await brandModel.collection.insertOne({
        _id: sharedBrand,
        brand_name: 'Shared Brand',
        disabled: false,
      } as never);
      servable[0] = { ...servable[0], brand_id: sharedBrand } as never;
      servable[1] = { ...servable[1], brand_id: sharedBrand } as never;

      const traps = [
        offerDoc('VN'),
        offerDoc('TH', { source: 'manual' }),
        offerDoc('TH', { disabled: true }),
        offerDoc('TH', { status: 'pending_review' }),
        offerDoc('TH', { partner_availability: 'unavailable' }),
        offerDoc('TH', { offer_id: '123' }),
        offerDoc('TH', { merchant_id: 0 }),
      ];
      traps.forEach((trap) => trapIds.add(String(trap._id)));
      vnOfferId = String(traps[0]._id);
      await offerModel.collection.insertMany([
        ...servable,
        ...traps,
      ] as never[]);

      const coupons = servable
        .slice(0, 25)
        .map((offer) => couponDoc(offer._id));
      const trapCoupons = [
        couponDoc(traps[0]._id), // VN parent
        couponDoc(traps[1]._id), // manual parent
        couponDoc(servable[2]._id, { end_date: '2026-09-30' }), // expired yesterday
        couponDoc(servable[3]._id, { start_date: '2026-10-02' }), // starts tomorrow
        // Ends 12:03 Bangkok: inside this snapshot's 5-minute horizon.
        couponDoc(servable[4]._id, {
          end_date: '2026-10-01',
          end_time: '12:03',
        }),
        couponDoc(servable[5]._id, { disabled: true }),
        couponDoc(servable[6]._id, { archived_at: new Date() }),
        couponDoc(servable[7]._id, {
          unlimited_amount_enabled: false,
          quantity: 5,
          quantity_used: 5,
        }),
      ];
      trapCoupons.forEach((coupon) => trapIds.add(String(coupon._id)));
      await couponModel.collection.insertMany([
        ...coupons,
        ...trapCoupons,
      ] as never[]);

      const deals = servable
        .slice(10, 25)
        .map((offer) => dealDoc(offer._id, 'Thailand'));
      const trapDeals = [
        dealDoc(servable[26]._id, 'Vietnam'),
        dealDoc(servable[27]._id, 'Thailand', { active: false }),
        dealDoc(servable[28]._id, 'Thailand', {
          dateEnd: new Date(NOW.getTime() + 60_000),
        }),
        dealDoc(servable[29]._id, 'Thailand', {
          dateStart: new Date(NOW.getTime() + 60_000),
        }),
        dealDoc(null as never, 'Thailand'),
      ];
      trapDeals.forEach((deal) => trapIds.add(String(deal._id)));
      await dealModel.collection.insertMany([
        ...deals,
        ...trapDeals,
      ] as never[]);
    }, SETUP_TIMEOUT_MS);

    it('pages at limit 7 with no duplicates and no skips, matching a limit-30 walk', async () => {
      const small = await pageAll(newFeed(), 'TH', 7);
      const large = await pageAll(newFeed(), 'TH', 30);
      const smallKeys = small.items.map(key);
      expect(new Set(smallKeys).size).toBe(smallKeys.length);
      expect(smallKeys).toEqual(large.items.map(key));
      // 25 coupons + 15 deals + 39 brand cards (two variants share a Brand).
      expect(small.items.filter((i) => i.kind === 'coupon')).toHaveLength(25);
      expect(small.items.filter((i) => i.kind === 'deal')).toHaveLength(15);
      expect(small.items.filter((i) => i.kind === 'brand')).toHaveLength(39);
      expect(small.pages[small.pages.length - 1].nextCursor).toBeNull();
      for (const page of small.pages)
        expect(page.items.length).toBeLessThanOrEqual(7);
    });

    it('never serves a trap: other market, manual/disabled/pending/unavailable/unmintable parents, dead coupons and deals', async () => {
      const { items } = await pageAll(newFeed(), 'TH', 30);
      for (const item of items) {
        expect(trapIds.has(item.id)).toBe(false);
        expect(trapIds.has(item.brandId)).toBe(false);
      }
      expect(findForbiddenEngagementFields(items)).toEqual([]);
      const text = JSON.stringify(items);
      for (const secret of [
        'SECRET-VOUCHER',
        'DEAL-SECRET',
        'invol.co',
        'merchant.example',
        'rival',
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    it('stays stable while the catalogue changes between pages in the same bucket', async () => {
      const feed = newFeed();
      const baseline = await pageAll(newFeed(), 'TH', 7);
      const inserted: ReturnType<typeof offerDoc>[] = [];
      const churned = await pageAll(feed, 'TH', 7, NOW, async (pageIndex) => {
        // Between every page: a new top-cashback brand, a new coupon on an
        // existing brand, and a coupon on an early brand disappears.
        const offer = offerDoc('TH', { commission_store: '99%' });
        inserted.push(offer);
        await offerModel.collection.insertOne(offer as never);
        await couponModel.collection.insertOne(
          couponDoc(servable[pageIndex % 20]._id, {
            end_date: '2026-10-05',
          }) as never,
        );
        await couponModel.collection.updateOne(
          { offer_id: servable[pageIndex % 25]._id, end_date: '2030-12-31' },
          { $set: { disabled: true } },
        );
      });
      const keys = churned.items.map(key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).toEqual(baseline.items.map(key));
      // Clean up the churn so later tests see the seeded catalogue.
      await offerModel.collection.deleteMany({
        _id: { $in: inserted.map((offer) => offer._id) },
      });
      await couponModel.collection.deleteMany({ end_date: '2026-10-05' });
      await couponModel.collection.updateMany(
        {
          end_date: '2030-12-31',
          offer_id: { $in: servable.map((o) => o._id) },
        },
        { $set: { disabled: false } },
      );
    });

    it('serves coupons whose offer_id is stored as an ObjectId (the admin write) and as a legacy hex string', async () => {
      // `coupons.offer_id` is a Mixed path at runtime, so nothing casts the
      // stored value: both spellings exist in the wild and both must match.
      const asObjectId = couponDoc(servable[36]._id, {
        end_date: '2026-10-04',
      });
      const asString = couponDoc(String(servable[37]._id) as never, {
        end_date: '2026-10-04',
      });
      await couponModel.collection.insertMany([
        asObjectId,
        asString,
      ] as never[]);
      try {
        const { items } = await pageAll(newFeed(), 'TH', 30);
        const coupons = items.filter((item) => item.kind === 'coupon');
        expect(coupons.map((item) => item.id)).toEqual(
          expect.arrayContaining([
            String(asObjectId._id),
            String(asString._id),
          ]),
        );
        expect(
          coupons.find((item) => item.id === String(asString._id))?.brandId,
        ).toBe(String(servable[37]._id));
      } finally {
        await couponModel.collection.deleteMany({
          _id: { $in: [asObjectId._id, asString._id] },
        });
      }
    });

    it('100 parallel identical first-page requests share one snapshot build', async () => {
      const feed = newFeed();
      const spy = jest.spyOn(offerModel, 'find');
      try {
        const pages = await Promise.all(
          Array.from({ length: 100 }, () =>
            feed.getPage({ country: 'TH', limit: '20' }, NOW, ON),
          ),
        );
        expect(spy).toHaveBeenCalledTimes(1);
        const first = JSON.stringify(pages[0]);
        for (const page of pages) expect(JSON.stringify(page)).toBe(first);
      } finally {
        spy.mockRestore();
      }
    });

    it('interleaved requests for different markets, limits and cursors stay consistent', async () => {
      const feed = newFeed();
      const reference = await pageAll(newFeed(), 'TH', 30);
      const cursors = [0, 5, 13, 40, 70].map((offset) =>
        encodeHomeFeedCursor({
          v: 1,
          snap: homeFeedSnapshotBucket(NOW),
          offset,
        }),
      );
      const calls = Array.from({ length: 150 }, (_, i) => {
        const country = ['TH', 'th', 'Thailand', 'VN', 'SG'][i % 5];
        const cursorIndex = i % cursors.length;
        return feed
          .getPage(
            {
              country,
              limit: String((i % 30) + 1),
              cursor: cursors[cursorIndex],
            },
            NOW,
            ON,
          )
          .then((page) => ({
            page,
            country,
            cursorIndex,
            limit: (i % 30) + 1,
          }));
      });
      for (const { page, country, cursorIndex, limit } of await Promise.all(
        calls,
      )) {
        if (['TH', 'th', 'Thailand'].includes(country)) {
          const offset = [0, 5, 13, 40, 70][cursorIndex];
          expect(page.items.map(key)).toEqual(
            reference.items.slice(offset, offset + limit).map(key),
          );
        } else {
          // VN serves only its own brand; SG has no catalogue at all.
          const expected = country === 'VN' ? [vnOfferId] : [];
          expect([...new Set(page.items.map((item) => item.brandId))]).toEqual(
            page.items.length ? expected : [],
          );
          if (country === 'SG') expect(page.items).toEqual([]);
        }
      }
    });

    it('a cursor from an older bucket is accepted and continues from its offset (documented)', async () => {
      const feed = newFeed();
      const first = await feed.getPage({ country: 'TH', limit: '10' }, NOW, ON);
      const nextBucket = new Date(
        BUCKET_START + HOME_FEED_SNAPSHOT_TTL_MS + 1_000,
      );
      const second = await feed.getPage(
        { country: 'TH', limit: '10', cursor: first.nextCursor ?? undefined },
        nextBucket,
        ON,
      );
      expect(second.items.length).toBe(10);
      expect(second.snapshotAt).toBe(nextBucket.toISOString());
      // Unchanged catalogue: the rebuilt snapshot continues seamlessly.
      const reference = await pageAll(newFeed(), 'TH', 30);
      expect([...first.items, ...second.items].map(key)).toEqual(
        reference.items.slice(0, 20).map(key),
      );
    });

    it('crosses Bangkok midnight: a coupon ending today leaves before its horizon, one starting tomorrow joins at 00:00', async () => {
      const brand = servable[30];
      const endsTonight = couponDoc(brand._id, { end_date: '2026-10-01' });
      const startsTomorrow = couponDoc(brand._id, { start_date: '2026-10-02' });
      await couponModel.collection.insertMany([
        endsTonight,
        startsTomorrow,
      ] as never[]);
      try {
        const bkk = (iso: string) => new Date(iso);
        const ids = async (now: Date) =>
          (await pageAll(newFeed(), 'TH', 30, now)).items.map(
            (item) => item.id,
          );

        const at2350 = await ids(bkk('2026-10-01T23:50:00+07:00'));
        expect(at2350).toContain(String(endsTonight._id));
        expect(at2350).not.toContain(String(startsTomorrow._id));

        // 23:56: the 5-minute horizon reaches past 23:59:59.999.
        const at2356 = await ids(bkk('2026-10-01T23:56:00+07:00'));
        expect(at2356).not.toContain(String(endsTonight._id));

        const atMidnight = await ids(bkk('2026-10-02T00:00:00+07:00'));
        expect(atMidnight).not.toContain(String(endsTonight._id));
        expect(atMidnight).toContain(String(startsTomorrow._id));
      } finally {
        await couponModel.collection.deleteMany({
          _id: { $in: [endsTonight._id, startsTomorrow._id] },
        });
      }
    });
  });

  describe('empty and partial states', () => {
    it('a market with no catalogue answers an empty page with a snapshot time', async () => {
      const page = await newFeed().getPage({ country: 'SG' }, NOW, ON);
      expect(page).toEqual({
        items: [],
        nextCursor: null,
        snapshotAt: NOW.toISOString(),
      });
    });

    it('a market with brands only (no coupons, no Xtra deals) serves brand cards only', async () => {
      await offerModel.collection.insertMany([
        offerDoc('MY'),
        offerDoc('MY'),
        offerDoc('MY'),
      ] as never[]);
      const { items } = await pageAll(newFeed(), 'MY', 2);
      expect(items).toHaveLength(3);
      expect(new Set(items.map((item) => item.kind))).toEqual(
        new Set(['brand']),
      );
    });

    it('flag off answers the documented empty body without touching Mongo', async () => {
      const spy = jest.spyOn(offerModel, 'find');
      try {
        for (const env of [
          {},
          { HOME_FEED_ENABLED: 'true' },
          { HOME_FEED_ENABLED: ' 1' },
        ]) {
          expect(await newFeed().getPage({ country: 'TH' }, NOW, env)).toEqual({
            items: [],
            nextCursor: null,
            snapshotAt: null,
          });
        }
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('malicious and boundary input', () => {
    const snap = homeFeedSnapshotBucket(NOW);

    it.each([
      [
        'offset over the 1000 cap',
        () => encodeHomeFeedCursor({ v: 1, snap, offset: 1001 }),
      ],
      [
        'negative offset',
        () => encodeHomeFeedCursor({ v: 1, snap, offset: -1 }),
      ],
      [
        'fractional offset',
        () => encodeHomeFeedCursor({ v: 1, snap, offset: 1.5 }),
      ],
      [
        'wrong version',
        () => encodeHomeFeedCursor({ v: 2 as 1, snap, offset: 0 }),
      ],
      ['not base64url JSON', () => 'AAAA'],
      [
        'operator-shaped JSON',
        () =>
          Buffer.from('{"v":1,"snap":{"$gt":0},"offset":0}').toString(
            'base64url',
          ),
      ],
    ])('400s a forged cursor: %s', async (_label, cursor) => {
      let value: string;
      try {
        value = cursor();
      } catch {
        return; // The encoder itself refuses it: nothing can be issued.
      }
      await expect(
        newFeed().getPage({ country: 'TH', cursor: value }, NOW, ON),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('an honest cursor past the end answers an empty last page', async () => {
      const cursor = encodeHomeFeedCursor({ v: 1, snap, offset: 1000 });
      const page = await newFeed().getPage({ country: 'TH', cursor }, NOW, ON);
      expect(page.items).toEqual([]);
      expect(page.nextCursor).toBeNull();
    });

    it.each([
      ['0', 1],
      ['-5', 1],
      ['31', 30],
      ['999999', 30],
      ['1e3', 20],
      ['abc', 20],
      ['2.5', 20],
    ])('clamps limit %s to %i items per page', async (limit, expected) => {
      const page = await newFeed().getPage({ country: 'TH', limit }, NOW, ON);
      expect(page.items).toHaveLength(expected);
    });

    it('a country that names no market reads nothing (no fallback to TH)', async () => {
      for (const country of ['XX', '{"$gt":""}', 'TH; drop', 'ไทย']) {
        const page = await newFeed().getPage({ country }, NOW, ON);
        expect(page.items).toEqual([]);
      }
    });

    it.each([
      ['country operator', { country: { $gt: '' } }],
      ['repeated country', { country: ['TH', 'VN'] }],
      ['unknown key', { country: 'TH', debug: '1' }],
      ['cursor with padding / symbols', { cursor: 'eyJ2IjoxfQ==' }],
      ['oversized cursor', { cursor: 'A'.repeat(513) }],
      ['oversized limit', { limit: '1234567' }],
    ])('the query DTO refuses %s', async (_label, value) => {
      await expect(
        new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS).transform(value, {
          type: 'query',
          metatype: HomeFeedQueryDto,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('scale: 1200 offers', () => {
    const market = 'PH';
    const offers: ReturnType<typeof offerDoc>[] = [];

    beforeAll(async () => {
      for (let i = 0; i < 1200; i += 1) offers.push(offerDoc(market));
      await offerModel.collection.insertMany(offers as never[]);
      await couponModel.collection.insertMany(
        offers.slice(0, 150).map((offer) => couponDoc(offer._id)) as never[],
      );
      await dealModel.collection.insertMany(
        offers
          .slice(150, 300)
          .map((offer) => dealDoc(offer._id, 'Philippines')) as never[],
      );
    }, SETUP_TIMEOUT_MS);

    it('builds and pages the snapshot inside the time budget', async () => {
      const started = performance.now();
      const { items } = await pageAll(newFeed(), market, 30);
      const elapsed = performance.now() - started;
      expect(items.length).toBe(120);
      expect(new Set(items.map(key)).size).toBe(items.length);
      // explain() below is the deterministic index guard; this budget catches
      // an order-of-magnitude regression on a loaded machine.
      expect(elapsed).toBeLessThan(3000);
    });

    it('serves a live coupon whose brand sorts last by _id (no silent pool truncation)', async () => {
      const last = offers[offers.length - 1];
      const coupon = couponDoc(last._id, { end_date: '2026-10-03' });
      await couponModel.collection.insertOne(coupon as never);
      try {
        const { items } = await pageAll(newFeed(), market, 30);
        expect(items.map((item) => item.id)).toContain(String(coupon._id));
      } finally {
        await couponModel.collection.deleteOne({ _id: coupon._id });
      }
    });

    it('the offer and deal pool queries use an index, never a COLLSCAN', async () => {
      const offerPlan = (await offerModel.collection
        .find({
          disabled: { $ne: true },
          status: { $nin: ['pending_review', 'rejected'] },
          partner_availability: { $ne: 'unavailable' },
          source: { $ne: 'manual' },
          offer_id: { $type: 'number', $gt: 0 },
          merchant_id: { $type: 'number', $gt: 0 },
          $and: [
            {
              $or: [
                { is_global: true },
                { countries_iso: { $in: [market, 'INTERNATIONAL', 'GLOBAL'] } },
              ],
            },
          ],
        })
        .sort({ _id: 1 })
        .limit(500)
        .explain('queryPlanner')) as Record<string, any>;
      expect(planStages(offerPlan.queryPlanner.winningPlan)).not.toContain(
        'COLLSCAN',
      );

      const dealPlan = (await dealModel.collection
        .find({
          source: INVOLVE_CAMPAIGN_SOURCE,
          country: 'Philippines',
          active: true,
          offerId: { $in: offers.slice(0, 500).map((offer) => offer._id) },
        })
        .sort({ dateEnd: 1, _id: 1 })
        .limit(200)
        .explain('queryPlanner')) as Record<string, any>;
      const dealStages = planStages(dealPlan.queryPlanner.winningPlan);
      expect(dealStages).toContain('IXSCAN');
      expect(dealStages).not.toContain('COLLSCAN');
    });
  });
});
