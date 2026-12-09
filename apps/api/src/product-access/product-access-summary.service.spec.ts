import { ForbiddenException } from '@nestjs/common';
import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from '@gogocash/contracts';

import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';
import { MongoAppChromeAdapter } from '../app-chrome/app-chrome.mongo.adapter';
import { AppChromeService } from '../app-chrome/app-chrome.service';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { MongoProductAccessAdapter } from './product-access.mongo.adapter';

/*
 * #4361 (BE-02, page 29): the reach behind the Product access confirm. The
 * switches are read through the real AppChromeService over a fake
 * market_app_chrome store and a fake country registry, so a product is on
 * in a country by the rule the admin panel uses. The fake users store
 * evaluates the `$match` each read sends, with MongoDB's rules for the
 * operators used (any other operator throws), and groups by the field the
 * `$group` names, a missing field under null as MongoDB does. Every
 * aggregate call, option and chained method is recorded for the reads pin.
 */

type Row = Record<string, unknown>;
type Product = 'spend' | 'compare';
type Reach = { spend: number; compare: number };

const NOW = new Date('2026-10-15T05:00:00.000Z');
const REGISTERED = ['LA', 'PH', 'SG', 'TH', 'VN'];
const GROUP = { $group: { _id: '$market', count: { $sum: 1 } } };
const BOUND = { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS };
const TIMED_OUT = Object.assign(new Error('operation exceeded time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});

const countryAccess = (codes: string[]): AdminGeoAccess => ({
  scope: { kind: 'country', countryCodes: codes },
  countrySet: codes,
});
// A region resolves to the union of its countries (`resolveCountrySet`).
const regionAccess = (slug: string, codes: string[]): AdminGeoAccess => ({
  scope: { kind: 'region', regionIds: [slug] },
  countrySet: codes,
});
const TH_ONLY = countryAccess(['TH']);
const VN_ONLY = countryAccess(['VN']);
const KH_ONLY = countryAccess(['KH']);
const TH_AND_VN = countryAccess(['TH', 'VN']);
const TH_AND_PH = countryAccess(['TH', 'PH']);
const EMPTY_COUNTRY = countryAccess([]);
const SEA = regionAccess('sea', ['TH', 'VN', 'PH', 'LA']);
const GULF = regionAccess('gulf', ['TH', 'KH']);
const MEKONG = regionAccess('mekong', ['VN', 'LA']);
const GONE_REGION = regionAccess('gone', []);

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    const value = row[key];
    // As MongoDB: `{ field: null }` also matches a missing field.
    if (condition === null) return value == null;
    if (typeof condition !== 'object' || condition instanceof Date) {
      return value === condition;
    }
    return Object.entries(condition as Row).every(([op, arg]) => {
      const time = value instanceof Date ? value.getTime() : undefined;
      const bound = arg instanceof Date ? arg.getTime() : undefined;
      switch (op) {
        case '$ne':
          // As MongoDB: `$ne` also matches a missing field.
          return value !== arg;
        case '$in':
          // As MongoDB: null in `$in` also matches a missing field.
          return (arg as unknown[]).some((item) =>
            item === null ? value == null : value === item,
          );
        case '$exists':
          return (value !== undefined) === arg;
        case '$gt':
          return time !== undefined && bound !== undefined && time > bound;
        case '$gte':
          return time !== undefined && bound !== undefined && time >= bound;
        case '$lt':
          return time !== undefined && bound !== undefined && time < bound;
        case '$lte':
          return time !== undefined && bound !== undefined && time <= bound;
        default:
          throw new Error(`fake: unsupported operator ${op}`);
      }
    });
  });
}

const CHAIN_METHODS = [
  'option',
  'allowDiskUse',
  'limit',
  'skip',
  'sort',
  'read',
  'hint',
  'session',
];

/*
 * What `Model.aggregate(pipeline, options)` answers: an Aggregate whose
 * `exec()` resolves `{ _id, count }` per group. Any chained method is
 * recorded (and is otherwise a no-op), so the reads pin sees it.
 */
function countModel(rows: Row[]) {
  const chains: string[][] = [];
  let open = true;
  const aggregate = jest.fn((pipeline: Row[], _options?: Row) => {
    if (!open) throw new Error('a refused admin was counted');
    const calls: string[] = [];
    chains.push(calls);
    const query: Record<string, unknown> = {};
    for (const method of CHAIN_METHODS) {
      query[method] = () => {
        calls.push(method);
        return query;
      };
    }
    query.exec = async () => {
      calls.push('exec');
      const [match, group, ...rest] = pipeline;
      const spec = (group?.$group ?? {}) as Row;
      const id = spec._id;
      if (
        rest.length > 0 ||
        !match?.$match ||
        typeof id !== 'string' ||
        !id.startsWith('$') ||
        JSON.stringify(spec.count) !== JSON.stringify({ $sum: 1 })
      ) {
        throw new Error('fake: unexpected pipeline');
      }
      const field = id.slice(1);
      const counted = new Map<unknown, number>();
      for (const row of rows) {
        if (!matches(row, match.$match as Row)) continue;
        const key = row[field] ?? null;
        counted.set(key, (counted.get(key) ?? 0) + 1);
      }
      return [...counted].map(([_id, count]) => ({ _id, count }));
    };
    return query;
  });
  return {
    model: { aggregate },
    aggregate,
    chains,
    setOpen: (value: boolean) => {
      open = value;
    },
  };
}

const on = (market: string, product: Product): Row => ({
  market,
  slot: `feature.${product}`,
  destination: 'live',
});
const off = (market: string, product: Product): Row => ({
  market,
  slot: `feature.${product}`,
  destination: 'hidden',
});

/*
 * GoGoSpend is on in TH; GoGoCompare in TH and VN. PH has GoGoSpend
 * recorded off, LA a value the switch does not know (read as off) and SG
 * another product's switch on: none of them is a country in reach.
 */
const SWITCHES: Row[] = [
  on('TH', 'spend'),
  on('TH', 'compare'),
  on('VN', 'compare'),
  off('PH', 'spend'),
  { market: 'LA', slot: 'feature.spend', destination: 'coming_soon' },
  { market: 'SG', slot: 'feature.golink', destination: 'live' },
];
// Both products on in TH only.
const TH_SWITCHES: Row[] = [on('TH', 'spend'), on('TH', 'compare')];
// GoGoCompare on in VN only; GoGoSpend recorded off in TH.
const VN_SWITCHES: Row[] = [on('VN', 'compare'), off('TH', 'spend')];
// Neither product on anywhere.
const NO_SWITCHES: Row[] = [off('TH', 'spend'), off('TH', 'compare')];
// GoGoSpend on in TH and PH; GoGoCompare in TH only.
const SPEND_WIDER: Row[] = [
  on('TH', 'spend'),
  on('PH', 'spend'),
  on('TH', 'compare'),
];
// GoGoSpend on in TH; GoGoCompare on nowhere.
const SPEND_ONLY: Row[] = [on('TH', 'spend'), off('TH', 'compare')];

const USERS: Row[] = [
  // TH: stored as 'TH', null, or with no market key at all.
  { market: 'TH', disabled: false }, // member
  {}, // member (no market, no disabled key)
  { market: null }, // member
  { market: 'TH', disabled: null }, // member
  { market: 'TH', country: 'VN' }, // member (placement, not phone country)
  { market: 'TH', disabled: true }, // switched off
  { market: null, disabled: true }, // switched off
  // VN
  { market: 'VN' }, // member
  { market: 'VN', country: 'TH' }, // member
  { market: 'VN', disabled: true }, // switched off
  // Countries where neither product is on.
  { market: 'PH' },
  { market: 'LA' },
  { market: 'SG', country: 'TH' },
  // Counted nowhere: not folded.
  { market: 'th' },
  { market: ' TH' },
  { market: '' },
  { market: 'XX' },
];
// TH has 5 members and VN 2: GoGoSpend (TH) reaches 5, GoGoCompare (TH, VN) 7.
const HQ_REACH: Reach = { spend: 5, compare: 7 };
const TH_REACH: Reach = { spend: 5, compare: 5 };
const VN_REACH: Reach = { spend: 0, compare: 2 };
const IN_TH_VN = ['TH', 'VN', null];
const IN_TH = ['TH', null];
const IN_VN = ['VN'];
const IN_PH_TH = ['PH', 'TH', null];

const itemsFor = (reach: Reach) => ({
  spend: { counts: { everyone_reach: reach.spend } },
  compare: { counts: { everyone_reach: reach.compare } },
});
const memberRead = (markets: unknown[]) => [
  [{ $match: { disabled: { $ne: true }, market: { $in: markets } } }, GROUP],
  BOUND,
];

function makeService(switches: Row[] = SWITCHES, users: Row[] = USERS) {
  // The market_app_chrome store behind the real AppChromeService. It models
  // `find().lean().exec()` only, so any other method throws.
  const chromeModel = {
    find: jest.fn(() => ({ lean: () => ({ exec: async () => switches }) })),
  };
  const countries = {
    list: jest.fn(async () => ({
      countries: REGISTERED.map((iso2) => ({ iso2 })),
    })),
  };
  const appChrome = new AppChromeService(
    new MongoAppChromeAdapter(chromeModel as never),
    {} as never,
    countries as never,
  );
  const userStore = countModel(users);
  const service = new ProductAccessSummaryService(
    appChrome,
    new MongoProductAccessAdapter(
      {} as never,
      {} as never,
      userStore.model as never,
    ),
  );
  return { service, appChrome, chromeModel, countries, userStore };
}

const itemsOf = async (
  service: ProductAccessSummaryService,
  access: AdminGeoAccess = HQ_ACCESS,
) => (await service.summary(access, NOW)).summary.items;

describe('ProductAccessSummaryService.summary (#4361)', () => {
  it('answers one block for head office: per product, the members in the countries where it is on, and the four keys only', async () => {
    const { service } = makeService();
    await expect(service.summary(HQ_ACCESS, NOW)).resolves.toEqual({
      summary: {
        counts: {},
        totals: {},
        items: itemsFor(HQ_REACH),
        asOf: '2026-10-15T05:00:00.000Z',
      },
    });
  });

  it('reads the switches as the admin panel resolves them: a lower-case market on a switch, and a country outside the registry with a switch on', async () => {
    const { service, appChrome } = makeService(
      [
        { market: 'vn', slot: 'feature.spend', destination: 'live' },
        on('MM', 'compare'),
      ],
      [{ market: 'VN' }, { market: 'MM' }, { market: 'MM' }, { market: 'TH' }],
    );
    const { chrome } = await appChrome.getView();
    expect(REGISTERED).not.toContain('MM');
    expect(chrome.VN.features.spend).toBe('live');
    expect(chrome.MM.features.compare).toBe('live');
    expect(await itemsOf(service)).toEqual(itemsFor({ spend: 1, compare: 2 }));
  });

  it('counts a member with no market, missing or null, under TH while TH is on; a lower-case, padded or blank market counts nowhere', async () => {
    const { service } = makeService(TH_SWITCHES, [
      { market: 'TH' },
      {},
      { market: null },
      { market: 'th' },
      { market: ' TH' },
      { market: '' },
    ]);
    expect(await itemsOf(service)).toEqual(itemsFor({ spend: 3, compare: 3 }));
  });

  it('counts no member with no market while TH is off', async () => {
    const { service, userStore } = makeService(VN_SWITCHES, [
      { market: 'VN' },
      {},
      { market: null },
      { market: 'TH' },
    ]);
    expect(await itemsOf(service)).toEqual(itemsFor({ spend: 0, compare: 1 }));
    expect(userStore.aggregate.mock.calls).toEqual([memberRead(IN_VN)]);
  });

  it('counts as members the accounts that can sign in: disabled true is left out; false, missing and null count', async () => {
    const { service } = makeService(TH_SWITCHES, [
      { market: 'TH', disabled: true },
      { market: 'TH', disabled: false },
      { market: 'TH' },
      { market: 'TH', disabled: null },
    ]);
    expect(await itemsOf(service)).toEqual(itemsFor({ spend: 3, compare: 3 }));
  });

  it('counts a member by placement market, never by phone country', async () => {
    const { service } = makeService(
      [on('TH', 'spend'), on('VN', 'compare')],
      [
        { market: 'TH', country: 'VN' },
        { market: 'TH', country: 'VN' },
        { market: 'VN', country: 'TH' },
        { market: 'PH', country: 'TH' },
      ],
    );
    expect(await itemsOf(service)).toEqual(itemsFor({ spend: 2, compare: 1 }));
  });

  it('answers 0 for a product on in no country and still counts the other', async () => {
    const { service, userStore } = makeService([
      off('TH', 'spend'),
      on('TH', 'compare'),
    ]);
    expect(await itemsOf(service)).toEqual(itemsFor({ spend: 0, compare: 5 }));
    expect(userStore.aggregate.mock.calls).toEqual([memberRead(IN_TH)]);
  });

  it('counts each product over its own countries: GoGoSpend over TH and PH, GoGoCompare over TH only', async () => {
    const { service, userStore } = makeService(SPEND_WIDER);
    expect(await itemsOf(service)).toEqual(itemsFor({ spend: 6, compare: 5 }));
    expect(userStore.aggregate.mock.calls).toEqual([memberRead(IN_PH_TH)]);
  });

  it('still reads the members when GoGoCompare is on nowhere: GoGoSpend answers its real count, GoGoCompare answers 0', async () => {
    const { service, userStore } = makeService(SPEND_ONLY);
    expect(await itemsOf(service)).toEqual(itemsFor({ spend: 5, compare: 0 }));
    expect(userStore.aggregate.mock.calls).toEqual([memberRead(IN_TH)]);
  });

  it('answers exactly 0, not NaN, for a product on in a country with no members', async () => {
    const { service } = makeService(
      [on('VN', 'spend'), on('TH', 'compare')],
      [{ market: 'TH' }],
    );
    const items = await itemsOf(service);
    expect(items.spend.counts.everyone_reach).toBe(0);
    expect(items.compare.counts.everyone_reach).toBe(1);
  });

  it.each([
    ['head office', HQ_ACCESS],
    ['a TH country admin', TH_ONLY],
    ['a region admin whose region lacks TH', MEKONG],
  ])(
    'answers 0 for both products to %s while neither is on anywhere, and counts no member',
    async (_label, access) => {
      const { service, userStore } = makeService(NO_SWITCHES);
      userStore.setOpen(false);
      expect(await itemsOf(service, access)).toEqual(
        itemsFor({ spend: 0, compare: 0 }),
      );
      expect(userStore.aggregate).not.toHaveBeenCalled();
    },
  );

  const SEES: Array<[string, Row[], AdminGeoAccess, Reach, unknown[]]> = [
    ['head office', SWITCHES, HQ_ACCESS, HQ_REACH, IN_TH_VN],
    ['a country admin with TH and VN', SWITCHES, TH_AND_VN, HQ_REACH, IN_TH_VN],
    [
      'a region admin whose region has TH and VN',
      SWITCHES,
      SEA,
      HQ_REACH,
      IN_TH_VN,
    ],
    [
      'a TH country admin while both are on in TH only',
      TH_SWITCHES,
      TH_ONLY,
      TH_REACH,
      IN_TH,
    ],
    [
      'a region admin whose region has TH, both on in TH only',
      TH_SWITCHES,
      SEA,
      TH_REACH,
      IN_TH,
    ],
    [
      'a region admin whose region lacks TH, GoGoCompare on in VN only',
      VN_SWITCHES,
      MEKONG,
      VN_REACH,
      IN_VN,
    ],
    [
      'a VN country admin, GoGoCompare on in VN only',
      VN_SWITCHES,
      VN_ONLY,
      VN_REACH,
      IN_VN,
    ],
    [
      'head office, GoGoCompare on in VN only',
      VN_SWITCHES,
      HQ_ACCESS,
      VN_REACH,
      IN_VN,
    ],
    [
      'a country admin with TH and PH, GoGoSpend on in both',
      SPEND_WIDER,
      TH_AND_PH,
      { spend: 6, compare: 5 },
      IN_PH_TH,
    ],
  ];

  it.each(SEES)(
    'gives %s the whole reach, read over the countries where a product is on',
    async (_label, switches, access, reach, markets) => {
      const { service, userStore } = makeService(switches);
      expect(await itemsOf(service, access)).toEqual(itemsFor(reach));
      expect(userStore.aggregate.mock.calls).toEqual([memberRead(markets)]);
    },
  );

  const REFUSES: Array<[string, Row[], AdminGeoAccess]> = [
    [
      'a TH country admin while GoGoCompare is also on in VN',
      SWITCHES,
      TH_ONLY,
    ],
    ['a VN country admin while both are on in TH', SWITCHES, VN_ONLY],
    ['a region admin whose region has TH but not VN', SWITCHES, GULF],
    ['a region admin whose region lacks TH', SWITCHES, MEKONG],
    ['a country admin with neither country', SWITCHES, KH_ONLY],
    ['a VN country admin while both are on in TH only', TH_SWITCHES, VN_ONLY],
    ['a TH country admin, GoGoCompare on in VN only', VN_SWITCHES, TH_ONLY],
    [
      'a TH country admin while GoGoSpend is also on in PH',
      SPEND_WIDER,
      TH_ONLY,
    ],
  ];

  it.each(REFUSES)(
    'refuses %s with 403 after reading the switches, before any member is counted',
    async (_label, switches, access) => {
      const { service, chromeModel, userStore } = makeService(switches);
      userStore.setOpen(false);
      const refused = service.summary(access, NOW);
      await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
      await expect(refused).rejects.toThrow(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
      expect(chromeModel.find).toHaveBeenCalledTimes(1);
      expect(userStore.aggregate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['an empty country assignment', EMPTY_COUNTRY],
    ['a region whose record is gone', GONE_REGION],
  ])('refuses %s with 403 before any read', async (_label, access) => {
    const { service, chromeModel, countries, userStore } = makeService();
    userStore.setOpen(false);
    const refused = service.summary(access, NOW);
    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refused).rejects.toThrow(ADMIN_V2_OUT_OF_SCOPE_MESSAGE);
    expect(chromeModel.find).not.toHaveBeenCalled();
    expect(countries.list).not.toHaveBeenCalled();
    expect(userStore.aggregate).not.toHaveBeenCalled();
  });

  it('makes two reads: the switches once, then one bounded member aggregate with no cap, sort or other option (reads pin)', async () => {
    expect(ADMIN_V2_SUMMARY_MAX_TIME_MS).toBe(5000);
    const { service, chromeModel, countries, userStore } = makeService();
    await service.summary(HQ_ACCESS, NOW);
    expect(chromeModel.find).toHaveBeenCalledTimes(1);
    expect(countries.list).toHaveBeenCalledTimes(1);
    expect(userStore.aggregate.mock.calls).toEqual([
      [
        [
          {
            $match: {
              disabled: { $ne: true },
              market: { $in: ['TH', 'VN', null] },
            },
          },
          { $group: { _id: '$market', count: { $sum: 1 } } },
        ],
        { maxTimeMS: 5000 },
      ],
    ]);
    expect(userStore.chains).toEqual([['exec']]);
  });

  it('a timed-out member read fails the call, never answers zeros', async () => {
    const { service, userStore } = makeService();
    userStore.aggregate.mockImplementationOnce(() => ({
      exec: () => Promise.reject(TIMED_OUT),
    }));
    await expect(service.summary(HQ_ACCESS, NOW)).rejects.toBe(TIMED_OUT);
  });

  it('fails the call when the switches cannot be read, before any member is counted', async () => {
    const { service, chromeModel, userStore } = makeService();
    const lost = new Error('market_app_chrome read failed');
    chromeModel.find.mockImplementationOnce(() => ({
      lean: () => ({ exec: () => Promise.reject(lost) }),
    }));
    await expect(service.summary(HQ_ACCESS, NOW)).rejects.toBe(lost);
    expect(userStore.aggregate).not.toHaveBeenCalled();
  });
});
