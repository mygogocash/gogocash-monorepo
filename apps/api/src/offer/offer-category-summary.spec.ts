import { Types } from 'mongoose';

import { MongoOfferBrowseReadAdapter } from './offer-browse-read.mongo.adapter';
import { MongoOfferCatalogueReadAdapter } from './offer-catalogue-read.mongo.adapter';
import { MongoOfferCategoryReadAdapter } from './offer-category-read.mongo.adapter';
import { OfferService } from './offer.service';

/*
 * #4361 (BE-02, pages 33 and 38): per category the admin list shows, its live
 * brands and the live brands on its terms. The fake collections evaluate the
 * very filters the service sends (and throw on any operator they do not
 * know), so each test runs the real filters over stored rows, and the admin
 * category list and the customer browse run over the same rows.
 */

type Row = Record<string, unknown>;
type Counts = { brands: number; terms_brands: number };

const NOW = new Date('2026-10-30T09:00:00.000Z');
const ASOF = '2026-10-30T09:00:00.000Z';

const hex = (tail: string) => `66${'0'.repeat(20)}${tail}`;
const [C1, C2, C3, C4, C5] = ['c1', 'c2', 'c3', 'c4', 'c5'].map(hex);
const category = (id: string, fields: Row): Row => ({
  _id: new Types.ObjectId(id),
  ...fields,
});

const CATEGORIES: Row[] = [
  category(C1, { name: 'Food', lifecycle_status: 'active', icon_key: 'food' }),
  // Legacy: no lifecycle field, which the list reads as active.
  category(C2, { name: 'Fashion', icon_key: 'fashion' }),
  category(C3, { name: 'Travel', lifecycle_status: 'active' }),
  category(C4, { name: 'Health+Beauty', lifecycle_status: 'active' }),
  // Retired: the list hides it.
  category(C5, { name: 'Seafood', lifecycle_status: 'retired' }),
];

const shownLabel = (text: string) => ({
  offer_display_tags: {
    brand_category_enabled: true,
    brand_category_label: text,
  },
});
const hiddenLabel = (text: string) => ({
  offer_display_tags: {
    brand_category_enabled: false,
    brand_category_label: text,
  },
});

const OFFERS: Row[] = [
  { offer_name: 'Rice Bowl', categories: 'Food' },
  { offer_name: 'Fish Market', categories: 'Seafood & Drinks' },
  {
    offer_name: 'Mall One',
    categories: 'Marketplace',
    ...shownLabel('Fashion'),
  },
  {
    offer_name: 'Noodle Bar',
    categories: 'Food',
    policy_category_id: 'custom',
  },
  { offer_name: 'Pizza Hub', categories: 'Food', policy_category_id: C2 },
  { offer_name: 'Closed Cafe', categories: 'Food', disabled: true },
  { offer_name: 'New Bistro', categories: 'Food', status: 'pending_review' },
  { offer_name: 'Old Boutique', categories: 'Fashion', status: 'rejected' },
  {
    offer_name: 'Hidden Wear',
    categories: 'Fashion',
    partner_availability: 'unavailable',
  },
  { offer_name: 'Social Shop', categories: 'Fashion', cashback_allowed: false },
  {
    offer_name: 'Denim Co',
    categories: 'fashion ',
    status: 'approved',
    policy_category_id: '',
  },
  {
    offer_name: 'Gadget Hall',
    categories: 'Electronics',
    ...hiddenLabel('Food'),
  },
  { offer_name: 'Glow Lab', categories: 'Health+Beauty' },
  { offer_name: 'Healthy Me', categories: 'HealthBeauty' },
  {
    offer_name: 'Trip Planner',
    categories: 'Travel',
    disabled: true,
    policy_category_id: C3,
  },
  { offer_name: 'Food Court', categories: 'Food', ...shownLabel('Fashion') },
  { offer_name: 'Sushi Go', categories: 'Food', policy_category_id: C5 },
  { offer_name: 'Skin Studio', categories: 'health+beauty' },
].map((row, index) => ({
  _id: new Types.ObjectId(hex(`${index + 10}`)),
  ...row,
}));

// Per listed category, no search. brands: what the customer browse lists for
// it. terms_brands: whose terms are its terms.
const ALL: Record<string, { counts: Counts }> = {
  [C1]: { counts: { brands: 6, terms_brands: 2 } },
  [C2]: { counts: { brands: 3, terms_brands: 4 } },
  [C3]: { counts: { brands: 0, terms_brands: 0 } },
  [C4]: { counts: { brands: 2, terms_brands: 2 } },
};

// As MongoDB: a dotted path reads into sub-documents.
const read = (row: Row, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Row)[key]
          : undefined,
      row,
    );

// As MongoDB: null in a filter also matches a missing field.
const same = (value: unknown, wanted: unknown): boolean =>
  wanted === null ? value === null || value === undefined : value === wanted;

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Row[]).every((part) => matches(row, part));
    }
    if (key === '$or') {
      return (condition as Row[]).some((part) => matches(row, part));
    }
    if (condition instanceof RegExp) {
      throw new Error(`fake: unsupported bare regex on ${key}`);
    }
    const value = read(row, key);
    if (condition === null || typeof condition !== 'object') {
      return same(value, condition);
    }
    const operators = condition as Row;
    return Object.entries(operators).every(([op, arg]) => {
      switch (op) {
        case '$in':
          return (arg as unknown[]).some((item) => same(value, item));
        case '$nin':
          return !(arg as unknown[]).some((item) => same(value, item));
        case '$ne':
          return !same(value, arg);
        case '$exists':
          return (value !== undefined) === arg;
        case '$regex':
          return (
            typeof value === 'string' &&
            new RegExp(arg as string, String(operators.$options ?? '')).test(
              value,
            )
          );
        case '$options':
          return true;
        case '$not':
          return !(typeof value === 'string' && (arg as RegExp).test(value));
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

type Query<T> = {
  bound?: number;
  fields?: string;
  maxTimeMS: jest.Mock;
  select: jest.Mock;
  lean: jest.Mock;
  sort: jest.Mock;
  skip: jest.Mock;
  limit: jest.Mock;
  exec: () => Promise<T>;
  then: (
    onFulfilled?: (value: T) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => Promise<unknown>;
};

// What a Mongoose query answers: maxTimeMS() records the bound, select()
// keeps the named fields (and _id) as a lean read does, the other steps
// return the query, and the query runs on exec() or when it is awaited.
function query<T>(answer: (fields?: string) => Promise<T>): Query<T> {
  const q = {} as Query<T>;
  const self = () => q;
  Object.assign(q, {
    maxTimeMS: jest.fn((ms: number) => {
      q.bound = ms;
      return q;
    }),
    select: jest.fn((fields: unknown) => {
      if (typeof fields === 'string') q.fields = fields;
      return q;
    }),
    lean: jest.fn(self),
    sort: jest.fn(self),
    skip: jest.fn(self),
    limit: jest.fn(self),
    exec: () => answer(q.fields),
    then: (
      onFulfilled?: (value: T) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => answer(q.fields).then(onFulfilled, onRejected),
  });
  return q;
}

const project = (row: Row, fields?: string): Row => {
  if (!fields) return { ...row };
  const keep = new Set(['_id', ...fields.split(/\s+/)]);
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.has(key)),
  );
};

function makeService(categories: Row[] = CATEGORIES, offers: Row[] = OFFERS) {
  const rowsOf = (rows: Row[], filter: Row) =>
    rows.filter((row) => matches(row, filter));
  const categoryModel = {
    find: jest.fn((filter: Row) =>
      query(async (fields) =>
        rowsOf(categories, filter).map((row) => project(row, fields)),
      ),
    ),
  };
  const offerModel = {
    find: jest.fn((filter: Row) =>
      query(async (fields) =>
        rowsOf(offers, filter).map((row) => project(row, fields)),
      ),
    ),
    countDocuments: jest.fn((filter: Row) =>
      query(async () => rowsOf(offers, filter).length),
    ),
  };
  const service = Object.create(OfferService.prototype) as OfferService;
  // The stand-in models sit under the real adapters, so what these tests see
  // of each call is what the adapters send (#6463 Part 9).
  Object.assign(service as unknown as Row, {
    categoryModel,
    offerModel,
    categoryRead: new MongoOfferCategoryReadAdapter(categoryModel as never),
    // The quest and link models (#6463 Part 18) are never read here.
    catalogueRead: new MongoOfferCatalogueReadAdapter(
      offerModel as never,
      {} as never,
      {} as never,
    ),
    browseRead: new MongoOfferBrowseReadAdapter(offerModel as never),
  });
  return { service, categoryModel, offerModel };
}

const itemsOf = async (service: OfferService, search: string) =>
  (await service.getAdminCategoryListSummary(search, NOW)).summary.items;

describe('OfferService.getAdminCategoryListSummary (#4361)', () => {
  it('answers one block: per listed category, its live brands and the live brands on its terms', async () => {
    const { service } = makeService();
    const answer = await service.getAdminCategoryListSummary('', NOW);
    expect(answer).toEqual({
      summary: { counts: {}, totals: {}, items: ALL, asOf: ASOF },
    });
    expect(Object.keys(answer.summary)).toEqual([
      'counts',
      'totals',
      'items',
      'asOf',
    ]);
    for (const item of Object.values(answer.summary.items)) {
      expect(Object.keys(item.counts)).toEqual(['brands', 'terms_brands']);
    }
  });

  const SEARCHES: Array<[string, string, string[]]> = [
    ['no search', '', [C1, C2, C3, C4]],
    ['a part of a name', 'f', [C1, C2]],
    ['another case', 'FOOD', [C1]],
    ['a regex character, read literally', '+', [C4]],
    ['nothing matching', 'zz', []],
    ['a search with a space, never trimmed', ' Food', []],
  ];

  it.each(SEARCHES)(
    'lists exactly the rows the admin list shows, zeros included (%s)',
    async (_label, search, ids) => {
      const { service } = makeService();
      const rows = await service.getAdminCategoryList(search);
      const items = await itemsOf(service, search);
      expect(rows.map((row) => String(row._id))).toEqual(ids);
      expect(Object.keys(items)).toEqual(ids);
      for (const id of ids) expect(items[id]).toEqual(ALL[id]);
    },
  );

  const BROWSED: Array<[string, string]> = [
    ['Food', C1],
    ['Fashion', C2],
    ['Travel', C3],
    ['Health+Beauty', C4],
  ];

  it('lists the summary items, as the admin list lists the categories, in display order: placed by sort_order, then the unplaced oldest first', async () => {
    // Stored out of display order: a placed row, a placed row with the lower
    // index, then two unplaced rows, the newer one first.
    const stored = [
      category(C1, { name: 'Food', lifecycle_status: 'active', sort_order: 2 }),
      category(C2, {
        name: 'Fashion',
        lifecycle_status: 'active',
        sort_order: 0,
      }),
      category(C3, {
        name: 'Travel',
        lifecycle_status: 'active',
        createdAt: new Date('2026-02-01T00:00:00.000Z'),
      }),
      category(C4, {
        name: 'Health+Beauty',
        lifecycle_status: 'active',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ];
    const { service } = makeService(stored);

    const rows = await service.getAdminCategoryList('');
    const items = await itemsOf(service, '');

    const displayOrder = [C2, C1, C4, C3];
    expect(rows.map((row) => String(row._id))).toEqual(displayOrder);
    expect(Object.keys(items)).toEqual(displayOrder);
  });

  it.each(BROWSED)(
    'counts the brands of %s with the very filter, and to the very total, of the customer browse',
    async (name, id) => {
      const counted = makeService();
      const items = await itemsOf(counted.service, '');
      const browsed = makeService();
      const page = await browsed.service.findAll(1, 100, '', name);
      // Two counts per listed category, in list order: brands, then terms.
      const index = Object.keys(items).indexOf(id);
      expect(
        counted.offerModel.countDocuments.mock.calls[index * 2][0],
      ).toEqual(browsed.offerModel.countDocuments.mock.calls[0][0]);
      expect(items[id].counts.brands).toBe(page.total);
    },
  );

  it('reads the categories once and two counts per listed category, every read bounded at 5 s', async () => {
    const { service, categoryModel, offerModel } = makeService();
    await service.getAdminCategoryListSummary('Health', NOW);
    expect(categoryModel.find.mock.calls).toEqual([
      [
        {
          $or: [
            { lifecycle_status: 'active' },
            { lifecycle_status: { $exists: false } },
          ],
          name: { $regex: 'Health', $options: 'i' },
        },
      ],
    ]);
    const categoryRead = categoryModel.find.mock.results[0].value;
    // #4216: summary stays in the same visual order as the category lists,
    // so the read also pulls sort_order and createdAt for the display sort.
    expect(categoryRead.select).toHaveBeenCalledWith(
      '_id name sort_order createdAt',
    );
    expect(categoryRead.bound).toBe(5_000);
    const live = {
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
      cashback_allowed: { $ne: false },
    };
    const inName = { $regex: 'Health\\+Beauty', $options: 'i' };
    const sameName = { $regex: '^\\s*Health\\+Beauty\\s*$', $options: 'i' };
    expect(offerModel.countDocuments.mock.calls).toEqual([
      [
        {
          ...live,
          $and: [
            {
              $or: [
                { categories: inName },
                {
                  'offer_display_tags.brand_category_enabled': true,
                  'offer_display_tags.brand_category_label': inName,
                },
              ],
            },
          ],
        },
      ],
      [
        {
          ...live,
          $and: [
            {
              $or: [
                { policy_category_id: C4 },
                {
                  policy_category_id: { $in: [null, ''] },
                  $or: [
                    { 'offer_display_tags.brand_category_label': sameName },
                    {
                      'offer_display_tags.brand_category_label': {
                        $not: /\S/,
                      },
                      categories: sameName,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    ]);
    expect(
      offerModel.countDocuments.mock.results.map(({ value }) => value.bound),
    ).toEqual([5_000, 5_000]);
    expect(offerModel.find).not.toHaveBeenCalled();
    // A cap on the category read or on a count would pass every other test:
    // the fakes answer the full rows whatever the options.
    for (const read of [
      categoryRead,
      ...offerModel.countDocuments.mock.results.map(({ value }) => value),
    ]) {
      expect(read.limit).not.toHaveBeenCalled();
      expect(read.skip).not.toHaveBeenCalled();
    }
  });

  const LIVE_CASES: Array<[string, Row, number]> = [
    ['a legacy brand with no status: live', {}, 1],
    ['an approved brand: live', { status: 'approved' }, 1],
    ['switched off', { disabled: true }, 0],
    ['waiting for review', { status: 'pending_review' }, 0],
    ['rejected', { status: 'rejected' }, 0],
    ['hidden by the partner', { partner_availability: 'unavailable' }, 0],
    ['no cashback allowed by the partner', { cashback_allowed: false }, 0],
  ];

  it.each(LIVE_CASES)(
    'counts only live brands, on both counts (%s)',
    async (_label, fields, expected) => {
      const { service } = makeService(CATEGORIES, [
        {
          _id: new Types.ObjectId(hex('d1')),
          offer_name: 'Rice Bowl',
          categories: 'Food',
          ...fields,
        },
      ]);
      await expect(itemsOf(service, 'Food')).resolves.toEqual({
        [C1]: { counts: { brands: expected, terms_brands: expected } },
      });
    },
  );

  const TERMS: Array<[string, Row, number, number]> = [
    [
      'picked as "Category template": the picked category, not its own',
      { categories: 'Food', policy_category_id: C2 },
      0,
      1,
    ],
    [
      'no pick: its own category, by the whole name, any case, trimmed',
      { categories: ' FOOD ' },
      1,
      0,
    ],
    [
      'an empty pick is no pick',
      { categories: 'Food', policy_category_id: '' },
      1,
      0,
    ],
    [
      'no pick: the GoGoCash label decides, even when it is not shown',
      { categories: 'Electronics', ...hiddenLabel('Food') },
      1,
      0,
    ],
    [
      'no pick: a set label wins over the partner category',
      { categories: 'Food', ...shownLabel('Fashion') },
      0,
      1,
    ],
    [
      'no pick: a partner category that only contains the name is not this one',
      { categories: 'Seafood & Drinks' },
      0,
      0,
    ],
    [
      'custom terms count under no category',
      { categories: 'Food', policy_category_id: 'custom' },
      0,
      0,
    ],
    [
      'no pick: a cleared label (stored as an empty string) falls back to the partner category',
      { categories: 'Food', ...hiddenLabel('') },
      1,
      0,
    ],
    [
      'a null pick is no pick',
      { categories: 'Food', policy_category_id: null },
      1,
      0,
    ],
    [
      'a pick of a category the list hides counts under no listed one',
      { categories: 'Food', policy_category_id: C5 },
      0,
      0,
    ],
  ];

  it.each(TERMS)('terms_brands: %s', async (_label, fields, food, fashion) => {
    const { service } = makeService(CATEGORIES, [
      { _id: new Types.ObjectId(hex('d2')), offer_name: 'Brand', ...fields },
    ]);
    const items = await itemsOf(service, '');
    expect(items[C1].counts.terms_brands).toBe(food);
    expect(items[C2].counts.terms_brands).toBe(fashion);
    expect(items[C3].counts.terms_brands + items[C4].counts.terms_brands).toBe(
      0,
    );
  });

  const TIMEOUTS: Array<[string, number]> = [
    ['the category read', -1],
    ['a brands count', 0],
    ['a terms count', 1],
  ];

  it.each(TIMEOUTS)(
    'a read that times out (%s) fails the summary instead of answering a zero',
    async (_label, failing) => {
      const { service, categoryModel, offerModel } = makeService();
      const timedOut = new Error('operation exceeded time limit');
      const failed = () => query<never>(() => Promise.reject(timedOut));
      if (failing < 0) {
        categoryModel.find.mockImplementation(failed);
      } else {
        const counted = offerModel.countDocuments.getMockImplementation();
        let call = 0;
        offerModel.countDocuments.mockImplementation((filter: Row) =>
          call++ === failing ? failed() : counted(filter),
        );
      }
      await expect(service.getAdminCategoryListSummary('', NOW)).rejects.toBe(
        timedOut,
      );
    },
  );
});
