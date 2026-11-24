import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { MongoBrandPagesAdapter } from './brand-pages.mongo.adapter';
import { BrandPagesService } from './brand-pages.service';

/** The session of the Brand info transaction: a stand-in the transaction bridge accepts. */
const SESSION = { transaction: { isActive: true } } as unknown as ClientSession;

function lean<T>(value: T) {
  return {
    lean: jest.fn().mockResolvedValue(value),
    select: jest.fn().mockReturnThis(),
  };
}

const SHOPEE = new Types.ObjectId();
const LAZADA = new Types.ObjectId();
const CPS = new Types.ObjectId();
const KOL = new Types.ObjectId();
const NEW = new Types.ObjectId();
const SG_CPS = new Types.ObjectId();
const LAZ_INV = new Types.ObjectId();
const LAZ_AT = new Types.ObjectId();
const AGODA = new Types.ObjectId();
const TRIP = new Types.ObjectId();
const KLOOK = new Types.ObjectId();
const SOLO = new Types.ObjectId();
const SOLO_TH = new Types.ObjectId();
const TAOBAO = new Types.ObjectId();
const TB_DEEP = new Types.ObjectId();
const TB_PLAIN = new Types.ObjectId();

const TH = { countries_iso: ['TH'] };
const TERMS = { validation_terms: 60, payment_terms: 45 };

const OFFERS = [
  {
    _id: CPS,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH - CPS',
    offer_name_display: 'Shopee',
    source: 'involve',
    commission_store: 0.29,
    max_cap: 500,
    currency: 'THB',
    extra_store: true,
    is_platform: true,
    offer_display_tags: {
      brand_category_enabled: true,
      brand_category_label: 'Marketplace',
    },
    banner: 'https://media.gogocash.co/shopee-th-cover.jpg',
    ...TH,
    ...TERMS,
  },
  {
    _id: KOL,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH (KOL) - CPS',
    source: 'involve',
    commission_store: 18.13,
    disabled: true,
    ...TH,
    ...TERMS,
  },
  {
    _id: NEW,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH NEW',
    source: 'involve',
    commission_store: 7.84,
    partner_availability: 'unavailable',
    partner_hidden_at: new Date('2026-10-08T12:00:00.000Z'),
    ...TH,
    ...TERMS,
  },
  {
    _id: SG_CPS,
    brand_id: SHOPEE,
    offer_name: 'Shopee SG - CPS',
    source: 'involve',
    countries_iso: ['SG'],
  },
  {
    _id: LAZ_INV,
    brand_id: LAZADA,
    offer_name: 'Lazada',
    source: 'involve',
    commission_store: 1.12,
    ...TH,
  },
  {
    _id: LAZ_AT,
    brand_id: LAZADA,
    offer_name: 'Lazada TH',
    source: 'accesstrade',
    countries: 'Thailand',
  },
  {
    _id: AGODA,
    offer_name: 'Agoda',
    offer_name_display: 'Agoda',
    source: 'involve',
    commission_store: 3.5,
    ...TH,
  },
  {
    _id: TRIP,
    offer_name: 'Trip.com',
    source: 'involve',
    countries_iso: ['INTERNATIONAL'],
  },
  {
    _id: KLOOK,
    offer_name: 'Klook',
    source: 'involve',
    is_global: true,
    countries_iso: ['SG'],
  },
  {
    _id: TB_DEEP,
    brand_id: TAOBAO,
    offer_name: 'Taobao (Deeplinkable) - CPS',
    source: 'involve',
    is_global: true,
    countries_iso: ['INTERNATIONAL'],
  },
  {
    _id: TB_PLAIN,
    brand_id: TAOBAO,
    offer_name: 'Taobao (Non-deeplinkable) - CPS',
    source: 'involve',
    is_global: true,
    countries_iso: ['INTERNATIONAL'],
  },
  {
    _id: SOLO_TH,
    brand_id: SOLO,
    offer_name: 'HomePro TH - CPS',
    offer_name_display: 'HomePro',
    source: 'involve',
    commission_store: 1.7,
    ...TH,
  },
];

const BRANDS = [
  {
    _id: SHOPEE,
    brand_name: 'Shopee',
    brand_slug: 'shopee-th',
    logo: 'https://media.gogocash.co/shopee.png',
    main_links: [{ country: 'TH', offer_id: CPS, set_by: 'ops@gogocash.co' }],
  },
  { _id: LAZADA, brand_name: 'Lazada', brand_slug: 'lazada' },
  { _id: SOLO, brand_name: 'HomePro', brand_slug: 'homepro' },
  { _id: TAOBAO, brand_name: 'Taobao', brand_slug: 'taobao' },
];

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const SG_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countries: ['SG'] } as never,
  countrySet: ['SG'],
};

describe('BrandPagesService', () => {
  let offerModel: { find: jest.Mock; updateMany: jest.Mock };
  let brandModel: {
    find: jest.Mock;
    findById: jest.Mock;
    findOne: jest.Mock;
    findByIdAndUpdate: jest.Mock;
    updateOne: jest.Mock;
  };
  let couponModel: { find: jest.Mock };
  let feeRateModel: { findOne: jest.Mock };
  let adminService: { updateOffer: jest.Mock };
  let activity: { append: jest.Mock };
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
  };
  let service: BrandPagesService;

  beforeEach(() => {
    offerModel = {
      find: jest.fn((filter: { brand_id?: Types.ObjectId }) =>
        lean(
          filter?.brand_id
            ? OFFERS.filter(
                (o) => String(o.brand_id) === String(filter.brand_id),
              )
            : OFFERS,
        ),
      ),
      updateMany: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      })),
    };
    brandModel = {
      find: jest.fn(() => lean(BRANDS)),
      findById: jest.fn((id: string) =>
        lean(BRANDS.find((b) => String(b._id) === String(id)) ?? null),
      ),
      findOne: jest.fn(() => lean(null)),
      findByIdAndUpdate: jest.fn((_id: unknown, update: { $set?: object }) => ({
        exec: jest.fn().mockResolvedValue({
          ...BRANDS.find((b) => String(b._id) === String(_id)),
          ...(update?.$set ?? {}),
        }),
      })),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    couponModel = {
      find: jest.fn(() => lean([])),
    };
    feeRateModel = {
      findOne: jest.fn(() => ({
        lean: () => ({ exec: jest.fn().mockResolvedValue({ system: 30 }) }),
      })),
    };
    adminService = { updateOffer: jest.fn().mockResolvedValue({}) };
    activity = { append: jest.fn().mockResolvedValue(undefined) };
    categoryIntegrity = {
      withNormalWrite: jest.fn(({ legacy }) => legacy()),
      withIntegrityMutationWithTx: jest.fn((work) =>
        work(mongoTokenFor(SESSION)),
      ),
    };
    service = new BrandPagesService(
      new MongoBrandPagesAdapter(
        offerModel as never,
        brandModel as never,
        couponModel as never,
        feeRateModel as never,
      ),
      adminService as never,
      activity as never,
      categoryIntegrity as never,
    );
  });

  const useOffers = (patch: (offer: (typeof OFFERS)[number]) => object) => {
    const patched = OFFERS.map((o) => ({ ...o, ...patch(o) }));
    offerModel.find.mockImplementation(
      (filter: { brand_id?: Types.ObjectId }) =>
        lean(
          filter?.brand_id
            ? patched.filter(
                (o) => String(o.brand_id) === String(filter.brand_id),
              )
            : patched,
        ),
    );
  };
  const lazadaBothTopBrands = (o: (typeof OFFERS)[number]) =>
    String(o.brand_id) === String(LAZADA) ? { extra_store: true } : {};

  describe('list', () => {
    it('given Thailand > then grouped brands become one row each and a loose link is a one-programme row', async () => {
      const result = await service.list({ country: 'th' }, HQ_ACCESS);

      expect(result.total).toBe(7);
      expect(result.data.map((r) => r.name)).toEqual([
        'Agoda',
        'HomePro',
        'Klook',
        'Lazada',
        'Shopee',
        'Taobao',
        'Trip.com',
      ]);
      const shopee = result.data.find((r) => r.name === 'Shopee');
      expect(shopee).toMatchObject({
        kind: 'brand',
        brand_id: String(SHOPEE),
        main_link: { offer_id: String(CPS), name: 'Shopee TH - CPS' },
        customer_rate: 0.29,
        status: 'live',
      });
      expect(shopee?.programmes.map((p) => p.name)).toEqual([
        'Shopee TH - CPS',
        'Shopee TH (KOL) - CPS',
        'Shopee TH NEW',
      ]);
      const agoda = result.data.find((r) => r.name === 'Agoda');
      expect(agoda).toMatchObject({
        kind: 'programme',
        brand_id: null,
        offer_id: String(AGODA),
        main_link: { offer_id: String(AGODA) },
      });
    });

    it('given a brand with two live programmes and no choice yet > then it has no main link', async () => {
      const result = await service.list({ country: 'TH' }, HQ_ACCESS);

      expect(result.data.find((r) => r.name === 'Lazada')).toMatchObject({
        main_link: null,
        customer_rate: null,
      });
    });

    it('given "more than one programme" > then single links drop out', async () => {
      const result = await service.list(
        { country: 'TH', multi: 'true' },
        HQ_ACCESS,
      );

      expect(result.data.map((r) => r.name)).toEqual([
        'Lazada',
        'Shopee',
        'Taobao',
      ]);
    });

    it('given the Inactive filter > then only brands with no live programme are listed', async () => {
      OFFERS.push({
        _id: new Types.ObjectId(),
        offer_name: 'Old Shop',
        source: 'involve',
        disabled: true,
        ...TH,
      } as never);
      try {
        const inactive = await service.list(
          { country: 'TH', status: 'inactive' },
          HQ_ACCESS,
        );
        const live = await service.list(
          { country: 'TH', status: 'live' },
          HQ_ACCESS,
        );
        expect(inactive.data.map((r) => r.name)).toEqual(['Old Shop']);
        expect(live.data.map((r) => r.name)).not.toContain('Old Shop');
      } finally {
        OFFERS.pop();
      }
    });

    it('given a search for a partner programme name > then its brand matches', async () => {
      const result = await service.list(
        { country: 'TH', search: 'kol' },
        HQ_ACCESS,
      );

      expect(result.data.map((r) => r.name)).toEqual(['Shopee']);
    });

    it('given a page size > then rows are paged', async () => {
      const result = await service.list(
        { country: 'TH', page: 2, limit: 2 },
        HQ_ACCESS,
      );

      expect(result).toMatchObject({
        page: 2,
        limit: 2,
        total: 7,
        totalPages: 4,
      });
      expect(result.data.map((r) => r.name)).toEqual(['Klook', 'Lazada']);
    });

    it('given the Global tab > then only worldwide links are listed', async () => {
      const global = await service.list({ country: 'global' }, HQ_ACCESS);

      expect(global.data.map((r) => r.name)).toEqual([
        'Klook',
        'Taobao',
        'Trip.com',
      ]);
    });

    it('given a country tab > then worldwide links show there too, marked worldwide', async () => {
      const singapore = await service.list({ country: 'SG' }, HQ_ACCESS);

      expect(singapore.data.map((r) => [r.name, r.worldwide])).toEqual([
        ['Klook', true],
        ['Shopee', false],
        ['Taobao', true],
        ['Trip.com', true],
      ]);
    });

    it('given a grouped brand with only one link > then its row opens that link like a loose one', async () => {
      const result = await service.list({ country: 'TH' }, HQ_ACCESS);

      expect(result.data.find((r) => r.name === 'HomePro')).toMatchObject({
        kind: 'programme',
        brand_id: String(SOLO),
        offer_id: String(SOLO_TH),
      });
    });

    it('given a main link picked on the All tab > then the country row uses it', async () => {
      brandModel.find.mockImplementation(() =>
        lean(
          BRANDS.map((b) =>
            b._id === LAZADA
              ? { ...b, main_links: [{ country: 'ALL', offer_id: LAZ_AT }] }
              : b,
          ),
        ),
      );

      const result = await service.list({ country: 'TH' }, HQ_ACCESS);

      expect(result.data.find((r) => r.name === 'Lazada')?.main_link).toEqual({
        offer_id: String(LAZ_AT),
        name: 'Lazada TH',
      });
    });

    it('given an unknown country > then it is refused', async () => {
      await expect(
        service.list({ country: 'Atlantis' }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('given an admin limited to Singapore > then Thailand is refused', async () => {
      await expect(
        service.list({ country: 'TH' }, SG_ONLY),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('given #3971 state=hidden_by_partner > then only brands with a paused programme remain', async () => {
      const result = await service.list(
        { country: 'TH', state: 'hidden_by_partner' },
        HQ_ACCESS,
      );

      expect(result.data.map((r) => r.name)).toEqual(['Shopee']);
      expect(
        result.data[0]?.programmes.some((p) => p.state === 'hidden_by_partner'),
      ).toBe(true);
    });

    it('given #3971 partner=accesstrade > then only brands with an AccessTrade programme remain', async () => {
      const result = await service.list(
        { country: 'TH', partner: 'accesstrade' },
        HQ_ACCESS,
      );

      expect(result.data.map((r) => r.name)).toEqual(['Lazada']);
    });

    it('given #3971 sort=live_rate > then live rows come first, then the higher rate', async () => {
      const result = await service.list(
        { country: 'TH', sort: 'live_rate', status: 'live' },
        HQ_ACCESS,
      );

      // Live + highest customer_rate first (Agoda 3.5 > Shopee 0.29); Lazada
      // has no main link / rate so it sorts after rated live rows.
      expect(
        result.data.map((r) => [r.name, r.customer_rate]).slice(0, 2),
      ).toEqual([
        ['Agoda', 3.5],
        ['HomePro', 1.7],
      ]);
      const lazadaIndex = result.data.findIndex((r) => r.name === 'Lazada');
      const shopeeIndex = result.data.findIndex((r) => r.name === 'Shopee');
      expect(shopeeIndex).toBeGreaterThanOrEqual(0);
      expect(shopeeIndex).toBeLessThan(lazadaIndex);
    });

    it('given #3971 Top Brands > then every row carries top_brand from extra_store', async () => {
      const result = await service.list({ country: 'TH' }, HQ_ACCESS);

      expect(result.data.find((r) => r.name === 'Shopee')?.top_brand).toBe(
        true,
      );
      expect(result.data.find((r) => r.name === 'Lazada')?.top_brand).toBe(
        false,
      );
      // Shopee's SG Top Brands link still marks the brand for Thailand.
      useOffers((o) =>
        String(o._id) === String(SG_CPS) ? { extra_store: true } : {},
      );
      const again = await service.list({ country: 'TH' }, HQ_ACCESS);
      expect(again.data.find((r) => r.name === 'Shopee')?.top_brand).toBe(true);
    });
  });

  describe('summary (#3971)', () => {
    const NOW = new Date('2026-11-01T12:00:00.000Z');

    it('given Thailand > then it counts brands and programmes by state with no filters', async () => {
      const { summary } = await service.summary(
        { country: 'TH' },
        HQ_ACCESS,
        NOW,
      );

      expect(summary.asOf).toBe(NOW.toISOString());
      expect(summary.totals).toEqual({});
      expect(summary.counts.brands_live).toBeGreaterThan(0);
      expect(summary.counts.programs_hidden_by_partner).toBe(1);
      expect(summary.counts.programs_live).toBeGreaterThan(0);
      // Country tabs: every ISO-2 named by a programme, plus GLOBAL.
      expect(summary.items.TH?.counts.brands).toBe(7);
      expect(summary.items.SG?.counts.brands).toBeGreaterThan(0);
      expect(summary.items.GLOBAL?.counts.brands).toBe(3);
    });

    it('given a Singapore-only admin > then items are only their markets', async () => {
      const { summary } = await service.summary(
        { country: 'SG' },
        SG_ONLY,
        NOW,
      );

      expect(Object.keys(summary.items).sort()).toEqual(['SG']);
      expect(summary.items.SG?.counts.brands).toBeGreaterThan(0);
    });

    it('given an admin limited to Singapore > then Thailand summary is refused', async () => {
      await expect(
        service.summary({ country: 'TH' }, SG_ONLY, NOW),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('get', () => {
    it('given Shopee on the TH tab > then TH links show, main link on top, with tabs for every country', async () => {
      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.brand).toEqual({
        _id: String(SHOPEE),
        name: 'Shopee',
        slug: 'shopee-th',
      });
      expect(page.view).toBe('TH');
      expect(page.tabs).toEqual([
        { code: 'ALL', count: 4 },
        { code: 'TH', count: 3 },
        { code: 'SG', count: 1 },
      ]);
      expect(page.link_total).toBe(4);
      expect(page.programmes.map((p) => [p.name, p.state, p.is_main])).toEqual([
        ['Shopee TH - CPS', 'live', true],
        ['Shopee TH (KOL) - CPS', 'inactive', false],
        ['Shopee TH NEW', 'hidden_by_partner', false],
      ]);
      expect(page.main_link).toEqual({
        offer_id: String(CPS),
        set_by: 'ops@gogocash.co',
        set_at: null,
        picked_on: 'country',
      });
      expect(page.customer_rate).toBe(0.29);
      expect(page.partner_rate).toBe(0.42);
      expect(page.fee_percent).toBe(30);
      expect(page.max_cap).toBe(500);
      expect(page.max_cap_currency).toBe('THB');
      expect(page.programmes[0]).toMatchObject({
        max_cap: 500,
        currency: 'THB',
        tracking_days: 60,
        confirm_days: 45,
        flow_type: 'three_step',
      });
      expect(page.programmes[2]).toMatchObject({
        state: 'hidden_by_partner',
        state_at: '2026-10-08T12:00:00.000Z',
      });
      expect(page.media).toEqual({
        logo: 'https://media.gogocash.co/shopee.png',
        cover: 'https://media.gogocash.co/shopee-th-cover.jpg',
        logo_is_brand: true,
        cover_is_brand: false,
        logo_file: null,
        cover_file: null,
      });
      expect(page.info).toMatchObject({
        name: 'Shopee',
        category: 'Marketplace',
        top_brands: true,
        platform: true,
        upsize: null,
        coupon: null,
      });
      expect(page.countries_without_main).toEqual([]);
    });

    it('given a live upsize and live coded coupons > then Brand info rolls them up (#3984)', async () => {
      const now = Date.now();
      const start = new Date(now - 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const end = new Date(now + 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      useOffers((o) =>
        String(o._id) === String(CPS)
          ? {
              upsize_start_date: start,
              upsize_end_date: end,
              upsize_special_commission: 8,
            }
          : {},
      );
      couponModel.find.mockImplementation(() =>
        lean([
          {
            offer_id: CPS,
            disabled: false,
            start_date: start,
            end_date: end,
            quantity: 10,
            quantity_used: 0,
            code: 'SAVE10',
            code_enabled: true,
          },
          {
            offer_id: CPS,
            disabled: false,
            start_date: start,
            end_date: end,
            quantity: 5,
            quantity_used: 0,
            code: 'SAVE20',
            code_enabled: true,
          },
        ]),
      );

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.info.upsize).toMatchObject({
        status: 'live',
        program: 'Shopee TH - CPS',
        start_date: start,
        end_date: end,
        offer_id: String(CPS),
      });
      expect(page.info.coupon).toEqual({
        live_count: 2,
        program: 'Shopee TH - CPS',
        offer_id: String(CPS),
      });
    });

    it('given a country with one live link and no pick > then that link is its main link automatically', async () => {
      const page = await service.get(String(SHOPEE), 'SG', HQ_ACCESS);

      expect(page.programmes.map((p) => p.name)).toEqual(['Shopee SG - CPS']);
      expect(page.main_link).toMatchObject({
        offer_id: String(SG_CPS),
        picked_on: 'auto',
      });
    });

    it('given the All tab > then every link shows with the countries it is main in', async () => {
      const page = await service.get(String(SHOPEE), 'all', HQ_ACCESS);

      expect(page.view).toBe('ALL');
      expect(page.programmes).toHaveLength(4);
      const mainIn = Object.fromEntries(
        page.programmes.map((p) => [p.name, p.main_in]),
      );
      expect(mainIn).toMatchObject({
        'Shopee TH - CPS': ['TH'],
        'Shopee SG - CPS': ['SG'],
        'Shopee TH (KOL) - CPS': [],
      });
      expect(page.main_link).toBeNull();
    });

    it('given two live links in a country and no pick > then that country is listed as needing a main link', async () => {
      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.main_link).toBeNull();
      expect(page.countries_without_main).toEqual(['TH']);
    });

    it('given a brand with only worldwide links > then it gets a tab for every market, each with both links', async () => {
      const page = await service.get(String(TAOBAO), 'TH', HQ_ACCESS);

      expect(page.tabs.map((t) => [t.code, t.count])).toEqual([
        ['ALL', 2],
        ['TH', 2],
        ['SG', 2],
        ['MY', 2],
        ['ID', 2],
        ['PH', 2],
        ['VN', 2],
      ]);
      expect(page.programmes.every((p) => p.is_worldwide)).toBe(true);
    });

    it('given an admin limited to Singapore > then only the SG tab shows and All is refused', async () => {
      const page = await service.get(String(SHOPEE), 'SG', SG_ONLY);

      expect(page.tabs.map((t) => t.code)).toEqual(['SG']);
      await expect(
        service.get(String(SHOPEE), 'ALL', SG_ONLY),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('given a TH country admin on a worldwide brand > then the page offers the logo but not the cover (#2876)', async () => {
      const thOnly: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      brandModel.findById.mockImplementation(() =>
        lean({
          _id: TAOBAO,
          brand_name: 'Taobao',
          is_global: true,
          default_country: 'Thailand',
        }),
      );

      const page = await service.get(String(TAOBAO), 'TH', thOnly);
      const hq = await service.get(String(TAOBAO), 'TH', HQ_ACCESS);

      expect(page.media_edit).toEqual({ logo: true, cover: false });
      expect(hq.media_edit).toEqual({ logo: true, cover: true });
    });

    it('given a country brand in their own country > then a country admin may change logo and cover', async () => {
      const page = await service.get(String(SHOPEE), 'SG', SG_ONLY);

      expect(page.media_edit).toEqual({ logo: true, cover: true });
    });

    it('given the brand has its own cover > then the page shows it, as the app does', async () => {
      brandModel.findById.mockImplementation(() =>
        lean({
          ...BRANDS[0],
          banner: 'https://media.gogocash.co/brand-banners/shopee.webp',
        }),
      );

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.media).toMatchObject({
        cover: 'https://media.gogocash.co/brand-banners/shopee.webp',
        cover_is_brand: true,
      });
    });

    it('given a brand logo the app would not show > then the link logo shows instead', async () => {
      brandModel.findById.mockImplementation(() =>
        lean({ ...BRANDS[0], logo: 'https://cdn.partner.example/shopee.png' }),
      );
      useOffers((o) =>
        String(o._id) === String(CPS)
          ? { logo_desktop: 'https://media.gogocash.co/shopee-th.png' }
          : {},
      );

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.media).toMatchObject({
        logo: 'https://media.gogocash.co/shopee-th.png',
        logo_is_brand: false,
      });
    });

    it('given a brand logo the app would not show > then the Brands list row shows the same logo as the page', async () => {
      brandModel.find.mockImplementation(() =>
        lean(
          BRANDS.map((b) =>
            String(b._id) === String(SHOPEE)
              ? { ...b, logo: 'https://cdn.partner.example/legacy.png' }
              : b,
          ),
        ),
      );
      useOffers((o) =>
        String(o._id) === String(CPS)
          ? { logo_desktop: 'https://media.gogocash.co/shopee-th.png' }
          : {},
      );

      const result = await service.list({ country: 'TH' }, HQ_ACCESS);

      expect(result.data.find((r) => r.name === 'Shopee')?.logo).toBe(
        'https://media.gogocash.co/shopee-th.png',
      );
    });

    it('given two saved picks for one country > then the latest one is the main link', async () => {
      brandModel.findById.mockImplementation(() =>
        lean({
          ...BRANDS[1],
          main_links: [
            {
              country: 'TH',
              offer_id: LAZ_INV,
              set_at: new Date('2026-01-01'),
            },
            { country: 'TH', offer_id: LAZ_AT, set_at: new Date('2026-02-01') },
          ],
        }),
      );

      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.main_link?.offer_id).toBe(String(LAZ_AT));
    });

    // #6002 review L1: every page read works out Make main link's save, so a
    // null stored in `program_orders` (which `savedOrderFor` skips) must not
    // break the read.
    it('given a null entry in the saved program orders > then the page still loads, reads the TH order and works out Make main link', async () => {
      brandModel.findById.mockImplementation(() =>
        lean({
          ...BRANDS[1],
          program_orders: [
            null,
            {
              country: 'TH',
              offer_ids: [LAZ_AT, LAZ_INV],
              in_use_offer_id: null,
              set_by: 'ops@gogocash.co',
              set_at: new Date('2026-10-01T00:00:00.000Z'),
            },
          ],
        }),
      );

      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.program_order).toMatchObject({ country: 'TH', saved: true });
      expect(
        page.programmes.map((p) => [p.offer_id, p.place, p.can_make_main]),
      ).toEqual([
        [String(LAZ_AT), 0, true],
        [String(LAZ_INV), 1, true],
      ]);
    });

    it('given an admin limited to Singapore > then the page names no country outside Singapore', async () => {
      const page = await service.get(String(SHOPEE), 'SG', SG_ONLY);

      expect(page.countries).toEqual(['SG']);
      expect(page.link_total).toBe(1);
      expect(page.programmes.flatMap((p) => p.main_in)).toEqual(['SG']);
    });

    it('given no main link yet but a programme is already in Top Brands > then Top Brands shows on', async () => {
      useOffers(lazadaBothTopBrands);

      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.main_link).toBeNull();
      expect(page.info.top_brands).toBe(true);
    });

    it('given Lazada TH with an Involve link and an AccessTrade link > then no link is suggested because their rates cannot be compared, the rate-check fields are read, and nothing is saved', async () => {
      useOffers((o) =>
        String(o._id) === String(LAZ_AT)
          ? {
              cashback_allowed: true,
              commission_store: 2.4,
              partner_last_sync_state: 'failed',
              partner_last_sync_error: 'provider_request_failed',
            }
          : { cashback_allowed: true },
      );

      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.link_suggestions).toHaveLength(1);
      expect(page.link_suggestions[0]).toMatchObject({
        country: 'TH',
        suggested_offer_id: null,
        current_main_offer_id: null,
        matches_main: false,
        reason: 'rates_not_comparable',
        rates_comparable: false,
      });
      expect(
        page.link_suggestions[0].candidates.map((c) => [
          c.offer_id,
          c.eligible,
        ]),
      ).toEqual([
        [String(LAZ_AT), true],
        [String(LAZ_INV), true],
      ]);
      expect(page.link_suggestions[0].candidates[0].warnings).toEqual([
        'rate_check_failed',
      ]);
      const calls = offerModel.find.mock.calls;
      const projection = calls[calls.length - 1]?.[1] as string;
      expect(projection).toContain('partner_last_sync_state');
      expect(projection).toContain('consecutive_mint_failures');
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a TH link whose Cashback % is 0 but whose product-type row shows 6.66% (#3129) > then the page suggests it at the rate the app shows, loads the rows for this page only, and returns no row data', async () => {
      useOffers((o) =>
        String(o._id) === String(NEW)
          ? {
              cashback_allowed: true,
              partner_availability: 'available',
              commission_store: 0,
              product_type: [
                {
                  name: 'All products',
                  commission_info: '6.66',
                  deeplink: 'https://invl.us/raw-row',
                },
              ],
            }
          : { cashback_allowed: true },
      );

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.link_suggestions[0]).toMatchObject({
        country: 'TH',
        suggested_offer_id: String(NEW),
        current_main_offer_id: String(CPS),
        matches_main: false,
        reason: 'highest_rate',
        rates_comparable: true,
      });
      expect(
        page.link_suggestions[0].candidates.find(
          (c) => c.offer_id === String(NEW),
        ),
      ).toMatchObject({
        eligible: true,
        excluded_reason: null,
        rate: 6.66,
        member_rate: '6.66%',
      });
      // What stays the same: the stored pick, the customer rate and the row.
      expect(
        page.programmes.find((p) => p.offer_id === String(NEW))?.highest_rate,
      ).toBeNull();
      expect(page.main_link?.offer_id).toBe(String(CPS));
      expect(page.customer_rate).toBe(0.29);
      expect(JSON.stringify(page.link_suggestions)).not.toMatch(
        /invl\.us|commission_info/,
      );
      const calls = offerModel.find.mock.calls;
      const projection = String(calls[calls.length - 1]?.[1]).split(' ');
      expect(projection).toContain('product_type');
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given Shopee TH where the switched-off KOL link has the top rate > then the live main link is the suggestion', async () => {
      useOffers(() => ({ cashback_allowed: true }));

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.link_suggestions[0]).toMatchObject({
        suggested_offer_id: String(CPS),
        matches_main: true,
        reason: 'only_eligible_link',
      });
      const kol = page.link_suggestions[0].candidates.find(
        (c) => c.offer_id === String(KOL),
      );
      expect(kol?.excluded_reason).toBe('not_live');
    });

    it('given the KOL link switched back on but the partner does not allow cashback on it > then it shows so, is left out of the suggestion, and the main link stays', async () => {
      useOffers((o) =>
        String(o._id) === String(KOL)
          ? { disabled: false, cashback_allowed: false }
          : { cashback_allowed: true },
      );

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(
        page.programmes.find((p) => p.offer_id === String(KOL))?.state,
      ).toBe('cashback_not_allowed');
      expect(page.main_link?.offer_id).toBe(String(CPS));
      expect(page.countries_without_main).toEqual([]);
      expect(page.link_suggestions[0]).toMatchObject({
        suggested_offer_id: String(CPS),
        reason: 'only_eligible_link',
      });
      const kol = page.link_suggestions[0].candidates.find(
        (c) => c.offer_id === String(KOL),
      );
      expect(kol?.excluded_reason).toBe('cashback_not_allowed');
      const calls = offerModel.find.mock.calls;
      const projection = String(calls[calls.length - 1]?.[1]).split(' ');
      expect(projection).toContain('cashback_allowed');
    });

    it('given a stored TH pick on a link later marked cashback not allowed > then TH falls back to its only live link', async () => {
      useOffers((o) =>
        String(o._id) === String(KOL)
          ? { disabled: false, cashback_allowed: false }
          : {},
      );
      brandModel.findById.mockImplementation(() =>
        lean({
          ...BRANDS[0],
          main_links: [{ country: 'TH', offer_id: KOL, set_by: 'hq' }],
        }),
      );

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.main_link).toMatchObject({
        offer_id: String(CPS),
        picked_on: 'auto',
      });
      expect(page.customer_rate).toBe(0.29);
    });

    it('given the brands list > then a link the partner does not allow cashback on is never counted as live', async () => {
      useOffers((o) =>
        String(o._id) === String(KOL)
          ? { disabled: false, cashback_allowed: false }
          : {},
      );

      const result = await service.list({ country: 'TH' }, HQ_ACCESS);

      const projection = String(offerModel.find.mock.calls[0]?.[1]).split(' ');
      expect(projection).toContain('cashback_allowed');
      const shopee = result.data.find((r) => r.name === 'Shopee');
      expect(
        shopee?.programmes.find((p) => p.offer_id === String(KOL))?.state,
      ).toBe('cashback_not_allowed');
      expect(shopee?.main_link?.offer_id).toBe(String(CPS));
    });

    it('given a higher-rate Lazada TH link whose "Partner allows cashback" was never answered (#3112) > then the answered link is suggested and nothing is picked or saved', async () => {
      useOffers((o) =>
        String(o._id) === String(LAZ_AT)
          ? { commission_store: 2.4 }
          : { cashback_allowed: true },
      );

      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.link_suggestions[0]).toMatchObject({
        suggested_offer_id: String(LAZ_INV),
        reason: 'only_eligible_link',
      });
      expect(
        page.link_suggestions[0].candidates.find(
          (c) => c.offer_id === String(LAZ_AT),
        ),
      ).toMatchObject({
        eligible: false,
        excluded_reason: 'cashback_unanswered',
      });
      // Serving is unchanged: the unanswered link is still live, so TH still
      // waits for an admin's pick rather than taking the suggestion.
      expect(page.main_link).toBeNull();
      expect(page.countries_without_main).toEqual(['TH']);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a better link than the stored TH main link > then it is only suggested: the main link and Top Brands stay as they are', async () => {
      useOffers((o) =>
        String(o._id) === String(NEW)
          ? { cashback_allowed: true, partner_availability: 'available' }
          : { cashback_allowed: true },
      );

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.link_suggestions[0]).toMatchObject({
        suggested_offer_id: String(NEW),
        current_main_offer_id: String(CPS),
        matches_main: false,
        reason: 'highest_rate',
      });
      expect(page.main_link).toMatchObject({
        offer_id: String(CPS),
        picked_on: 'country',
      });
      expect(page.customer_rate).toBe(0.29);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a country admin > then suggestions come only for their own country tab', async () => {
      useOffers(() => ({ cashback_allowed: true }));
      const thOnly: AdminGeoAccess = {
        scope: { kind: 'country', countries: ['TH'] } as never,
        countrySet: ['TH'],
      };

      const page = await service.get(String(SHOPEE), 'TH', thOnly);

      expect(page.link_suggestions.map((s) => s.country)).toEqual(['TH']);
      await expect(
        service.get(String(SHOPEE), 'TH', SG_ONLY),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('given the All tab > then there is one suggestion per country with more than one link', async () => {
      const page = await service.get(String(SHOPEE), 'ALL', HQ_ACCESS);

      expect(page.link_suggestions.map((s) => s.country)).toEqual(['TH']);
    });

    it('given a country with one link > then no suggestion is shown', async () => {
      const page = await service.get(String(SHOPEE), 'SG', HQ_ACCESS);

      expect(page.link_suggestions).toEqual([]);
    });

    it('given the brands list > then the rate-check fields are not loaded for every offer', async () => {
      await service.list({ country: 'TH' }, HQ_ACCESS);

      const projection = offerModel.find.mock.calls[0]?.[1] as string;
      expect(projection).not.toContain('partner_last_sync_state');
    });

    it('given the brands list > then product-type rows are not loaded for every offer', async () => {
      await service.list({ country: 'TH' }, HQ_ACCESS);

      const projection = String(offerModel.find.mock.calls[0]?.[1]).split(' ');
      expect(projection).not.toContain('product_type');
    });

    it('given a brand with no programme in that country > then it is not found', async () => {
      await expect(
        service.get(String(LAZADA), 'SG', HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('given a bad brand id > then it is refused', async () => {
      await expect(
        service.get('not-an-id', 'TH', HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('updateInfo', () => {
    const ACTOR = { id: 'admin-1', label: 'Admin One' };
    const infoWrites = () =>
      offerModel.updateMany.mock.calls.map(([filter, update, options]) => ({
        ids: (filter._id.$in as unknown[]).map(String).sort(),
        set: update.$set,
        options,
      }));

    it('given a new slug > then the brand keeps the old one as a former slug and logs the change (#3980)', async () => {
      await service.updateInfo(
        String(SHOPEE),
        'TH',
        { slug: 'Shopee Thailand' },
        HQ_ACCESS,
        ACTOR,
      );

      expect(brandModel.findByIdAndUpdate).toHaveBeenCalledWith(
        SHOPEE,
        {
          $set: {
            brand_slug: 'shopee-thailand',
            former_slugs: ['shopee-th'],
          },
        },
        expect.anything(),
      );
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.info.updated',
          summary: 'Changed the slug from shopee-th to shopee-thailand',
          metadata: expect.objectContaining({
            brand_slug_before: 'shopee-th',
            brand_slug_after: 'shopee-thailand',
          }),
        }),
      );
    });

    it('given a slug another brand already used > then it is refused (#3980)', async () => {
      brandModel.findOne.mockImplementation(() =>
        lean({ _id: LAZADA, brand_slug: 'lazada' }),
      );

      await expect(
        service.updateInfo(
          String(SHOPEE),
          'TH',
          { slug: 'lazada' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("given new brand info > then every link of the brand, in every country, gets only the fields on screen in one write, and Top Brands sits on each country's main link", async () => {
      await service.updateInfo(
        String(SHOPEE),
        'TH',
        {
          name: ' Shopee ',
          top_brands: true,
          platform: true,
          offer_display_tags: {
            brand_category_enabled: true,
            brand_category_label: 'Marketplace',
          },
        },
        HQ_ACCESS,
        ACTOR,
      );

      const writes = infoWrites();
      expect(writes).toHaveLength(1);
      expect(writes[0].ids).toEqual(
        [String(CPS), String(KOL), String(NEW), String(SG_CPS)].sort(),
      );
      // Only the brand-info fields: never Max cap, the rate or the media.
      expect(writes[0].set).toEqual({
        offer_name_display: 'Shopee',
        is_platform: true,
        offer_display_tags: expect.objectContaining({
          brand_category_label: 'Marketplace',
        }),
      });
      // CPS already holds Top Brands; SG's main link takes a slot too.
      expect(
        adminService.updateOffer.mock.calls.map(([id, data]) => [
          String(id),
          data,
        ]),
      ).toEqual([[String(SG_CPS), { extra_store: true }]]);
    });

    it('given the save switch is on > then the brand-info write runs as one transaction', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ enforced }) =>
        enforced(),
      );

      await service.updateInfo(
        String(SHOPEE),
        'TH',
        { name: 'Shopee' },
        HQ_ACCESS,
        ACTOR,
      );

      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).toHaveBeenCalledTimes(1);
      expect(infoWrites()[0].options).toEqual({ session: SESSION });
    });

    it('given a brand-info save > then it is logged with who made it and what changed', async () => {
      await service.updateInfo(
        String(SHOPEE),
        'TH',
        { name: 'Shopee', platform: true },
        HQ_ACCESS,
        ACTOR,
      );

      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_id: 'admin-1',
          actor_label: 'Admin One',
          action: 'brand.info.updated',
          entity_type: 'brand',
          entity_id: String(SHOPEE),
          summary: 'Changed the brand name, platform brand on 4 links',
        }),
      );
    });

    it('given Top Brands fails part-way > then every link already has the new name, and the error is shown', async () => {
      adminService.updateOffer.mockImplementation(
        async (id: string, data: Record<string, unknown>) => {
          if (String(id) === String(SG_CPS) && data.extra_store === true) {
            throw new BadRequestException(
              'Top brands is limited to 10 offers.',
            );
          }
          return {};
        },
      );

      await expect(
        service.updateInfo(
          String(SHOPEE),
          'TH',
          { name: 'Shopee', top_brands: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      // The name reaches every link on its own, before any Top Brands write.
      expect(infoWrites()).toHaveLength(1);
      expect(infoWrites()[0].set).toEqual({ offer_name_display: 'Shopee' });
    });

    it('given Top Brands on while no main link is chosen > then it is refused before anything is saved', async () => {
      await expect(
        service.updateInfo(
          String(LAZADA),
          'TH',
          { top_brands: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
    });

    it('given no main link yet and Top Brands already on > then other brand info still saves and Top Brands is left as it is', async () => {
      useOffers(lazadaBothTopBrands);

      await service.updateInfo(
        String(LAZADA),
        'TH',
        { name: 'Lazada', top_brands: true },
        HQ_ACCESS,
        ACTOR,
      );

      expect(infoWrites()).toHaveLength(1);
      expect(infoWrites()[0].set).toEqual({ offer_name_display: 'Lazada' });
      expect(adminService.updateOffer).not.toHaveBeenCalled();
    });

    it('given nothing to change > then it is refused', async () => {
      await expect(
        service.updateInfo(String(SHOPEE), 'TH', {}, HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('setMainLink', () => {
    /** The one main-link write: which picks it clears and which it adds. */
    const mainLinkWrite = () => {
      expect(brandModel.updateOne).toHaveBeenCalledTimes(1);
      const [filter, pipeline, options] = brandModel.updateOne.mock.calls[0];
      const [kept, added] = pipeline[0].$set.main_links.$concatArrays;
      return {
        filter,
        options,
        cleared: kept.$filter.cond.$not[0].$in[1] as string[],
        added: added.$literal as Array<Record<string, unknown>>,
      };
    };

    beforeEach(() => {
      // #2879 S1: Make main link needs "Partner allows cashback" answered. These
      // cases pick answered programmes unless they set their own answer.
      offerModel.find.mockImplementation(
        (filter: { brand_id?: Types.ObjectId }) =>
          lean(
            OFFERS.filter(
              (o) =>
                !filter?.brand_id ||
                String(o.brand_id) === String(filter.brand_id),
            ).map((o) => ({ cashback_allowed: true, ...o })),
          ),
      );
    });

    it('given a live programme > then it is stored as the main link for that country in one write, and logged', async () => {
      await service.setMainLink(
        String(LAZADA),
        'TH',
        String(LAZ_AT),
        HQ_ACCESS,
        ACTOR,
      );

      const write = mainLinkWrite();
      expect(write.filter).toEqual({ _id: LAZADA });
      // Mongoose refuses a pipeline update without this option.
      expect(write.options).toEqual({ updatePipeline: true });
      expect(write.cleared).toEqual(['TH']);
      expect(write.added).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: LAZ_AT,
          set_by: ACTOR.label,
        }),
      ]);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.main_link.set',
          entity_id: String(LAZADA),
          actor_id: ACTOR.id,
        }),
      );
    });

    it('given the country typed in lower case > then it is saved as that country, the same as the tab', async () => {
      await service.setMainLink(
        String(LAZADA),
        'th',
        String(LAZ_AT),
        HQ_ACCESS,
        ACTOR,
      );

      const write = mainLinkWrite();
      expect(write.cleared).toEqual(['TH']);
      expect(write.added).toEqual([
        expect.objectContaining({ country: 'TH', offer_id: LAZ_AT }),
      ]);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: expect.stringContaining('in Thailand'),
        }),
      );
    });

    it('given the All tab reached as "global" > then it is the brand-wide pick, the same as ALL', async () => {
      await service.setMainLink(
        String(SHOPEE),
        'global',
        String(SG_CPS),
        HQ_ACCESS,
        ACTOR,
      );

      expect(mainLinkWrite().cleared).toEqual(['ALL', 'SG']);
    });

    it('given the main-link write fails after Top Brands moved > then Top Brands is put back and the error is shown', async () => {
      brandModel.updateOne.mockRejectedValueOnce(new Error('write failed'));

      await expect(
        service.setMainLink(
          String(SHOPEE),
          'ALL',
          String(SG_CPS),
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow('write failed');

      const moves = adminService.updateOffer.mock.calls.map(([id, data]) => [
        String(id),
        data.extra_store,
      ]);
      // SG's link took a Top Brands slot, then gave it back.
      expect(moves).toEqual([
        [String(SG_CPS), true],
        [String(SG_CPS), false],
      ]);
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a pick on the All tab > then it replaces the country picks wherever that link works', async () => {
      await service.setMainLink(
        String(SHOPEE),
        'ALL',
        String(SG_CPS),
        HQ_ACCESS,
        ACTOR,
      );

      const write = mainLinkWrite();
      expect(write.filter).toEqual({ _id: SHOPEE });
      expect(write.cleared).toEqual(['ALL', 'SG']);
      expect(write.added).toEqual([
        expect.objectContaining({ country: 'ALL', offer_id: SG_CPS }),
      ]);
    });

    it('given a worldwide link picked on the All tab > then every country pick is replaced', async () => {
      await service.setMainLink(
        String(TAOBAO),
        'ALL',
        String(TB_DEEP),
        HQ_ACCESS,
        ACTOR,
      );

      expect(mainLinkWrite().cleared).toEqual([
        'ALL',
        'TH',
        'SG',
        'MY',
        'ID',
        'PH',
        'VN',
      ]);
    });

    it("given a link that does not work in that country > then it cannot be that country's main link", async () => {
      await expect(
        service.setMainLink(
          String(SHOPEE),
          'SG',
          String(CPS),
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given an inactive programme > then it can never be the main link', async () => {
      await expect(
        service.setMainLink(
          String(SHOPEE),
          'TH',
          String(KOL),
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a link the partner does not allow cashback on, with its Live switch on > then it can never be the main link, and the reason says so', async () => {
      useOffers((o) =>
        String(o._id) === String(KOL)
          ? { disabled: false, cashback_allowed: false }
          : {},
      );

      const attempt = service.setMainLink(
        String(SHOPEE),
        'TH',
        String(KOL),
        HQ_ACCESS,
        ACTOR,
      );

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(/partner does not allow cashback/);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a programme from another brand > then it is not found', async () => {
      await expect(
        service.setMainLink(
          String(SHOPEE),
          'TH',
          String(AGODA),
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('given the old main link was a Top Brand > then Top Brands moves to the new main link, old one first', async () => {
      const LIVE_2 = new Types.ObjectId();
      OFFERS.push({
        _id: LIVE_2,
        brand_id: SHOPEE,
        offer_name: 'Shopee TH - Optimise',
        source: 'optimise',
        ...TH,
      } as never);
      try {
        await service.setMainLink(
          String(SHOPEE),
          'TH',
          String(LIVE_2),
          HQ_ACCESS,
          ACTOR,
        );
      } finally {
        OFFERS.pop();
      }

      expect(adminService.updateOffer.mock.calls).toEqual([
        [String(CPS), { extra_store: false }, HQ_ACCESS],
        [String(LIVE_2), { extra_store: true }, HQ_ACCESS],
      ]);
    });

    it('given moving Top Brands fails > then the main link is not changed and the old holder keeps its slot', async () => {
      const LIVE_2 = new Types.ObjectId();
      OFFERS.push({
        _id: LIVE_2,
        brand_id: SHOPEE,
        offer_name: 'Shopee TH - Optimise',
        source: 'optimise',
        ...TH,
      } as never);
      adminService.updateOffer.mockImplementation(
        async (id: string, data: Record<string, unknown>) => {
          if (String(id) === String(LIVE_2) && data.extra_store === true) {
            throw new BadRequestException(
              'Top brands is limited to 10 offers.',
            );
          }
          return {};
        },
      );
      try {
        await expect(
          service.setMainLink(
            String(SHOPEE),
            'TH',
            String(LIVE_2),
            HQ_ACCESS,
            ACTOR,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
      } finally {
        OFFERS.pop();
      }

      expect(brandModel.updateOne).not.toHaveBeenCalled();
      const calls = adminService.updateOffer.mock.calls;
      expect(calls[calls.length - 1]).toEqual([
        String(CPS),
        { extra_store: true },
        HQ_ACCESS,
      ]);
    });

    it('given a new All-tab pick that does not work in every country > then countries that used the old All pick keep it', async () => {
      const WW = new Types.ObjectId();
      OFFERS.push({
        _id: WW,
        brand_id: SHOPEE,
        offer_name: 'Shopee Global',
        source: 'involve',
        is_global: true,
        countries_iso: ['INTERNATIONAL'],
      } as never);
      brandModel.findById.mockImplementation(() =>
        lean({
          ...BRANDS[0],
          main_links: [{ country: 'ALL', offer_id: WW, set_by: 'hq' }],
        }),
      );
      try {
        await service.setMainLink(
          String(SHOPEE),
          'ALL',
          String(CPS),
          HQ_ACCESS,
          ACTOR,
        );
      } finally {
        OFFERS.pop();
      }

      expect(mainLinkWrite().added).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ country: 'ALL', offer_id: CPS }),
          expect.objectContaining({ country: 'SG', offer_id: WW }),
        ]),
      );
    });

    it('given no main link yet and both programmes already in Top Brands > then choosing one leaves Top Brands on it alone', async () => {
      useOffers((o) => ({ cashback_allowed: true, ...lazadaBothTopBrands(o) }));

      await service.setMainLink(
        String(LAZADA),
        'TH',
        String(LAZ_AT),
        HQ_ACCESS,
        ACTOR,
      );

      expect(adminService.updateOffer.mock.calls).toEqual([
        [String(LAZ_INV), { extra_store: false }, HQ_ACCESS],
      ]);
    });

    it.each<[string, object]>([
      ['null (a new partner row)', { cashback_allowed: null }],
      ['missing (a row from before the question)', {}],
    ])(
      'given a live programme whose "Partner allows cashback" is %s > then it cannot be the main link: 409 CASHBACK_ALLOWED_UNANSWERED, and nothing is saved, moved or logged',
      async (_label, answer) => {
        // Both Lazada links are in Top Brands, so a Top Brands move would show.
        useOffers((o) =>
          String(o.brand_id) === String(LAZADA)
            ? {
                extra_store: true,
                ...(String(o._id) === String(LAZ_AT)
                  ? answer
                  : { cashback_allowed: true }),
              }
            : { cashback_allowed: true },
        );

        const failure = await service
          .setMainLink(String(LAZADA), 'TH', String(LAZ_AT), HQ_ACCESS, ACTOR)
          .catch((e: unknown) => e);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getStatus()).toBe(409);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'CASHBACK_ALLOWED_UNANSWERED',
          message: expect.stringMatching(/Partner allows cashback/),
        });
        expect(brandModel.updateOne).not.toHaveBeenCalled();
        expect(adminService.updateOffer).not.toHaveBeenCalled();
        expect(activity.append).not.toHaveBeenCalled();
      },
    );

    it('given an admin limited to Singapore > then a Thai main link is refused', async () => {
      await expect(
        service.setMainLink(
          String(LAZADA),
          'TH',
          String(LAZ_AT),
          SG_ONLY,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  // #2890 slice 3: the page says what this admin's markets let them save, by
  // the saves' own checks: `can_edit_info` for Brand info and, per programme,
  // `can_make_main` for Make main link. Each case reads the flag, then makes
  // the save it stands for: a false flag is a 403 that writes nothing, and a
  // true flag is a save that goes through.
  describe('the page and the saves agree on markets (#2890)', () => {
    const TH_TEAM: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const TH_SG_LEAD: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['th-sg'] },
      countrySet: ['TH', 'SG'],
    };

    const CENTRAL = new Types.ObjectId();
    const C_CPS = new Types.ObjectId();
    const C_APP = new Types.ObjectId();
    const UNIQLO = new Types.ObjectId();
    const U_TH_SG = new Types.ObjectId();
    const U_TH = new Types.ObjectId();
    const U_SG = new Types.ObjectId();
    const KKDAY = new Types.ObjectId();
    const K_WORLD = new Types.ObjectId();
    const K_TH = new Types.ObjectId();
    const WATSONS = new Types.ObjectId();
    const W_TH = new Types.ObjectId();
    const W_SG = new Types.ObjectId();
    const BOOTS = new Types.ObjectId();
    const B_OLD = new Types.ObjectId();
    const B_APP = new Types.ObjectId();
    const B_TH_SG = new Types.ObjectId();

    /** Live, "Partner allows cashback" answered Yes: only markets decide. */
    const LIVE = { source: 'involve', cashback_allowed: true };
    const MARKET_OFFERS = [
      // Central works in Thailand only; its CPS link holds Top Brands.
      {
        _id: C_CPS,
        brand_id: CENTRAL,
        offer_name: 'Central TH - CPS',
        countries_iso: ['TH'],
        extra_store: true,
        ...LIVE,
      },
      {
        _id: C_APP,
        brand_id: CENTRAL,
        offer_name: 'Central TH - App',
        countries_iso: ['TH'],
        ...LIVE,
      },
      // Uniqlo's main link in Thailand also works in Singapore and holds Top
      // Brands; Singapore has a main link of its own.
      {
        _id: U_TH_SG,
        brand_id: UNIQLO,
        offer_name: 'Uniqlo TH and SG - CPS',
        countries_iso: ['TH', 'SG'],
        extra_store: true,
        ...LIVE,
      },
      {
        _id: U_TH,
        brand_id: UNIQLO,
        offer_name: 'Uniqlo TH - App',
        countries_iso: ['TH'],
        ...LIVE,
      },
      {
        _id: U_SG,
        brand_id: UNIQLO,
        offer_name: 'Uniqlo SG - CPS',
        countries_iso: ['SG'],
        ...LIVE,
      },
      // KKday has a worldwide link beside a Thai one, and no Top Brands.
      {
        _id: K_WORLD,
        brand_id: KKDAY,
        offer_name: 'KKday Global - CPS',
        countries_iso: ['INTERNATIONAL'],
        ...LIVE,
      },
      {
        _id: K_TH,
        brand_id: KKDAY,
        offer_name: 'KKday TH - CPS',
        countries_iso: ['TH'],
        ...LIVE,
      },
      // Watsons has a Thai-only link and a separate Singapore-only link, so
      // the TH tab shows only the Thai one (#6002 review M1).
      {
        _id: W_TH,
        brand_id: WATSONS,
        offer_name: 'Watsons TH - CPS',
        countries_iso: ['TH'],
        ...LIVE,
      },
      {
        _id: W_SG,
        brand_id: WATSONS,
        offer_name: 'Watsons SG - CPS',
        countries_iso: ['SG'],
        ...LIVE,
      },
      // Boots' Thai order is the old holder (switched off, still in Top
      // Brands), a Thai link whose taps fail, then a link that also works in
      // Singapore. That last one is in use, so it is the link that would take
      // Top Brands after the Thai link is picked (#6002 review M2).
      {
        _id: B_OLD,
        brand_id: BOOTS,
        offer_name: 'Boots TH - Old',
        countries_iso: ['TH'],
        disabled: true,
        extra_store: true,
        ...LIVE,
      },
      {
        _id: B_APP,
        brand_id: BOOTS,
        offer_name: 'Boots TH - App',
        countries_iso: ['TH'],
        consecutive_mint_failures: 10,
        ...LIVE,
      },
      {
        _id: B_TH_SG,
        brand_id: BOOTS,
        offer_name: 'Boots TH and SG - CPS',
        countries_iso: ['TH', 'SG'],
        ...LIVE,
      },
    ];
    const MARKET_BRANDS = [
      { _id: CENTRAL, brand_name: 'Central', brand_slug: 'central' },
      {
        _id: UNIQLO,
        brand_name: 'Uniqlo',
        brand_slug: 'uniqlo',
        main_links: [
          { country: 'TH', offer_id: U_TH_SG, set_by: 'hq' },
          { country: 'SG', offer_id: U_SG, set_by: 'hq' },
        ],
      },
      { _id: KKDAY, brand_name: 'KKday', brand_slug: 'kkday' },
      { _id: WATSONS, brand_name: 'Watsons', brand_slug: 'watsons' },
      {
        _id: BOOTS,
        brand_name: 'Boots',
        brand_slug: 'boots',
        main_links: [{ country: 'TH', offer_id: B_OLD, set_by: 'hq' }],
        program_orders: [
          {
            country: 'TH',
            offer_ids: [B_OLD, B_APP, B_TH_SG],
            in_use_offer_id: B_TH_SG,
            set_by: 'hq',
          },
        ],
      },
    ];

    beforeEach(() => {
      offerModel.find.mockImplementation(
        (filter: { brand_id?: Types.ObjectId }) =>
          lean(
            MARKET_OFFERS.filter(
              (o) => String(o.brand_id) === String(filter?.brand_id),
            ),
          ),
      );
      brandModel.findById.mockImplementation((id: string) =>
        lean(MARKET_BRANDS.find((b) => String(b._id) === String(id)) ?? null),
      );
    });

    it.each<[string, AdminGeoAccess, Types.ObjectId]>([
      [
        'a Thailand team, on a brand with a link that also works in Singapore',
        TH_TEAM,
        UNIQLO,
      ],
      ['a Thailand team, on a brand with a worldwide link', TH_TEAM, KKDAY],
    ])(
      'given %s > then can_edit_info is false, and the Brand info save is refused with 403 and writes nothing',
      async (_label, access, brand) => {
        const page = await service.get(String(brand), 'TH', access);

        const failure = await service
          .updateInfo(String(brand), 'TH', { name: 'Renamed' }, access, ACTOR)
          .catch((e: unknown) => e);

        expect(page.can_edit_info).toBe(false);
        expect(failure).toBeInstanceOf(ForbiddenException);
        expect((failure as ForbiddenException).message).toBe(
          ADMIN_GEO_OUT_OF_SCOPE,
        );
        expect(offerModel.updateMany).not.toHaveBeenCalled();
        expect(adminService.updateOffer).not.toHaveBeenCalled();
        expect(activity.append).not.toHaveBeenCalled();
      },
    );

    // #6002 review M1: Brand info is written into every link of the brand,
    // so a Singapore link the TH tab does not show still refuses the save.
    it('given a Thailand team, on a brand whose Singapore link is not on the TH tab > then can_edit_info is false, and the Brand info save is refused with 403 and writes nothing', async () => {
      const page = await service.get(String(WATSONS), 'TH', TH_TEAM);

      const failure = await service
        .updateInfo(String(WATSONS), 'TH', { name: 'Renamed' }, TH_TEAM, ACTOR)
        .catch((e: unknown) => e);

      expect(page.programmes.map((p) => p.offer_id)).toEqual([String(W_TH)]);
      expect(page.can_edit_info).toBe(false);
      expect(failure).toBeInstanceOf(ForbiddenException);
      expect((failure as ForbiddenException).message).toBe(
        ADMIN_GEO_OUT_OF_SCOPE,
      );
      expect(offerModel.updateMany).not.toHaveBeenCalled();
      expect(adminService.updateOffer).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it.each<[string, AdminGeoAccess, Types.ObjectId]>([
      [
        'a Thailand team, on a brand whose links all work in Thailand only',
        TH_TEAM,
        CENTRAL,
      ],
      [
        'a Thailand and Singapore region lead, on the brand with a Singapore link',
        TH_SG_LEAD,
        UNIQLO,
      ],
      [
        'a Thailand and Singapore region lead, on the brand with a worldwide link',
        TH_SG_LEAD,
        KKDAY,
      ],
      ['head office, on the brand with a Singapore link', HQ_ACCESS, UNIQLO],
    ])(
      'given %s > then can_edit_info is true, and the Brand info save writes every link of the brand',
      async (_label, access, brand) => {
        const page = await service.get(String(brand), 'TH', access);

        await service.updateInfo(
          String(brand),
          'TH',
          { name: 'Renamed' },
          access,
          ACTOR,
        );

        expect(page.can_edit_info).toBe(true);
        expect(offerModel.updateMany).toHaveBeenCalledTimes(1);
        const [filter] = offerModel.updateMany.mock.calls[0];
        expect((filter._id.$in as unknown[]).map(String).sort()).toEqual(
          MARKET_OFFERS.filter((o) => String(o.brand_id) === String(brand))
            .map((o) => String(o._id))
            .sort(),
        );
      },
    );

    it.each<[string, AdminGeoAccess, Types.ObjectId, Types.ObjectId]>([
      ['a Thailand team picks the worldwide link', TH_TEAM, KKDAY, K_WORLD],
      [
        'a Thailand team picks the link that also works in Singapore',
        TH_TEAM,
        UNIQLO,
        U_TH_SG,
      ],
      [
        'a Thailand team picks a Thai link, so Top Brands would leave the link that also works in Singapore',
        TH_TEAM,
        UNIQLO,
        U_TH,
      ],
      [
        'a Thailand team picks a Thai link whose taps fail, so Top Brands would go to the next link in the order, which also works in Singapore',
        TH_TEAM,
        BOOTS,
        B_APP,
      ],
    ])(
      'given %s > then that programme has can_make_main false, and Make main link is refused with 403 and saves or moves nothing',
      async (_label, access, brand, offer) => {
        const page = await service.get(String(brand), 'TH', access);

        const failure = await service
          .setMainLink(String(brand), 'TH', String(offer), access, ACTOR)
          .catch((e: unknown) => e);

        expect(
          page.programmes.find((p) => p.offer_id === String(offer))
            ?.can_make_main,
        ).toBe(false);
        expect(failure).toBeInstanceOf(ForbiddenException);
        expect((failure as ForbiddenException).message).toBe(
          ADMIN_GEO_OUT_OF_SCOPE,
        );
        expect(brandModel.updateOne).not.toHaveBeenCalled();
        expect(adminService.updateOffer).not.toHaveBeenCalled();
        expect(activity.append).not.toHaveBeenCalled();
      },
    );

    it.each<[string, AdminGeoAccess, Types.ObjectId, Types.ObjectId]>([
      [
        'a Thailand team picks a Thai link of a brand in Thailand only, Top Brands moving inside Thailand',
        TH_TEAM,
        CENTRAL,
        C_APP,
      ],
      [
        'a Thailand team picks the Thai link beside the worldwide one',
        TH_TEAM,
        KKDAY,
        K_TH,
      ],
      [
        'a Thailand and Singapore region lead makes the Top Brands pick',
        TH_SG_LEAD,
        UNIQLO,
        U_TH,
      ],
      [
        'a Thailand and Singapore region lead picks the worldwide link',
        TH_SG_LEAD,
        KKDAY,
        K_WORLD,
      ],
      ['head office makes the Top Brands pick', HQ_ACCESS, UNIQLO, U_TH],
    ])(
      'given %s > then that programme has can_make_main true, and Make main link saves it',
      async (_label, access, brand, offer) => {
        const page = await service.get(String(brand), 'TH', access);

        await service.setMainLink(
          String(brand),
          'TH',
          String(offer),
          access,
          ACTOR,
        );

        expect(
          page.programmes.find((p) => p.offer_id === String(offer))
            ?.can_make_main,
        ).toBe(true);
        expect(brandModel.updateOne).toHaveBeenCalledTimes(1);
        expect(activity.append).toHaveBeenCalledWith(
          expect.objectContaining({ action: 'brand.main_link.set' }),
        );
      },
    );
  });
});
