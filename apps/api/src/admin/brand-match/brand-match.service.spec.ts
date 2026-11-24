import { BadRequestException } from '@nestjs/common';
import {
  ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
  ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  type AdminV2BrandMatchCandidate,
  type AdminV2BrandMatchCountry,
  type AdminV2BrandMatchRequest,
} from '@gogocash/contracts';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoBrandMatchAdapter } from './brand-match.mongo.adapter';
import {
  BRAND_MATCH_CLOSE_NAME_READ_LIMIT,
  BRAND_MATCH_SAME_NAME_READ_LIMIT,
} from './brand-match.port';
import { BrandMatchService } from './brand-match.service';

type Row = Record<string, unknown>;

const SHOPEE = '665f0c0ffee00000000b1001';
const SHOPEE_MALL = '665f0c0ffee00000000b1002';
const SHOPEE_SG = '665f0c0ffee00000000b1003';
const LAZADA = '665f0c0ffee00000000b1004';

function countryTeam(...codes: string[]): AdminGeoAccess {
  return { scope: { kind: 'country', countryCodes: codes }, countrySet: codes };
}

/** A query chain: every step returns the chain, `exec` answers the rows. */
function chain(rows: Row[]) {
  const query: Record<string, jest.Mock> = {};
  for (const step of ['select', 'sort', 'limit', 'lean']) {
    query[step] = jest.fn(() => query);
  }
  query.exec = jest.fn().mockResolvedValue(rows);
  return query;
}

/** The free synced Involve row Find returned for campaign 7208. */
const CAMPAIGN: Row = {
  _id: '665f0c0ffee0000000000c01',
  source: 'involve',
  offer_id: 7208,
  offer_name: 'Shopee - CPS',
  partner_display_name: 'Shopee - CPS',
  countries: 'Thailand,Singapore,Malaysia',
  countries_iso: ['TH', 'SG', 'MY'],
  preview_url: 'https://shopee.co.th',
};

const BRANDS: Row[] = [
  {
    _id: SHOPEE,
    brand_name: 'Shopee',
    logo: 'https://cdn.example/shopee.png',
    disabled: false,
  },
  { _id: SHOPEE_MALL, brand_name: 'Shopee Mall', disabled: false },
];

/** Shopee: two TH programs (Involve, AccessTrade) and one SG program. */
const PROGRAMS: Row[] = [
  {
    brand_id: SHOPEE,
    source: 'involve',
    countries_iso: ['TH'],
    merchant_domains: ['shopee.co.th'],
  },
  {
    brand_id: SHOPEE,
    source: 'accesstrade',
    countries_iso: ['TH'],
    merchant_domains: ['shopee.co.th'],
  },
  {
    brand_id: SHOPEE,
    source: 'involve',
    countries_iso: ['SG'],
    merchant_domains: ['shopee.sg'],
  },
  {
    brand_id: SHOPEE_MALL,
    source: 'accesstrade',
    countries_iso: ['TH'],
    merchant_domains: ['shopee.co.th'],
  },
];

type BrandCall = { filter: Row; sort?: Row; limit?: number };

/**
 * A brand model that answers as Mongo would: the `brand_name` pattern run
 * case-insensitive with Unicode classes, the live-or-switched-off `$or`, the
 * binary `brand_name` then `_id` sort, and the limit.
 */
function fakeBrandModel(rows: Row[]) {
  const calls: BrandCall[] = [];
  const isReadable = (brand: Row) =>
    brand.disabled === false ||
    (brand.disabled === true &&
      typeof brand.switched_off === 'object' &&
      brand.switched_off !== null);
  const compare = (a: unknown, b: unknown) => {
    const left = String(a);
    const right = String(b);
    return left < right ? -1 : left > right ? 1 : 0;
  };
  const find = jest.fn((filter: Row) => {
    const call: BrandCall = { filter };
    calls.push(call);
    const query: Record<string, jest.Mock> = {};
    query.select = jest.fn(() => query);
    query.lean = jest.fn(() => query);
    query.sort = jest.fn((sort: Row) => {
      call.sort = sort;
      return query;
    });
    query.limit = jest.fn((limit: number) => {
      call.limit = limit;
      return query;
    });
    query.exec = jest.fn(async () => {
      const { $regex } = filter.brand_name as { $regex: string };
      const pattern = new RegExp($regex, 'iu');
      return rows
        .filter(
          (brand) =>
            typeof brand.brand_name === 'string' &&
            pattern.test(brand.brand_name) &&
            isReadable(brand),
        )
        .sort(
          (a, b) =>
            compare(a.brand_name, b.brand_name) || compare(a._id, b._id),
        )
        .slice(0, call.limit);
    });
    return query;
  });
  return { find, calls };
}

function makeService(
  options: {
    campaigns?: Row[];
    brands?: Row[];
    programs?: Row[];
  } = {},
) {
  const campaigns = options.campaigns ?? [CAMPAIGN];
  const offerQueries: Row[] = [];
  const offerModel = {
    find: jest.fn((filter: Row) => {
      offerQueries.push(filter);
      if ('brand_id' in filter) {
        const ids = (filter.brand_id as { $in: unknown[] }).$in.map(String);
        return chain(
          (options.programs ?? PROGRAMS).filter((row) =>
            ids.includes(String(row.brand_id)),
          ),
        );
      }
      return chain(campaigns);
    }),
  };
  const brandModel = fakeBrandModel(options.brands ?? BRANDS);
  const service = new BrandMatchService(
    new MongoBrandMatchAdapter(offerModel as never, brandModel as never),
  );
  return { service, offerModel, brandModel, offerQueries };
}

const request = (
  more: Partial<AdminV2BrandMatchRequest> = {},
): AdminV2BrandMatchRequest => ({
  partner: 'involve',
  campaign_id: '7208',
  ...more,
});

function inYourMarkets(
  countries: AdminV2BrandMatchCountry[],
  country: string,
): AdminV2BrandMatchCandidate[] {
  const entry = countries.find((c) => c.country === country);
  expect(entry).toBeDefined();
  expect(entry!.in_your_markets).toBe(true);
  return (entry as { candidates: AdminV2BrandMatchCandidate[] }).candidates;
}

describe('BrandMatchService (#5486 slice B)', () => {
  describe('the campaign', () => {
    it("reads the one synced row by partner and campaign id (the unique { source, offer_id } index), Involve's legacy null source included", async () => {
      const { service, offerQueries } = makeService();
      await service.match(request(), HQ_ACCESS);
      expect(offerQueries[0]).toEqual({
        source: { $in: ['involve', null] },
        offer_id: 7208,
      });
      const other = makeService({ campaigns: [] });
      await other.service.match(
        request({ partner: 'accesstrade', campaign_id: '9001' }),
        HQ_ACCESS,
      );
      expect(other.offerQueries[0]).toEqual({
        source: 'accesstrade',
        offer_id: 9001,
      });
    });

    it("answers not_found in Find's words when no row has that id, and reads no brand", async () => {
      const { service, brandModel } = makeService({ campaigns: [] });
      await expect(service.match(request(), HQ_ACCESS)).resolves.toEqual({
        status: 'not_found',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      });
      expect(brandModel.find).not.toHaveBeenCalled();
    });

    it('answers already_added when the row is a program of one of our brands, and reads nothing of ours', async () => {
      const { service, brandModel, offerModel } = makeService({
        campaigns: [{ ...CAMPAIGN, brand_id: SHOPEE }],
      });
      await expect(
        service.match(request(), countryTeam('SG')),
      ).resolves.toEqual({
        status: 'already_added',
        message: ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
      });
      expect(brandModel.find).not.toHaveBeenCalled();
      expect(offerModel.find).toHaveBeenCalledTimes(1);
    });

    it('a held twin row counts as added even when the oldest row is free', async () => {
      const { service } = makeService({
        campaigns: [
          CAMPAIGN,
          {
            ...CAMPAIGN,
            _id: '665f0c0ffee0000000000c02',
            source: null,
            brand_id: SHOPEE,
          },
        ],
      });
      await expect(service.match(request(), HQ_ACCESS)).resolves.toMatchObject({
        status: 'already_added',
      });
    });
  });

  describe('two free rows for one Involve id', () => {
    it('reads the oldest by id, whatever order the database returns', async () => {
      const { service } = makeService({
        campaigns: [
          {
            ...CAMPAIGN,
            _id: '665f0c0ffee0000000000c09',
            source: null,
            partner_display_name: 'Lazada - CPS',
          },
          CAMPAIGN,
        ],
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.from.name).toBe('Shopee');
    });
  });

  describe('board 4B: the campaign against our brands', () => {
    it('same name and website: Shopee is Recommended in Thailand, with its programs and partners there', async () => {
      const { service } = makeService();
      const answer = await service.match(request(), HQ_ACCESS);
      expect(answer.status).toBe('matched');
      if (answer.status !== 'matched') return;
      expect(answer.from).toEqual({
        name: 'Shopee',
        websites: ['shopee.co.th'],
        countries: ['TH', 'SG', 'MY'],
      });
      expect(inYourMarkets(answer.countries, 'TH')).toEqual([
        {
          brand_id: SHOPEE,
          name: 'Shopee',
          logo: 'https://cdn.example/shopee.png',
          country: 'TH',
          reason: 'same_name_and_website',
          recommended: true,
          programs_in_country: 2,
          partners_in_country: ['Involve Asia', 'AccessTrade'],
          switched_off: false,
          joinable: true,
        },
        {
          brand_id: SHOPEE_MALL,
          name: 'Shopee Mall',
          logo: '',
          country: 'TH',
          reason: 'similar_name',
          recommended: false,
          programs_in_country: 1,
          partners_in_country: ['AccessTrade'],
          switched_off: false,
          joinable: true,
        },
      ]);
    });

    it('several countries: one entry per campaign country in tab order; a country new for Shopee still recommends it (Add to Shopee)', async () => {
      const { service } = makeService();
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.countries.map((c) => c.country)).toEqual([
        'TH',
        'SG',
        'MY',
      ]);
      expect(
        inYourMarkets(answer.countries, 'SG').map((c) => [
          c.brand_id,
          c.reason,
          c.recommended,
          c.programs_in_country,
        ]),
      ).toEqual([
        [SHOPEE, 'same_name_and_website', true, 1],
        [SHOPEE_MALL, 'similar_name', false, 0],
      ]);
      expect(
        inYourMarkets(answer.countries, 'MY').map((c) => [
          c.brand_id,
          c.recommended,
          c.programs_in_country,
          c.partners_in_country,
        ]),
      ).toEqual([
        [SHOPEE, true, 0, []],
        [SHOPEE_MALL, false, 0, []],
      ]);
    });

    it('same name on another website is only a similar name, and nothing is Recommended', async () => {
      const { service } = makeService({
        campaigns: [
          { ...CAMPAIGN, preview_url: 'https://shopee-deals.example.com' },
        ],
        brands: [BRANDS[0]],
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(inYourMarkets(answer.countries, 'TH')).toEqual([
        expect.objectContaining({
          brand_id: SHOPEE,
          reason: 'similar_name',
          recommended: false,
        }),
      ]);
    });

    it("a campaign whose website is the partner's tracking host compares no website", async () => {
      const { service } = makeService({
        campaigns: [{ ...CAMPAIGN, preview_url: 'https://invl.me/cl007208' }],
        brands: [BRANDS[0]],
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.from.websites).toEqual([]);
      expect(inYourMarkets(answer.countries, 'TH')[0]).toMatchObject({
        reason: 'similar_name',
        recommended: false,
      });
    });

    it('no match: a brand the read returns but the rule does not match is left out, so the country lists none', async () => {
      const { service } = makeService({
        brands: [
          { _id: LAZADA, brand_name: 'Shopeeland Deals', disabled: false },
        ],
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      for (const entry of answer.countries) {
        expect(entry).toEqual({
          country: entry.country,
          in_your_markets: true,
          candidates: [],
        });
      }
    });

    it('two brands with the same name and website: the one in the country with more programs, then the older, is Recommended', async () => {
      const programs = [
        ...PROGRAMS.filter((row) => row.brand_id === SHOPEE),
        {
          brand_id: SHOPEE_SG,
          source: 'involve',
          countries_iso: ['SG'],
          merchant_domains: ['shopee.sg'],
        },
        {
          brand_id: SHOPEE_SG,
          source: 'optimise',
          countries_iso: ['SG'],
          merchant_domains: ['shopee.sg'],
        },
      ];
      const { service } = makeService({
        brands: [
          BRANDS[0],
          { _id: SHOPEE_SG, brand_name: 'Shopee SG', disabled: false },
        ],
        programs,
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      const recommended = (country: string) =>
        inYourMarkets(answer.countries, country)
          .filter((c) => c.recommended)
          .map((c) => c.brand_id);
      expect(recommended('TH')).toEqual([SHOPEE]);
      expect(recommended('SG')).toEqual([SHOPEE_SG]);
      // Neither is in Malaysia and both have 0 programs there: the older id.
      expect(recommended('MY')).toEqual([SHOPEE]);
    });

    it('a worldwide campaign brings every market tab, as on the brand page', async () => {
      const { service } = makeService({
        campaigns: [
          {
            ...CAMPAIGN,
            countries: 'International',
            countries_iso: ['INTERNATIONAL'],
          },
        ],
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.from.countries).toEqual([
        'TH',
        'SG',
        'MY',
        'ID',
        'PH',
        'VN',
      ]);
    });

    it('a worldwide program of ours works in every country of the campaign', async () => {
      const { service } = makeService({
        programs: [
          {
            brand_id: SHOPEE,
            source: 'optimise',
            is_global: true,
            merchant_domains: ['shopee.com'],
          },
        ],
        brands: [BRANDS[0]],
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      for (const country of ['TH', 'SG', 'MY']) {
        expect(inYourMarkets(answer.countries, country)[0]).toMatchObject({
          reason: 'same_name_and_website',
          programs_in_country: 1,
          partners_in_country: ['Optimise'],
        });
      }
    });

    it('a campaign with no country or no name stored answers no country, and reads no brand', async () => {
      const noCountry = makeService({
        campaigns: [{ ...CAMPAIGN, countries: '', countries_iso: [] }],
      });
      await expect(
        noCountry.service.match(request(), HQ_ACCESS),
      ).resolves.toEqual({
        status: 'matched',
        from: { name: 'Shopee', websites: ['shopee.co.th'], countries: [] },
        countries: [],
      });
      expect(noCountry.brandModel.find).not.toHaveBeenCalled();

      const noName = makeService({
        campaigns: [{ ...CAMPAIGN, offer_name: ' ', partner_display_name: '' }],
      });
      const answer = await noName.service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.from.name).toBe('');
      expect(inYourMarkets(answer.countries, 'TH')).toEqual([]);
      expect(noName.brandModel.find).not.toHaveBeenCalled();
    });
  });

  describe('the reads stay bounded', () => {
    it('reads brands twice on the { disabled, brand_name } index: the same name, then close names; deleted left out, sorted stably, capped', async () => {
      const { service, brandModel } = makeService();
      await service.match(request(), HQ_ACCESS);
      expect(brandModel.calls).toHaveLength(2);
      for (const call of brandModel.calls) {
        expect(call.filter).toEqual({
          brand_name: { $regex: expect.stringMatching(/^\^/), $options: 'i' },
          $or: [
            { disabled: false },
            { disabled: true, switched_off: { $type: 'object' } },
          ],
        });
        expect(call.sort).toEqual({ brand_name: 1, _id: 1 });
      }
      expect(brandModel.calls.map((call) => call.limit)).toEqual([
        BRAND_MATCH_SAME_NAME_READ_LIMIT,
        BRAND_MATCH_CLOSE_NAME_READ_LIMIT,
      ]);
      expect(BRAND_MATCH_SAME_NAME_READ_LIMIT).toBe(50);
      expect(BRAND_MATCH_CLOSE_NAME_READ_LIMIT).toBe(100);
    });

    it('a brand with the same name is never cut by close names that fill the cap (lower case sorts last)', async () => {
      const decoys = Array.from({ length: 120 }, (_, i) => {
        const n = String(i + 1).padStart(3, '0');
        return {
          _id: `665f0c0ffee00000000d0${n}`,
          brand_name: `Shopee Mall ${n}`,
          disabled: false,
        };
      });
      const programs = [
        ...decoys.map((decoy) => ({
          brand_id: decoy._id,
          source: 'involve',
          countries_iso: ['TH'],
          merchant_domains: ['shopee.co.th'],
        })),
        {
          brand_id: SHOPEE,
          source: 'involve',
          countries_iso: ['TH'],
          merchant_domains: ['shopee.co.th'],
        },
      ];
      const { service } = makeService({
        brands: [
          ...decoys,
          { _id: SHOPEE, brand_name: 'shopee', disabled: false },
        ],
        programs,
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      const th = inYourMarkets(answer.countries, 'TH');
      expect(th[0]).toMatchObject({
        brand_id: SHOPEE,
        reason: 'same_name_and_website',
        recommended: true,
      });
      expect(th).toHaveLength(10);
    });

    it('reads programs of the matching brands only, by the brand_id index', async () => {
      const { service, offerQueries } = makeService({
        brands: [
          ...BRANDS,
          { _id: LAZADA, brand_name: 'Shopeeland', disabled: false },
        ],
      });
      await service.match(request(), HQ_ACCESS);
      expect(offerQueries).toHaveLength(2);
      expect(offerQueries[1]).toEqual({
        brand_id: { $in: [SHOPEE, SHOPEE_MALL] },
      });
    });
  });

  describe('accented names (#5486 slice B review)', () => {
    const CAFE = '665f0c0ffee00000000b1010';
    const cafeBrands = [
      { _id: CAFE, brand_name: 'Café Amazon', disabled: false },
    ];
    const cafePrograms = [
      {
        brand_id: CAFE,
        source: 'involve',
        countries_iso: ['TH'],
        merchant_domains: ['cafe-amazon.com'],
      },
    ];

    it('Create new finds a stored name whose first word has an accent, typed with or without it', async () => {
      for (const name of ['Cafe Amazon', 'Café Amazon', 'CAFÉ AMAZON']) {
        const { service } = makeService({
          brands: cafeBrands,
          programs: cafePrograms,
        });
        const answer = await service.match(
          request({ name, websites: ['cafe-amazon.com'] }),
          HQ_ACCESS,
        );
        if (answer.status !== 'matched') throw new Error(answer.status);
        expect(inYourMarkets(answer.countries, 'TH')).toEqual([
          expect.objectContaining({
            brand_id: CAFE,
            name: 'Café Amazon',
            reason: 'same_name_and_website',
            recommended: true,
          }),
        ]);
      }
    });

    it('board 4B recommends it from the partner name without accents', async () => {
      const { service } = makeService({
        campaigns: [
          {
            ...CAMPAIGN,
            offer_name: 'Cafe Amazon TH - CPS',
            partner_display_name: '',
            countries_iso: ['TH'],
            preview_url: 'https://www.cafe-amazon.com',
          },
        ],
        brands: cafeBrands,
        programs: cafePrograms,
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(inYourMarkets(answer.countries, 'TH')[0]).toMatchObject({
        brand_id: CAFE,
        recommended: true,
      });
    });
  });

  describe('programs the admin cannot see (#5486 slice B review)', () => {
    const programs = [
      {
        brand_id: SHOPEE,
        source: 'involve',
        countries_iso: ['TH'],
        merchant_domains: ['shopee-deals.example.com'],
      },
      {
        brand_id: SHOPEE,
        source: 'involve',
        countries_iso: ['SG'],
        merchant_domains: ['shopee.sg'],
      },
    ];

    it('never give the website: a Thailand team gets no same website from a Singapore program', async () => {
      const { service } = makeService({ brands: [BRANDS[0]], programs });
      const th = await service.match(request(), countryTeam('TH'));
      if (th.status !== 'matched') throw new Error(th.status);
      expect(inYourMarkets(th.countries, 'TH')).toEqual([
        expect.objectContaining({
          brand_id: SHOPEE,
          reason: 'similar_name',
          recommended: false,
        }),
      ]);
      // Head office sees the Singapore program, so the website is shared.
      const hq = await service.match(request(), HQ_ACCESS);
      if (hq.status !== 'matched') throw new Error(hq.status);
      expect(inYourMarkets(hq.countries, 'TH')[0]).toMatchObject({
        reason: 'same_name_and_website',
        recommended: true,
      });
    });

    it('a worldwide program is seen by every team, so its website counts', async () => {
      const { service } = makeService({
        brands: [BRANDS[0]],
        programs: [
          programs[0],
          {
            brand_id: SHOPEE,
            source: 'optimise',
            countries_iso: ['INTERNATIONAL'],
            merchant_domains: ['shopee.com'],
          },
        ],
      });
      const answer = await service.match(request(), countryTeam('TH'));
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(inYourMarkets(answer.countries, 'TH')[0]).toMatchObject({
        reason: 'same_name_and_website',
        recommended: true,
      });
    });
  });

  describe("the admin's markets", () => {
    it('a country outside them answers in_your_markets false and names no brand', async () => {
      const { service } = makeService();
      const answer = await service.match(request(), countryTeam('SG'));
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.countries).toEqual([
        { country: 'TH', in_your_markets: false },
        expect.objectContaining({ country: 'SG', in_your_markets: true }),
        { country: 'MY', in_your_markets: false },
      ]);
      expect(JSON.stringify(answer.countries[0])).not.toContain('Shopee');
    });

    it('a brand only outside them is never listed, not even as a new country', async () => {
      // Shopee Mall has one TH program only: a Singapore team cannot read it.
      const { service } = makeService();
      const answer = await service.match(request(), countryTeam('SG', 'MY'));
      if (answer.status !== 'matched') throw new Error(answer.status);
      for (const country of ['SG', 'MY']) {
        expect(
          inYourMarkets(answer.countries, country).map((c) => c.brand_id),
        ).toEqual([SHOPEE]);
      }
    });

    it('a worldwide brand is read by every team', async () => {
      const { service } = makeService({
        brands: [{ ...BRANDS[1], is_global: true }],
      });
      const answer = await service.match(request(), countryTeam('MY'));
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(inYourMarkets(answer.countries, 'MY')).toEqual([
        expect.objectContaining({
          brand_id: SHOPEE_MALL,
          programs_in_country: 0,
        }),
      ]);
    });

    /**
     * #5549: the join refuses a country team a worldwide brand (grouping's
     * rule), so the match lists it as not joinable and never Recommends it.
     */
    it('a Thailand team sees a worldwide Shopee as not joinable, never Recommended; head office and a region lead may join it', async () => {
      const worldwide = { ...BRANDS[0], is_global: true };
      const { service } = makeService({ brands: [worldwide] });
      const team = await service.match(request(), countryTeam('TH'));
      if (team.status !== 'matched') throw new Error(team.status);
      expect(inYourMarkets(team.countries, 'TH')).toEqual([
        expect.objectContaining({
          brand_id: SHOPEE,
          reason: 'same_name_and_website',
          joinable: false,
          recommended: false,
        }),
      ]);

      const region: AdminGeoAccess = {
        scope: { kind: 'region', regionIds: ['sea'] },
        countrySet: ['TH', 'SG', 'MY'],
      };
      for (const access of [HQ_ACCESS, region]) {
        const answer = await service.match(request(), access);
        if (answer.status !== 'matched') throw new Error(answer.status);
        expect(inYourMarkets(answer.countries, 'TH')).toEqual([
          expect.objectContaining({
            brand_id: SHOPEE,
            joinable: true,
            recommended: true,
          }),
        ]);
      }
    });

    it('a Thailand team may join its own brand, so it is still Recommended', async () => {
      const { service } = makeService();
      const answer = await service.match(request(), countryTeam('TH'));
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(inYourMarkets(answer.countries, 'TH')[0]).toMatchObject({
        brand_id: SHOPEE,
        joinable: true,
        recommended: true,
      });
    });

    it('an assignment with no countries sees every country as outside, and reads no brand (fail closed)', async () => {
      const { service, brandModel } = makeService();
      const answer = await service.match(request(), countryTeam());
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.countries.every((c) => c.in_your_markets === false)).toBe(
        true,
      );
      expect(brandModel.find).not.toHaveBeenCalled();
    });
  });

  describe('deleted and switched-off brands', () => {
    it('a deleted brand (switched off with no record) is never a candidate', async () => {
      const { service } = makeService({
        brands: [{ ...BRANDS[0], disabled: true }],
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(inYourMarkets(answer.countries, 'TH')).toEqual([]);
    });

    it('a switched-off brand is listed and flagged, and never Recommended', async () => {
      const { service } = makeService({
        brands: [
          {
            ...BRANDS[0],
            disabled: true,
            switched_off: {
              reason: 'Paused',
              by: 'a',
              by_id: '1',
              at: new Date(),
              offer_ids: [],
            },
          },
          BRANDS[1],
        ],
      });
      const answer = await service.match(request(), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(
        inYourMarkets(answer.countries, 'TH').map((c) => [
          c.brand_id,
          c.reason,
          c.switched_off,
          c.recommended,
        ]),
      ).toEqual([
        [SHOPEE, 'same_name_and_website', true, false],
        [SHOPEE_MALL, 'similar_name', false, false],
      ]);
    });
  });

  describe('boards 4E and 4F: the Create new duplicate check', () => {
    it('uses the typed name, programme text removed, by the same rule', async () => {
      const { service } = makeService();
      const answer = await service.match(
        request({ name: '  Shopee Mall TH ' }),
        HQ_ACCESS,
      );
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.from).toEqual({
        name: 'Shopee Mall',
        websites: ['shopee.co.th'],
        countries: ['TH', 'SG', 'MY'],
      });
      expect(
        inYourMarkets(answer.countries, 'TH').map((c) => [
          c.brand_id,
          c.reason,
          c.recommended,
        ]),
      ).toEqual([
        [SHOPEE_MALL, 'same_name_and_website', true],
        [SHOPEE, 'similar_name', false],
      ]);
    });

    it('4F: Shopee in every country of the link says so per country', async () => {
      const { service } = makeService({
        programs: [
          ...PROGRAMS,
          {
            brand_id: SHOPEE,
            source: 'involve',
            countries_iso: ['MY'],
            merchant_domains: ['shopee.com.my'],
          },
        ],
        brands: [BRANDS[0]],
      });
      const answer = await service.match(
        request({ name: 'Shopee' }),
        HQ_ACCESS,
      );
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(
        answer.countries.map((entry) => {
          const [first] = inYourMarkets([entry], entry.country);
          return [entry.country, first.brand_id, first.programs_in_country];
        }),
      ).toEqual([
        ['TH', SHOPEE, 2],
        ['SG', SHOPEE, 1],
        ['MY', SHOPEE, 1],
      ]);
    });

    it('typed websites replace the campaign website; [] compares none', async () => {
      const { service } = makeService({ brands: [BRANDS[0]] });
      const typed = await service.match(
        request({
          name: 'Shopee',
          websites: ['https://www.shopee.sg/', 'shopee.sg'],
        }),
        HQ_ACCESS,
      );
      if (typed.status !== 'matched') throw new Error(typed.status);
      expect(typed.from.websites).toEqual(['shopee.sg']);
      expect(inYourMarkets(typed.countries, 'TH')[0].reason).toBe(
        'same_name_and_website',
      );
      const none = await service.match(
        request({ name: 'Shopee', websites: [] }),
        HQ_ACCESS,
      );
      if (none.status !== 'matched') throw new Error(none.status);
      expect(none.from.websites).toEqual([]);
      expect(inYourMarkets(none.countries, 'TH')[0]).toMatchObject({
        reason: 'similar_name',
        recommended: false,
      });
    });

    it('a typed website that is not a shop website is 400, before anything is read', async () => {
      const { service, offerModel } = makeService();
      for (const websites of [
        ['shopee'],
        ['invl.me'],
        ['shopee.co.th', '10.0.0.1'],
      ]) {
        await expect(
          service.match(request({ name: 'Shopee', websites }), HQ_ACCESS),
        ).rejects.toThrow(
          new BadRequestException(ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE),
        );
      }
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it('websites null is 400 in words, never a server error', async () => {
      const { service, offerModel } = makeService();
      await expect(
        service.match(
          request({ name: 'Shopee', websites: null as unknown as string[] }),
          HQ_ACCESS,
        ),
      ).rejects.toThrow(
        new BadRequestException(ADMIN_V2_BRAND_MATCH_BAD_WEBSITE_MESSAGE),
      );
      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it('a typed name of programme text only compares no name', async () => {
      const { service, brandModel } = makeService();
      const answer = await service.match(request({ name: ' - ' }), HQ_ACCESS);
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.from.name).toBe('-');
      expect(inYourMarkets(answer.countries, 'TH')).toEqual([]);
      expect(brandModel.find).not.toHaveBeenCalled();
    });
  });
});
