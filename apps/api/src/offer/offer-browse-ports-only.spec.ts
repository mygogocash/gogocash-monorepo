import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import type {
  OfferBrowseReadPort,
  OfferBrowseRow,
} from './offer-browse-read.port';
import type { OfferCategoryReadPort } from './offer-category-read.port';
import { MongoOfferSearchCatalogueReadAdapter } from './offer-search-catalogue-read.mongo.adapter';
import { OfferService } from './offer.service';

/**
 * #6463 Part 10: the browse list, its count, the dedupe candidates, the
 * mintability lookup, the shop page, the admin detail and the terms category
 * read through their ports and through nothing else. The service here holds no
 * offer model and no category model, so a read that skipped its port fails on
 * the missing model (a bypass that sent the same query and answered the same
 * JSON could not be told apart by any recording). The rule models stand in for
 * the three named exceptions (#6402): the ranking reads them through the
 * search-catalogue adapter.
 */
const id = (n: number) => `64c0${String(n).padStart(20, '0')}`;

type BrowsePort = {
  [Method in keyof OfferBrowseReadPort]: jest.Mock;
};

function ports(overrides: Partial<BrowsePort> = {}) {
  const browse: BrowsePort = {
    findMarketDedupeCandidates: jest.fn().mockResolvedValue([]),
    findPage: jest.fn().mockResolvedValue([]),
    countMatching: jest.fn().mockResolvedValue(0),
    findLiveOfferIds: jest.fn().mockResolvedValue([]),
    findPublicDetail: jest.fn().mockResolvedValue(null),
    findAdminDetail: jest.fn().mockResolvedValue(null),
    ...overrides,
  };
  const category = { findActiveByName: jest.fn().mockResolvedValue([]) };
  return { browse, category };
}

function serviceOver(
  p: ReturnType<typeof ports>,
  rules: {
    blacklist?: Array<{ term: string }>;
    boosts?: Array<Record<string, unknown>>;
    featured?: Array<{ term: string }>;
  } = {},
) {
  const service = Object.create(OfferService.prototype) as OfferService;
  const warn = jest.fn();
  // Every read of a rule collection (the three named exceptions) is counted.
  const ruleReads = jest.fn();
  Object.assign(service as unknown as Record<string, unknown>, {
    browseRead: p.browse as unknown as OfferBrowseReadPort,
    categoryRead: p.category as unknown as OfferCategoryReadPort,
    logger: { warn },
    // A registry that knows every source, so `can_mint` is the live ids alone.
    affiliateProviders: { providerFor: () => ({}) },
    searchCatalogue: new MongoOfferSearchCatalogueReadAdapter(
      {
        find: () => {
          ruleReads('blacklist');
          return { lean: async () => rules.blacklist ?? [] };
        },
      } as never,
      {
        find: () => {
          ruleReads('boost');
          return { lean: async () => rules.boosts ?? [] };
        },
      } as never,
      {
        find: () => {
          ruleReads('featured');
          return { sort: () => ({ lean: async () => rules.featured ?? [] }) };
        },
      } as never,
      {
        findMarketDedupeBrands: () => {
          throw new Error('unexpected Brand read');
        },
      },
    ),
  });
  return { service, warn, ruleReads };
}

const shop = (n: number, over: Record<string, unknown> = {}): OfferBrowseRow =>
  ({
    _id: id(n),
    offer_id: n,
    merchant_id: 1000 + n,
    source: 'involve',
    offer_name: `Shop ${n}`,
    offer_name_display: `Shop ${n}`,
    categories: 'Fashion',
    ...over,
  }) as OfferBrowseRow;

const idsOf = (data: unknown): string[] =>
  (data as Array<{ _id: string }>).map((row) => row._id);

describe('OfferService.findAll reads the browse through the port (#6463 Part 10)', () => {
  it('describes a public list as a query, pages it, and counts it with the same query and the same excluded ids', async () => {
    const p = ports({
      findMarketDedupeCandidates: jest.fn().mockResolvedValue([
        shop(1, { offer_name: 'Zalora TH - CPS', offer_name_display: '' }),
        shop(2, {
          offer_name: 'Zalora TH (KOL) - CPS',
          offer_name_display: '',
        }),
      ]),
      findPage: jest.fn().mockResolvedValue([shop(1)]),
      countMatching: jest.fn().mockResolvedValue(11),
    });
    const { service } = serviceOver(p);

    const result = await service.findAll(3, 5, '', 'Fashion', 'TH');

    const query = {
      scope: { kind: 'public' },
      search: '',
      category: 'Fashion',
      country: 'TH',
    };
    expect(p.browse.findMarketDedupeCandidates).toHaveBeenCalledWith(query);
    // The KOL programme loses to the main one: the port leaves it out of the
    // page and of the count, so the pages and the total agree.
    expect(p.browse.findPage).toHaveBeenCalledWith(query, {
      skip: 10,
      limit: 5,
      excludeIds: [id(2)],
    });
    expect(p.browse.countMatching).toHaveBeenCalledWith(query, [id(2)]);
    expect(result).toMatchObject({
      page: 3,
      limit: 5,
      total: 11,
      totalPages: 3,
    });
    expect(idsOf(result.data)).toEqual([id(1)]);
  });

  it('asks for no duplicate candidates without a country, and for none in the admin list', async () => {
    const publicPorts = ports({ findPage: jest.fn().mockResolvedValue([]) });
    await serviceOver(publicPorts).service.findAll(1, 10, '', '');
    expect(
      publicPorts.browse.findMarketDedupeCandidates,
    ).not.toHaveBeenCalled();
    expect(publicPorts.browse.findPage).toHaveBeenCalledWith(
      {
        scope: { kind: 'public' },
        search: '',
        category: '',
        country: undefined,
      },
      { skip: 0, limit: 10, excludeIds: [] },
    );

    const adminPorts = ports({ findPage: jest.fn().mockResolvedValue([]) });
    await serviceOver(adminPorts).service.findAll(1, 10, '', '', 'TH', true, {
      status: 'approved',
    });
    expect(adminPorts.browse.findMarketDedupeCandidates).not.toHaveBeenCalled();
  });

  it('describes an admin list with its filters, and reads mintability through the live ids of the page', async () => {
    const countrySet = ['TH'] as const;
    const p = ports({
      findPage: jest.fn().mockResolvedValue([shop(1), shop(2)]),
      countMatching: jest.fn().mockResolvedValue(2),
      findLiveOfferIds: jest.fn().mockResolvedValue([id(1)]),
    });
    const { service, ruleReads } = serviceOver(p);

    const result = await service.findAll(1, 20, 'zeta', 'Fashion', 'TH', true, {
      status: 'pending_review',
      source: 'manual',
      market: 'TH',
      countrySet,
    });

    const query = {
      scope: {
        kind: 'admin',
        status: 'pending_review',
        source: 'manual',
        market: 'TH',
        countrySet,
      },
      search: 'zeta',
      category: 'Fashion',
      country: 'TH',
    };
    expect(p.browse.findPage).toHaveBeenCalledWith(query, {
      skip: 0,
      limit: 20,
      excludeIds: [],
    });
    expect(p.browse.countMatching).toHaveBeenCalledWith(query, []);
    // The admin list is never ranked: the rule models are not read for it.
    expect(ruleReads).not.toHaveBeenCalled();
    expect(p.browse.findLiveOfferIds).toHaveBeenCalledWith([id(1), id(2)]);
    expect(
      (result.data as Array<{ mintability?: { can_mint: boolean } }>).map(
        (row) => row.mintability?.can_mint,
      ),
    ).toEqual([true, false]);
  });

  it('lists the admin offers without mintability when the live-id lookup fails, as it always has', async () => {
    const p = ports({
      findPage: jest.fn().mockResolvedValue([shop(1)]),
      countMatching: jest.fn().mockResolvedValue(1),
      findLiveOfferIds: jest.fn().mockRejectedValue(new Error('store down')),
    });
    const { service } = serviceOver(p);

    const result = await service.findAll(1, 10, '', '', undefined, true);

    expect(idsOf(result.data)).toEqual([id(1)]);
    expect(result.data[0]).not.toHaveProperty('mintability');
  });

  it('answers an empty page for an admin whose countries leave nothing to read, without reading the port', async () => {
    const p = ports();
    const { service } = serviceOver(p);

    const result = await service.findAll(1, 10, '', '', 'VN', true, {
      countrySet: ['TH'],
    });

    expect(result).toEqual({
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 0,
      data: [],
    });
    expect(p.browse.findPage).not.toHaveBeenCalled();
    expect(p.browse.countMatching).not.toHaveBeenCalled();
  });

  it('keeps a failed page read a failed request, and a failed count too', async () => {
    const failedPage = ports({
      findPage: jest.fn().mockRejectedValue(new Error('page failed')),
    });
    await expect(
      serviceOver(failedPage).service.findAll(1, 10, '', ''),
    ).rejects.toThrow('page failed');

    const failedCount = ports({
      findPage: jest.fn().mockResolvedValue([shop(1)]),
      countMatching: jest.fn().mockRejectedValue(new Error('count failed')),
    });
    await expect(
      serviceOver(failedCount).service.findAll(1, 10, '', ''),
    ).rejects.toThrow('count failed');
  });
});

describe('the search ranking over the port rows (#6463 Part 10)', () => {
  const sneakers = () => [
    shop(1, { offer_name: 'Sneaker World', categories: 'Fashion' }),
    shop(2, { offer_name: 'Urban Sneaker Store', categories: 'Fashion' }),
    shop(3, { offer_name: 'Shoe Hub', categories: 'Sneakers, Shoes' }),
    shop(4, { offer_name: 'Sneaker Knockoff Zone', categories: 'Fashion' }),
  ];
  const rank = async (
    rules: Parameters<typeof serviceOver>[1],
    search = 'sneaker',
    rows = sneakers(),
  ) => {
    const p = ports({
      findPage: jest.fn().mockResolvedValue(rows),
      countMatching: jest.fn().mockResolvedValue(rows.length),
    });
    const { service } = serviceOver(p, rules);
    return service.findAll(1, 20, search, '');
  };
  const boost = (n: number, over: Record<string, unknown> = {}) => ({
    offer_id: id(n),
    treatment: 'boost',
    keywords: ['sneaker'],
    weight: 1,
    is_active: true,
    ...over,
  });

  it('reads the blacklist, the boost rules and the featured terms for a public search, and no other rule', async () => {
    const p = ports({
      findPage: jest.fn().mockResolvedValue(sneakers()),
      countMatching: jest.fn().mockResolvedValue(4),
    });
    const { service, ruleReads } = serviceOver(p);

    await service.findAll(1, 20, 'sneaker', '');

    expect(ruleReads.mock.calls).toEqual([
      ['blacklist'],
      ['boost'],
      ['featured'],
    ]);
  });

  it('keeps the port order for ties', async () => {
    const result = await rank({});

    expect(idsOf(result.data)).toEqual([id(1), id(2), id(3), id(4)]);
    expect(result.total).toBe(4);
  });

  it('matches a rule to its offer by the id the port hands out, and lifts a boosted offer', async () => {
    const result = await rank({ boosts: [boost(3, { weight: 5 })] });

    expect(idsOf(result.data)).toEqual([id(3), id(1), id(2), id(4)]);
  });

  it('adds the weights of boosts on one offer, and a pinned offer beats a big boost', async () => {
    const added = await rank({
      boosts: [boost(4, { weight: 2 }), boost(4, { weight: 1 }), boost(2)],
    });
    expect(idsOf(added.data)).toEqual([id(4), id(2), id(1), id(3)]);

    const pinned = await rank({
      boosts: [boost(1, { treatment: 'pinned' }), boost(4, { weight: 900 })],
    });
    expect(idsOf(pinned.data)).toEqual([id(1), id(4), id(2), id(3)]);
  });

  it('removes a blocked offer from the page and keeps the total the count gave', async () => {
    const result = await rank({
      boosts: [boost(2, { treatment: 'blocked' })],
    });

    expect(idsOf(result.data)).toEqual([id(1), id(3), id(4)]);
    expect(result.total).toBe(4);
  });

  it('ignores a rule whose keywords miss the query, and a rule with no keywords applies to every query', async () => {
    const missed = await rank({
      boosts: [boost(3, { weight: 5, keywords: ['boots'] })],
    });
    expect(idsOf(missed.data)).toEqual([id(1), id(2), id(3), id(4)]);

    const open = await rank({
      boosts: [boost(3, { weight: 5, keywords: [] })],
    });
    expect(idsOf(open.data)).toEqual([id(3), id(1), id(2), id(4)]);
  });

  it('lifts the offers whose name holds a featured term, and a boost adds to it', async () => {
    const featured = await rank({ featured: [{ term: 'sneaker' }] });
    // Offer 3 holds the word only in its categories, which a featured term
    // does not read.
    expect(idsOf(featured.data)).toEqual([id(1), id(2), id(4), id(3)]);

    const both = await rank({
      featured: [{ term: 'sneaker' }],
      boosts: [boost(3, { weight: 5000 })],
    });
    expect(idsOf(both.data)).toEqual([id(3), id(1), id(2), id(4)]);
  });

  it('answers an empty page for a query that holds a blacklisted term, and keeps the total', async () => {
    const result = await rank(
      { blacklist: [{ term: 'knockoff' }] },
      'knockoff',
    );

    expect(result.data).toEqual([]);
    expect(result.total).toBe(4);
  });

  it('drops the offers that show a blacklisted term in the name or the categories, in any case', async () => {
    const byName = await rank({ blacklist: [{ term: 'KNOCKOFF' }] });
    expect(idsOf(byName.data)).toEqual([id(1), id(2), id(3)]);

    const byCategories = await rank({ blacklist: [{ term: 'shoes' }] });
    expect(idsOf(byCategories.data)).toEqual([id(1), id(2), id(4)]);
  });

  // #6463 Part 12 (StrykerJS, offer.service.ts 1212:12): only recorded step 17
  // read the shown name, and it needs MongoDB. Here the term sits in the shown
  // name of offer 2 alone: its provider name and its categories are clean.
  it('drops an offer whose blacklisted term sits only in the name the member sees, and keeps the rows without it', async () => {
    const rows = [
      shop(1, {
        offer_name: 'Sneaker World',
        offer_name_display: 'Sneaker World',
      }),
      shop(2, {
        offer_name: 'Urban Sneaker Store',
        offer_name_display: 'Replica Urban Sneakers',
      }),
      shop(3, { offer_name: 'Sneaker Hub', offer_name_display: 'Sneaker Hub' }),
    ];

    const result = await rank(
      { blacklist: [{ term: 'REPLICA' }] },
      'sneaker',
      rows,
    );

    expect(idsOf(result.data)).toEqual([id(1), id(3)]);
  });

  it('reads no rule model for a query that is only spaces', async () => {
    const p = ports({
      findPage: jest.fn().mockResolvedValue(sneakers()),
      countMatching: jest.fn().mockResolvedValue(4),
    });
    const { service, ruleReads } = serviceOver(p);

    const result = await service.findAll(1, 20, '  ', '');

    expect(ruleReads).not.toHaveBeenCalled();
    expect(idsOf(result.data)).toEqual([id(1), id(2), id(3), id(4)]);
  });
});

describe('OfferService.findOne and findOneAdmin read through the ports (#6463 Part 10)', () => {
  const live = (over: Record<string, unknown> = {}) =>
    shop(7, { categories: 'Fashion', ...over });

  it('reads the shop page by its id and shapes the row the port hands out', async () => {
    const p = ports({ findPublicDetail: jest.fn().mockResolvedValue(live()) });
    const { service } = serviceOver(p);

    const result = await service.findOne(id(7));

    expect(p.browse.findPublicDetail).toHaveBeenCalledWith(id(7));
    expect(result).toMatchObject({ _id: id(7), offer_name: 'Shop 7' });
    expect(result).not.toHaveProperty('tracking_link');
  });

  it('answers null for an id the port has no shop page for, and reads nothing for a malformed id', async () => {
    const p = ports();
    const { service } = serviceOver(p);

    expect(await service.findOne(id(7))).toBeNull();
    expect(await service.findOne('not-an-id')).toBeNull();
    expect(p.browse.findPublicDetail).toHaveBeenCalledTimes(1);
  });

  it('names the first terms category in display order for a brand with no pick, and warns when the read fails', async () => {
    const p = ports({ findPublicDetail: jest.fn().mockResolvedValue(live()) });
    p.category.findActiveByName.mockResolvedValue([
      { _id: id(21), name: 'Fashion', sort_order: 2 },
      { _id: id(22), name: 'FASHION ', sort_order: 1 },
    ]);
    const { service, warn } = serviceOver(p);

    const named = await service.findOne(id(7));
    expect(p.category.findActiveByName).toHaveBeenCalledWith('Fashion');
    expect(named).toMatchObject({ policy_category_id: id(22) });

    p.category.findActiveByName.mockRejectedValue(new Error('slow'));
    const failed = await service.findOne(id(7));
    expect(failed).not.toHaveProperty('policy_category_id');
    expect(warn).toHaveBeenCalledWith(
      `terms_category_not_resolved offer=${id(7)} reason=Error`,
    );
  });

  it('reads no category for a brand that picked its terms, or has its own text, or names no category', async () => {
    for (const row of [
      live({ policy_category_id: id(30) }),
      live({ custom_terms: 'Own text' }),
      live({ categories: undefined }),
    ]) {
      const p = ports({ findPublicDetail: jest.fn().mockResolvedValue(row) });
      await serviceOver(p).service.findOne(id(7));
      expect(p.category.findActiveByName).not.toHaveBeenCalled();
    }
  });

  it('reads the admin detail by its id, adds mintability from the live ids, and refuses an offer outside the admin scope', async () => {
    const row = shop(8, { countries_iso: ['VN'] });
    const p = ports({
      findAdminDetail: jest.fn().mockResolvedValue(row),
      findLiveOfferIds: jest.fn().mockResolvedValue([id(8)]),
    });
    const { service } = serviceOver(p);

    const shown = await service.findOneAdmin(id(8));
    expect(p.browse.findAdminDetail).toHaveBeenCalledWith(id(8));
    expect(p.browse.findLiveOfferIds).toHaveBeenCalledWith([id(8)]);
    expect(shown).toMatchObject({
      _id: id(8),
      mintability: { can_mint: true, reason: 'ok' },
    });

    const thailandOnly: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    await expect(service.findOneAdmin(id(8), thailandOnly)).rejects.toThrow(
      new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
    );
  });

  it('answers null for an admin id the port has no offer for, and reads nothing for a malformed id', async () => {
    const p = ports();
    const { service } = serviceOver(p);

    expect(await service.findOneAdmin(id(8))).toBeNull();
    expect(await service.findOneAdmin('not-an-id')).toBeNull();
    expect(p.browse.findAdminDetail).toHaveBeenCalledTimes(1);
  });
});
