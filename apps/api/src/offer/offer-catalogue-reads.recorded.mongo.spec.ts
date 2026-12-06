import { HttpException } from '@nestjs/common';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { MongoBrandNameLookupAdapter } from './brand-name-lookup.mongo.adapter';
import { MongoOfferCatalogueReadAdapter } from './offer-catalogue-read.mongo.adapter';
import { MongoOfferCategoryReadAdapter } from './offer-category-read.mongo.adapter';
import { MongoOfferCouponReadAdapter } from './offer-coupon-read.mongo.adapter';
import { MongoOfferPublicCmsReadAdapter } from './offer-public-cms-read.mongo.adapter';
import { OfferService } from './offer.service';
import { Category, CategorySchema } from './schemas/category.schema';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 9. The category lists, the category summary, the extra-store
 * and extra-point lists and the claim-brand options, recorded on the
 * unchanged `OfferService` before their reads moved behind the ports.
 *
 * Each step records two views of the driver commands. `commands` is the
 * harness summary (filter, limit, sort, projection). It compares objects
 * without regard to key order and it collapses the driver's sort map.
 * `exact` is every command whole, as the string the driver was handed, so the
 * order the keys were sent in, the sort, `maxTimeMS` and every other option
 * are pinned too. Only `lsid`, `txnNumber`, `$clusterTime` and `$db` are
 * dropped. `countDocuments` is an `aggregate` on the wire, so `commands`
 * lists its pipeline.
 *
 * The clock is frozen (Date only): the quest read sends `new Date()` in its
 * filter, and the summary stamps `asOf`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW = new Date('2026-11-15T05:00:00.000Z');
const COLLECTIONS = [
  'offers',
  'categories',
  'quests',
  'brands',
  'coupons',
] as const;

const oid = (tail: number) =>
  new Types.ObjectId(`64c0${String(tail).padStart(20, '0')}`);

const BRAND_ALPHA = oid(9001);
const BRAND_GHOST = oid(9002);
const CAT_FOOD = oid(8001);
const CAT_FASHION = oid(8002);
const CAT_TRAVEL = oid(8003);
const CAT_GADGETS = oid(8004);
const CAT_SEAFOOD = oid(8005);
const CAT_PURGING = oid(8006);
const CAT_HEALTH = oid(8007);

type Row = Record<string, unknown>;

/** A live Involve offer. `fields` overrides, and `undefined` removes a key. */
function offer(n: number, fields: Row = {}): Row {
  const row: Row = {
    _id: oid(n),
    offer_id: n,
    source: 'involve',
    offer_name: `Shop ${n}`,
    offer_name_display: `Shop ${n}`,
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries_iso: ['TH'],
    ...fields,
  };
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

const OFFERS: Row[] = [
  // The extra-store list: live and flagged, in `extra_store_sort` order.
  offer(301, {
    offer_name: 'Extra Two',
    offer_name_display: 'Extra Two',
    extra_store: true,
    extra_store_sort: 2,
    brand_id: BRAND_ALPHA,
  }),
  offer(302, {
    offer_name: 'Extra One',
    offer_name_display: 'Extra One',
    extra_store: true,
    extra_store_sort: 1,
    upsize_start_date: '2026-11-01',
    upsize_end_date: '2026-11-30',
    upsize_special_commission: 9,
  }),
  offer(303, {
    offer_name: 'Extra Unsorted',
    offer_name_display: 'Extra Unsorted',
    extra_store: true,
  }),
  offer(304, { extra_store: true, extra_store_sort: 0, disabled: true }),
  offer(305, {
    extra_store: true,
    extra_store_sort: 0,
    status: 'pending_review',
  }),
  offer(306, { extra_store: true, extra_store_sort: 0, status: 'rejected' }),
  offer(307, {
    extra_store: true,
    extra_store_sort: 0,
    partner_availability: 'unavailable',
  }),
  offer(308, {
    extra_store: true,
    extra_store_sort: 0,
    cashback_allowed: false,
  }),
  offer(309, { extra_store: false, extra_store_sort: 0 }),
  // The extra-point fallback: more than one point, live, by points then name.
  offer(401, {
    offer_name: 'Beta Bonus',
    offer_name_display: 'Beta Bonus',
    extra_point: 5,
  }),
  offer(402, {
    offer_name: 'Alpha Bonus',
    offer_name_display: 'Alpha Bonus',
    extra_point: 5,
  }),
  offer(403, {
    offer_name: 'Top Bonus',
    offer_name_display: 'Top Bonus',
    extra_point: 9,
  }),
  offer(404, { extra_point: 1 }),
  offer(405, { extra_point: 8, disabled: true }),
  offer(406, { extra_point: 8, status: 'rejected' }),
  offer(407, { extra_point: 8, status: 'pending_review' }),
  offer(408, { extra_point: 8, cashback_allowed: false }),
  offer(409, { extra_point: 8, partner_availability: 'unavailable' }),
  // The claim-brand options: every programme, live or not, by shown name.
  offer(501, {
    offer_name: 'Claim Shop TH',
    offer_name_display: 'Claim Shop',
    brand_id: BRAND_ALPHA,
  }),
  offer(502, {
    offer_name: 'Claim Shop VN',
    offer_name_display: 'Claim Shop',
    countries_iso: ['VN'],
    disabled: true,
  }),
  offer(503, {
    offer_name: 'Global Claim',
    offer_name_display: 'Global Claim',
    countries_iso: undefined,
    is_global: true,
  }),
  offer(504, {
    offer_name: 'Wildcard Claim',
    offer_name_display: 'Wildcard Claim',
    countries_iso: ['INTERNATIONAL'],
  }),
  offer(505, {
    offer_name: 'Pending Claim',
    offer_name_display: 'Pending Claim',
    status: 'pending_review',
  }),
  offer(506, {
    offer_name: 'Zeta Shop',
    offer_name_display: 'Zeta Shop',
    countries_iso: ['VN'],
  }),
  offer(507, {
    offer_name: 'Zeta Shop - KOL',
    offer_name_display: 'Zeta Shop',
    countries_iso: ['VN'],
  }),
  offer(508, {
    offer_name: 'Ghost Linked',
    offer_name_display: 'Ghost Linked',
    brand_id: BRAND_GHOST,
  }),
  // A legacy row: it predates every field the live rule reads.
  {
    _id: oid(509),
    offer_id: 509,
    source: 'involve',
    offer_name: 'Legacy Shop',
    countries_iso: ['TH'],
  },
  // The category summary: live brands by category and by terms.
  offer(601, { categories: 'Food, Drinks' }),
  offer(602, {
    categories: 'Food',
    policy_category_id: CAT_FOOD.toHexString(),
  }),
  offer(603, { categories: 'Fashion', policy_category_id: 'custom' }),
  offer(604, {
    categories: 'Marketplace',
    policy_category_id: '',
    offer_display_tags: {
      brand_category_enabled: true,
      brand_category_label: 'Fashion',
    },
  }),
  offer(605, { categories: 'Fashion', disabled: true }),
  offer(606, { categories: ' fashion ', policy_category_id: null }),
];

const CATEGORIES: Row[] = [
  {
    _id: CAT_FOOD,
    name: 'Food',
    name_normalized: 'food',
    icon_key: 'food',
    lifecycle_status: 'active',
    revision: 3,
    sort_order: 1,
    image: 'https://cdn.example/food.png',
    image_asset: {
      provider: 'r2',
      ownership: 'command-owned',
      owner_key: 'owner-secret',
      url: 'https://cdn.example/food.png',
      bucket: 'private-bucket',
      object_key: 'private/object/key',
      sha256: 'abc123',
      content_type: 'image/png',
    },
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-02-01T00:00:00.000Z'),
  },
  {
    _id: CAT_FASHION,
    name: 'Fashion',
    name_normalized: 'fashion',
    icon_key: 'fashion',
    lifecycle_status: 'active',
    sort_order: 0,
    banner: 'https://cdn.example/fashion-banner.png',
    banner_asset: {
      provider: 'legacy-unverified',
      ownership: 'legacy-unverified',
      url: 'https://cdn.example/fashion-banner.png',
    },
    createdAt: new Date('2026-01-02T00:00:00.000Z'),
  },
  // A legacy category: no lifecycle field, which the lists read as active.
  {
    _id: CAT_TRAVEL,
    name: 'Travel',
    icon_key: 'travel',
    createdAt: new Date('2026-01-03T00:00:00.000Z'),
  },
  // Unplaced, older than Travel: it lists before Travel.
  {
    _id: CAT_GADGETS,
    name: 'Gadgets',
    icon_key: 'electronics',
    lifecycle_status: 'active',
    createdAt: new Date('2026-01-01T12:00:00.000Z'),
  },
  {
    _id: CAT_SEAFOOD,
    name: 'Seafood',
    lifecycle_status: 'retired',
    sort_order: 0,
    createdAt: new Date('2026-01-04T00:00:00.000Z'),
  },
  {
    _id: CAT_PURGING,
    name: 'Old Stock',
    lifecycle_status: 'purging',
    createdAt: new Date('2026-01-05T00:00:00.000Z'),
  },
  {
    _id: CAT_HEALTH,
    name: 'Health+Beauty',
    lifecycle_status: 'active',
    sort_order: 2,
    createdAt: new Date('2026-01-06T00:00:00.000Z'),
  },
];

/** A shop-visible coupon with a code: the grab-coupon tag counts it. */
const COUPONS: Row[] = [
  {
    _id: oid(6001),
    offer_id: oid(302),
    name: 'Recorded coupon',
    code: 'SAVE10',
    code_enabled: true,
    start_date: '2026-11-01',
    end_date: '2026-12-31',
    disabled: false,
  },
];

const BRANDS: Row[] = [
  {
    _id: BRAND_ALPHA,
    brand_name: 'Alpha Brand',
    brand_slug: 'alpha-brand',
    logo: 'https://cdn.example/alpha.png',
  },
  {
    _id: BRAND_GHOST,
    brand_name: 'Ghost Brand',
    brand_slug: 'ghost-brand',
    disabled: true,
  },
];

const task = (offerId: Types.ObjectId | string, fields: Row = {}): Row => ({
  enabled: true,
  task_type: 'brand_purchase',
  points: 5,
  sort_order: 0,
  offer: offerId,
  wording: 'Order now',
  wording_en: 'Order now',
  wording_th: 'Order now TH',
  ...fields,
});

const quest = (fields: Row = {}): Row => ({
  _id: oid(7001),
  quest_type: 'ggq',
  publication_status: 'published',
  status: 'open',
  reward_status: 'pending',
  reward_distribution_mode: 'campaign_end',
  reward_distribution_delay_days: 0,
  start_date: new Date('2026-11-01T00:00:00.000Z'),
  end_date: new Date('2026-12-01T00:00:00.000Z'),
  tasks: [],
  ...fields,
});

/** What each step may ask the store to hold in `quests`. */
const QUESTS: Record<string, Row[]> = {
  none: [],
  tasks: [
    quest({
      tasks: [
        task(oid(401), { points: 5, sort_order: 2 }),
        task(oid(403), { points: 3, sort_order: 1, wording_en: '  ' }),
        task(oid(402).toHexString(), { points: 4, sort_order: 0 }),
        task(oid(301), { enabled: false }),
        task(oid(302), { task_type: 'invite' }),
        task(oid(303), { points: 1 }),
        task(oid(9999)),
        task(oid(405)),
        { enabled: true, points: 6, sort_order: 5 },
      ],
    }),
    // Decoy campaigns the customer read never takes.
    quest({ _id: oid(7002), quest_type: 'sponsor', tasks: [task(oid(404))] }),
    quest({
      _id: oid(7003),
      publication_status: 'draft',
      start_date: new Date('2026-11-14T00:00:00.000Z'),
      tasks: [task(oid(404))],
    }),
    quest({ _id: oid(7004), status: 'close', tasks: [task(oid(404))] }),
    quest({
      _id: oid(7005),
      end_date: new Date('2026-11-10T00:00:00.000Z'),
      tasks: [task(oid(404))],
    }),
  ],
  taskV2Empty: [quest({ reward_model: 'task_v2', tasks: [] })],
  noBrandTasks: [
    quest({
      tasks: [
        task(oid(302), { enabled: false }),
        task(oid(303), { points: 1 }),
      ],
    }),
  ],
};

describeLocalMongo(
  'offer category, extra and claim-brand reads, recorded before the ports (#6463 Part 9)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let offers: Model<Offer>;
    let categories: Model<Category>;
    let quests: Model<Quest>;
    let brands: Model<Brand>;
    let coupons: Model<Coupon>;
    let autoTags: string | undefined;
    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/offer-catalogue-reads`,
      {
        effects: {
          commands: settled(mongoCommandLog(() => connection, COLLECTIONS)),
          exact: settled(exactCommandLog(() => connection, COLLECTIONS)),
        },
      },
    );

    /**
     * The service over these models. `Object.create` skips the constructor:
     * the reads need only the ports. The service holds no offer, category,
     * quest or brand model here, so a read that skipped its port would fail
     * (the quest and the claim form's brand names moved behind the ports in
     * #6463 Part 18).
     */
    function serviceOver(models: {
      offers?: unknown;
      categories?: unknown;
      quests?: unknown;
    }): OfferService {
      const service = Object.create(OfferService.prototype) as OfferService;
      Object.assign(service as unknown as Row, {
        // No step here reads a member's links.
        catalogueRead: new MongoOfferCatalogueReadAdapter(
          (models.offers ?? offers) as never,
          (models.quests ?? quests) as never,
          {} as never,
        ),
        // The claim form's linked brand names (#6463 Part 18).
        brandNames: new MongoBrandNameLookupAdapter(
          MongoBrandReadAdapter.forPublicReads(brands as never),
        ),
        categoryRead: new MongoOfferCategoryReadAdapter(
          (models.categories ?? categories) as never,
        ),
        // The coupons the brand card tags read (#6463 Part 13).
        couponRead: new MongoOfferCouponReadAdapter(
          coupons as never,
          (models.offers ?? offers) as never,
        ),
        // The linked-brand card read (#6463): only the offer and brand
        // models are read here.
        publicCms: new MongoOfferPublicCmsReadAdapter(
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          (models.offers ?? offers) as never,
          MongoBrandReadAdapter.forPublicReads(brands as never),
          {} as never,
        ),
        couponModel: coupons,
      });
      return service;
    }

    /**
     * The summary and the order of its items. `toStrictEqual` ignores the
     * order of an object's keys and the response does not, so the order is
     * recorded as a list too.
     */
    function summaryWithItemOrder(search: string): Promise<unknown> {
      return caught(async () => {
        const answer = await serviceOver({}).getAdminCategoryListSummary(
          search,
          NOW,
        );
        return { answer, itemOrder: Object.keys(answer.summary.items) };
      });
    }

    async function load(
      options: { offers?: 'all' | 'none'; quests?: keyof typeof QUESTS } = {},
    ): Promise<void> {
      await offers.collection.deleteMany({});
      if (options.offers !== 'none') await offers.collection.insertMany(OFFERS);
      await quests.collection.deleteMany({});
      const rows = QUESTS[options.quests ?? 'tasks'];
      if (rows.length > 0) await quests.collection.insertMany(rows);
    }

    beforeAll(async () => {
      autoTags = process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
      delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
      jest.useFakeTimers({
        now: NOW,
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
      const database = `recorded_offer_catalogue_reads_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      categories = connection.model(Category.name, CategorySchema);
      quests = connection.model(Quest.name, QuestSchema);
      brands = connection.model(Brand.name, BrandSchema);
      coupons = connection.model(Coupon.name, CouponSchema);
      for (const model of [offers, categories, quests, brands, coupons]) {
        await model.createCollection();
        // The server's own unique indexes refuse a seed the real collection
        // could not hold (`{ source, offer_id }`, the category name).
        await model.createIndexes();
      }
      const names = [offers, categories, quests, brands, coupons]
        .map((ready) => `${ready.modelName}:${ready.collection.name}`)
        .sort();
      for (const required of [
        'Brand:brands',
        'Category:categories',
        'Coupon:coupons',
        'Offer:offers',
        'Quest:quests',
      ]) {
        if (!names.includes(required)) {
          throw new Error(`Expected ${required}. Models: ${names.join(', ')}`);
        }
      }
      await categories.collection.insertMany(CATEGORIES);
      await brands.collection.insertMany(BRANDS);
      await coupons.collection.insertMany(COUPONS);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      if (autoTags === undefined)
        delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
      else process.env.AUTO_BRAND_CARD_TAGS_ENABLED = autoTags;
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    it('records the extra-store list', async () => {
      await replay(
        '01-extra-store-offers',
        'findAllExtra',
        () => caught(() => serviceOver({}).findAllExtra()),
        () => load(),
      );
      await replay(
        '02-extra-store-none',
        'findAllExtra:none',
        () => caught(() => serviceOver({}).findAllExtra()),
        () => load({ offers: 'none' }),
      );
      await replay('03-extra-store-store-down', 'findAllExtra:store-down', () =>
        caught(() => serviceOver({ offers: storeDown() }).findAllExtra()),
      );
      await replay(
        '30-extra-store-auto-tags-on',
        'findAllExtra:auto-tags',
        () => withAutoTags(() => serviceOver({}).findAllExtra()),
        () => load(),
      );
    });

    it('records the public category list', async () => {
      await replay(
        '04-category-list',
        'getCategoryList:',
        () => caught(() => serviceOver({}).getCategoryList('')),
        () => load(),
      );
      await replay('05-category-list-search', 'getCategoryList:food', () =>
        caught(() => serviceOver({}).getCategoryList('food')),
      );
      await replay(
        '06-category-list-search-is-literal',
        'getCategoryList:health+',
        () => caught(() => serviceOver({}).getCategoryList('health+')),
      );
      await replay(
        '07-category-list-search-is-not-trimmed',
        'getCategoryList: food',
        () => caught(() => serviceOver({}).getCategoryList(' food')),
      );
      await replay('08-category-list-none', 'getCategoryList:zzz', () =>
        caught(() => serviceOver({}).getCategoryList('zzz')),
      );
      await replay('09-category-list-store-down', 'getCategoryList:down', () =>
        caught(() =>
          serviceOver({ categories: storeDown() }).getCategoryList(''),
        ),
      );
    });

    it('records the admin category list', async () => {
      await replay('10-admin-category-list', 'getAdminCategoryList:', () =>
        caught(() => serviceOver({}).getAdminCategoryList('')),
      );
      await replay(
        '11-admin-category-list-search',
        'getAdminCategoryList:f',
        () => caught(() => serviceOver({}).getAdminCategoryList('f')),
      );
      await replay(
        '12-admin-category-list-store-down',
        'getAdminCategoryList:down',
        () =>
          caught(() =>
            serviceOver({ categories: storeDown() }).getAdminCategoryList(''),
          ),
      );
    });

    it('records the admin category summary', async () => {
      await replay(
        '13-admin-category-summary',
        'getAdminCategoryListSummary:',
        () => summaryWithItemOrder(''),
      );
      await replay(
        '14-admin-category-summary-search',
        'getAdminCategoryListSummary:fash',
        () => summaryWithItemOrder('fash'),
      );
      await replay(
        '15-admin-category-summary-no-category',
        'getAdminCategoryListSummary:zzz',
        () =>
          caught(() => serviceOver({}).getAdminCategoryListSummary('zzz', NOW)),
      );
      await replay(
        '16-admin-category-summary-category-read-down',
        'getAdminCategoryListSummary:category-down',
        () =>
          caught(() =>
            serviceOver({
              categories: storeDown(),
            }).getAdminCategoryListSummary('', NOW),
          ),
      );
      await replay(
        '17-admin-category-summary-count-down',
        'getAdminCategoryListSummary:count-down',
        () =>
          caught(() =>
            serviceOver({
              offers: storeDown(),
            }).getAdminCategoryListSummary('', NOW),
          ),
      );
    });

    it('records the claim-brand options', async () => {
      await replay('18-claim-brands-all', 'listClaimBrandOptions:', () =>
        caught(() => serviceOver({}).listClaimBrandOptions()),
      );
      await replay('19-claim-brands-th', 'listClaimBrandOptions:TH', () =>
        caught(() => serviceOver({}).listClaimBrandOptions('TH')),
      );
      await replay('20-claim-brands-vn', 'listClaimBrandOptions:VN', () =>
        caught(() => serviceOver({}).listClaimBrandOptions('VN')),
      );
      await replay(
        '21-claim-brands-lowercase-country',
        'listClaimBrandOptions:vn',
        () => caught(() => serviceOver({}).listClaimBrandOptions('vn')),
      );
      await replay(
        '22-claim-brands-unknown-country',
        'listClaimBrandOptions:ZZ',
        () => caught(() => serviceOver({}).listClaimBrandOptions('ZZ')),
      );
      await replay(
        '23-claim-brands-store-down',
        'listClaimBrandOptions:down',
        () =>
          caught(() =>
            serviceOver({ offers: storeDown() }).listClaimBrandOptions('TH'),
          ),
      );
    });

    it('records the extra-point list', async () => {
      await replay(
        '24-extra-point-quest-tasks',
        'getOfferExtraPoint:tasks',
        () => caught(() => serviceOver({}).getOfferExtraPoint()),
        () => load({ quests: 'tasks' }),
      );
      await replay(
        '25-extra-point-no-quest-legacy-fallback',
        'getOfferExtraPoint:none',
        () => caught(() => serviceOver({}).getOfferExtraPoint()),
        () => load({ quests: 'none' }),
      );
      await replay(
        '26-extra-point-task-v2-quest-without-tasks',
        'getOfferExtraPoint:task_v2',
        () => caught(() => serviceOver({}).getOfferExtraPoint()),
        () => load({ quests: 'taskV2Empty' }),
      );
      await replay(
        '27-extra-point-quest-without-usable-tasks',
        'getOfferExtraPoint:no-brand-tasks',
        () => caught(() => serviceOver({}).getOfferExtraPoint()),
        () => load({ quests: 'noBrandTasks' }),
      );
      await replay(
        '28-extra-point-task-offers-store-down',
        'getOfferExtraPoint:task-offers-down',
        () =>
          caught(() =>
            serviceOver({ offers: storeDown() }).getOfferExtraPoint(),
          ),
        () => load({ quests: 'tasks' }),
      );
      await replay(
        '31-extra-point-auto-tags-on',
        'getOfferExtraPoint:auto-tags',
        () => withAutoTags(() => serviceOver({}).getOfferExtraPoint()),
        () => load({ quests: 'none' }),
      );
      await replay(
        '29-extra-point-legacy-offers-store-down',
        'getOfferExtraPoint:legacy-down',
        () =>
          caught(() =>
            serviceOver({ offers: storeDown() }).getOfferExtraPoint(),
          ),
        () => load({ quests: 'none' }),
      );
    });
  },
);

/**
 * The category summary counts every listed category at once, so those
 * `aggregate` commands start in no fixed order. A step lists its other
 * commands in the order they were sent and its aggregates after them, sorted.
 */
function settled(source: EffectSource): EffectSource {
  const isAggregate = (entry: unknown): boolean =>
    typeof entry === 'string'
      ? entry.startsWith('{"aggregate":')
      : (entry as { op?: unknown }).op === 'aggregate';
  return {
    begin: () => source.begin(),
    async end() {
      const entries = (await source.end()) as unknown[];
      const aggregates = entries
        .filter(isAggregate)
        .sort((left, right) =>
          JSON.stringify(left) < JSON.stringify(right) ? -1 : 1,
        );
      return [...entries.filter((entry) => !isAggregate(entry)), ...aggregates];
    },
  };
}

/**
 * Every driver command against `collections` during one recorded step, whole
 * and in the order the keys were sent, as a string. A `Map` (the driver's own
 * `sort`) is read in its order, an ObjectId and a date keep their type, a
 * pattern is printed as its source and flags, and an `undefined` field is
 * kept as a marker instead of vanishing.
 */
function exactCommandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: string[] = [];
  const names = new Set(collections);
  const dropped = new Set(['lsid', 'txnNumber', '$clusterTime', '$db']);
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
        const target = event.command[event.commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.command)) {
          if (!dropped.has(key)) kept[key] = value;
        }
        seen.push(JSON.stringify(exact(kept)));
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

function exact(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $flags: value.flags };
  }
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([key, inner]) => [String(key), exact(inner)]),
    );
  }
  if (Array.isArray(value)) return value.map(exact);
  if (value !== null && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      pattern?: string;
      options?: string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (bson._bsontype === 'BSONRegExp') {
      return { $regex: bson.pattern ?? '', $flags: bson.options ?? '' };
    }
    if (typeof bson._bsontype === 'string') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, exact(inner)]),
    );
  }
  return value;
}

/** The service call with the automatic brand card tags switched on. */
async function withAutoTags(run: () => Promise<unknown>): Promise<unknown> {
  process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '1';
  try {
    return await caught(run);
  } finally {
    delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
  }
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * A model whose every read fails, as a database that is down. Any chain of
 * `select`, `sort`, `maxTimeMS` and `lean` ends in the failure when it is
 * awaited or `exec()` is called.
 */
function storeDown(): unknown {
  const failure = () => Promise.reject(new Error('store down'));
  const query: Record<string, unknown> = {
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  for (const method of ['select', 'sort', 'maxTimeMS', 'lean', 'limit']) {
    query[method] = () => query;
  }
  return {
    find: () => query,
    findOne: () => query,
    countDocuments: () => query,
  };
}
