import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import {
  CARD_BRAND_FIELDS,
  TOP_BRAND_CARD_FIELDS,
  type OfferPublicCmsReadPort,
} from './offer-public-cms-read.port';

/**
 * The contract every `OfferPublicCmsReadPort` adapter keeps (#6463 Part 8).
 * The MongoDB adapter runs it on a real replica set and on the in-memory fake
 * CI runs.
 *
 * Each condition of a read is named by a row that matches every other
 * condition and differs in that one alone, stored BEFORE the row the read
 * should find, so a read that lost the condition lands on the decoy. Each
 * value of a list (`$in`) has a row that matches only through it. A bound is
 * named by a row exactly on it, and the group key by rows that share every
 * other field. A store failure is a thrown error, never an empty answer.
 */

export type PublicCmsCollection =
  | 'banners'
  | 'all_brand_banners'
  | 'specific_page_banners'
  | 'topbrandconfigs'
  | 'landingrailconfigs'
  | 'offers'
  | 'brands'
  | 'conversions';

type Row = Record<string, unknown>;

export interface OfferPublicCmsReadContractHarness {
  port(): OfferPublicCmsReadPort;
  reset(): Promise<void>;
  /**
   * Store rows as they are, in this order. An `_id` or `brand_id` given as a
   * 24-hex string is stored as the store's identifier.
   */
  insert(collection: PublicCmsCollection, docs: Row[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose every read fails once a row is there to read. */
  brokenPort(): OfferPublicCmsReadPort;
}

const SINCE = new Date('2026-08-17T05:00:00.000Z');
const BEFORE_SINCE = new Date(SINCE.getTime() - 1);
const AFTER_SINCE = new Date('2026-11-14T05:00:00.000Z');

/** The keys a banner reads as when only `_id`, `image_1` and `market` are stored. */
const BANNER_KEYS = [
  '_id',
  'image_1',
  'link_1',
  'link_2',
  'link_3',
  'link_4',
  'link_5',
  'link_kind_1',
  'link_kind_2',
  'link_kind_3',
  'link_kind_4',
  'link_kind_5',
  'market',
] as const;

export function describeOfferPublicCmsReadPortContract(
  name: string,
  makeHarness: () => OfferPublicCmsReadContractHarness,
): void {
  describe(`OfferPublicCmsReadPort contract: ${name}`, () => {
    const harness = makeHarness();
    const port = () => harness.port();
    const id = (n: number) => harness.idAt(n);
    const idsOf = (rows: Row[]) => rows.map((row) => row._id).sort();

    beforeEach(() => harness.reset());

    /** A live offer with every card field and fields a card never reads. */
    const liveOffer = (n: number, fields: Row = {}): Row => ({
      _id: id(n),
      offer_id: n,
      source: 'involve',
      offer_name: `Shop ${n}`,
      offer_name_display: `Shop ${n} Display`,
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      brand_id: id(9000 + n),
      logo: `https://cdn.example/${n}/logo.png`,
      logo_desktop: `https://cdn.example/${n}/desktop.png`,
      logo_mobile: `https://cdn.example/${n}/mobile.png`,
      logo_circle: `https://cdn.example/${n}/circle.png`,
      banner: `https://cdn.example/${n}/banner.png`,
      banner_mobile: `https://cdn.example/${n}/banner-mobile.png`,
      commission_store: 5,
      product_type: [{ name: 'All', amount: '5' }],
      tracking_link: 'https://track.example/secret',
      commissions: [{ rate: '9%' }],
      countries_iso: ['TH'],
      ...fields,
    });

    /** One curated entry as the admin panel stores it. */
    const entry = (n: number) => ({ offerId: id(n), cashback: '9%' });

    // ------------------------------------------------------------ banners

    describe('findHomeBanner', () => {
      it('answers the banner of the market asked for, never one of another market', async () => {
        await harness.insert('banners', [
          { _id: id(2), market: 'TH', image_1: 'th.png' },
          { _id: id(1), market: 'VN', image_1: 'vn.png' },
        ]);

        await expect(port().findHomeBanner('VN')).resolves.toMatchObject({
          _id: id(1),
        });
        await expect(port().findHomeBanner('TH')).resolves.toMatchObject({
          _id: id(2),
        });
        await expect(port().findHomeBanner('MY')).resolves.toBeNull();
      });

      it('answers the legacy document for null, never one with a market', async () => {
        await harness.insert('banners', [
          { _id: id(2), market: 'TH', image_1: 'th.png' },
          { _id: id(1), image_1: 'legacy.png' },
        ]);

        await expect(port().findHomeBanner(null)).resolves.toMatchObject({
          _id: id(1),
        });
      });

      it('answers null for null when only documents with a market are stored', async () => {
        await harness.insert('banners', [
          { _id: id(2), market: 'TH', image_1: 'th.png' },
        ]);

        await expect(port().findHomeBanner(null)).resolves.toBeNull();
      });

      it('never answers a document whose market is stored as null', async () => {
        await harness.insert('banners', [
          { _id: id(3), market: null, image_1: 'null.png' },
        ]);

        await expect(port().findHomeBanner(null)).resolves.toBeNull();
        await expect(port().findHomeBanner('TH')).resolves.toBeNull();
      });

      it('never answers the legacy document for a named market', async () => {
        await harness.insert('banners', [
          { _id: id(1), image_1: 'legacy.png' },
        ]);

        await expect(port().findHomeBanner('TH')).resolves.toBeNull();
      });

      it('reads a document as the schema does: its defaults filled in, undeclared fields kept, dates kept', async () => {
        const createdAt = new Date('2026-10-01T01:02:03.004Z');
        await harness.insert('banners', [
          {
            _id: id(1),
            market: 'TH',
            image_1: 'th.png',
            link_kind_2: 'app',
            link_2: 'wallet',
            legacy_note: 'kept',
            createdAt,
            __v: 3,
          },
          { _id: id(2), market: 'VN', image_1: 'vn.png' },
        ]);

        const full = await port().findHomeBanner('TH');
        expectPlainRow(full);
        expect(full).toEqual({
          _id: id(1),
          market: 'TH',
          image_1: 'th.png',
          link_1: '',
          link_2: 'wallet',
          link_3: '',
          link_4: '',
          link_5: '',
          link_kind_1: 'external',
          link_kind_2: 'app',
          link_kind_3: 'external',
          link_kind_4: 'external',
          link_kind_5: 'external',
          legacy_note: 'kept',
          createdAt,
          __v: 3,
        });
        expect((full as Row).createdAt).toBeInstanceOf(Date);

        const sparse = await port().findHomeBanner('VN');
        expectExactPortRow(sparse, BANNER_KEYS);
      });
    });

    describe('findPageBanner', () => {
      it('answers the banner of the target in the market asked for, never one of another target or market', async () => {
        await harness.insert('specific_page_banners', [
          { _id: id(3), target: 'product-discovery', market: 'TH' },
          { _id: id(2), target: 'all-shops', market: 'VN' },
          { _id: id(1), target: 'all-shops', market: 'TH' },
        ]);

        await expect(
          port().findPageBanner('all-shops', 'TH'),
        ).resolves.toMatchObject({ _id: id(1), target: 'all-shops' });
        await expect(
          port().findPageBanner('product-discovery', 'VN'),
        ).resolves.toBeNull();
        await expect(
          port().findPageBanner('all-brands', 'TH'),
        ).resolves.toBeNull();
      });

      it('answers the legacy document of the target for null, never one of another target or with a market', async () => {
        await harness.insert('specific_page_banners', [
          { _id: id(3), target: 'all-shops' },
          { _id: id(2), target: 'product-discovery', market: 'TH' },
          { _id: id(1), target: 'product-discovery' },
        ]);

        await expect(
          port().findPageBanner('product-discovery', null),
        ).resolves.toMatchObject({ _id: id(1) });
        await expect(
          port().findPageBanner('all-brands', null),
        ).resolves.toBeNull();
      });

      it('never answers a document whose market is stored as null', async () => {
        await harness.insert('specific_page_banners', [
          { _id: id(1), target: 'all-shops', market: null },
        ]);

        await expect(
          port().findPageBanner('all-shops', null),
        ).resolves.toBeNull();
      });

      it('reads a document as the schema does', async () => {
        await harness.insert('specific_page_banners', [
          { _id: id(1), target: 'all-shops', market: 'TH', image_1: 'a.png' },
        ]);

        const row = await port().findPageBanner('all-shops', 'TH');
        expectExactPortRow(row, [...BANNER_KEYS, 'target']);
      });
    });

    describe('findLegacyAllBrandsBanner', () => {
      it('answers a stored document whatever its market', async () => {
        await harness.insert('all_brand_banners', [
          { _id: id(1), market: 'VN', image_1: 'vn-all-brands.png' },
        ]);

        const row = await port().findLegacyAllBrandsBanner();
        expectExactPortRow(row, BANNER_KEYS);
        expect(row).toMatchObject({ _id: id(1), market: 'VN' });
      });

      it('answers null when the collection holds no document', async () => {
        await expect(port().findLegacyAllBrandsBanner()).resolves.toBeNull();
      });
    });

    // ------------------------------------------------------------ curation

    describe('findTopBrandConfig', () => {
      it('answers the curation of the market asked for, never one of another market', async () => {
        await harness.insert('topbrandconfigs', [
          { _id: id(2), market: 'TH', brandsDesktop: [entry(1)] },
          { _id: id(1), market: 'VN', brandsDesktop: [entry(2)] },
        ]);

        await expect(port().findTopBrandConfig('VN')).resolves.toMatchObject({
          _id: id(1),
        });
        await expect(port().findTopBrandConfig('MY')).resolves.toBeNull();
      });

      it('answers the legacy curation for null, never one with a market or a stored null', async () => {
        await harness.insert('topbrandconfigs', [
          { _id: id(3), market: null, brands: [entry(3)] },
          { _id: id(2), market: 'TH', brands: [entry(2)] },
          { _id: id(1), brands: [entry(1)] },
        ]);

        await expect(port().findTopBrandConfig(null)).resolves.toMatchObject({
          _id: id(1),
        });
      });

      it('answers null for null when only curations with a market are stored', async () => {
        await harness.insert('topbrandconfigs', [
          { _id: id(2), market: 'TH', brands: [entry(2)] },
          { _id: id(3), market: null, brands: [entry(3)] },
        ]);

        await expect(port().findTopBrandConfig(null)).resolves.toBeNull();
      });

      it('never answers the legacy curation for a named market', async () => {
        await harness.insert('topbrandconfigs', [
          { _id: id(1), brands: [entry(1)] },
        ]);

        await expect(port().findTopBrandConfig('TH')).resolves.toBeNull();
      });

      it('reads a curation stored with only the legacy list with empty device lists, and its market as the default TH', async () => {
        await harness.insert('topbrandconfigs', [
          { _id: id(1), brands: [{ offerId: id(7) }] },
        ]);

        const row = await port().findTopBrandConfig(null);
        expectExactPortRow(row, [
          '_id',
          'market',
          'brands',
          'brandsDesktop',
          'brandsMobile',
        ]);
        expect(row).toEqual({
          _id: id(1),
          market: 'TH',
          brands: [{ offerId: id(7), cashback: '' }],
          brandsDesktop: [],
          brandsMobile: [],
        });
      });

      it('keeps each device list as stored, in its order, an empty one empty', async () => {
        await harness.insert('topbrandconfigs', [
          {
            _id: id(1),
            market: 'TH',
            brands: [entry(1)],
            brandsDesktop: [entry(3), entry(1), entry(2)],
            brandsMobile: [],
          },
        ]);

        const row = await port().findTopBrandConfig('TH');
        expect(row?.brandsDesktop).toEqual([entry(3), entry(1), entry(2)]);
        expect(row?.brandsMobile).toEqual([]);
        expectPlainRow(row?.brandsDesktop?.[0]);
      });
    });

    describe('findEnabledLandingRails', () => {
      it('answers the rails of the market unless switched off: enabled true, missing, null or text all count', async () => {
        await harness.insert('landingrailconfigs', [
          { _id: id(9), railId: 'off', market: 'TH', enabled: false },
          { _id: id(8), railId: 'vn', market: 'VN', enabled: true },
          { _id: id(7), railId: 'legacy', enabled: true },
          { _id: id(6), railId: 'null-market', market: null, enabled: true },
          { _id: id(1), railId: 'on', market: 'TH', enabled: true },
          { _id: id(2), railId: 'unset', market: 'TH' },
          { _id: id(3), railId: 'null', market: 'TH', enabled: null },
          { _id: id(4), railId: 'text', market: 'TH', enabled: 'false' },
        ]);

        const rows = await port().findEnabledLandingRails('TH');
        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual([id(1), id(2), id(3), id(4)]);
      });

      it('answers the legacy rails for null, never a rail with a market or a stored null', async () => {
        await harness.insert('landingrailconfigs', [
          { _id: id(9), railId: 'off', enabled: false },
          { _id: id(8), railId: 'th', market: 'TH', enabled: true },
          { _id: id(6), railId: 'null-market', market: null, enabled: true },
          { _id: id(1), railId: 'legacy', enabled: true },
          { _id: id(2), railId: 'legacy-unset' },
        ]);

        expect(idsOf(await port().findEnabledLandingRails(null))).toEqual([
          id(1),
          id(2),
        ]);
      });

      it('answers no rails as an empty list', async () => {
        await harness.insert('landingrailconfigs', [
          { _id: id(1), railId: 'legacy', enabled: true },
        ]);

        await expect(port().findEnabledLandingRails('VN')).resolves.toEqual([]);
      });

      it('reads a rail as the schema does: defaults filled in, the legacy list alone leaves empty device lists', async () => {
        await harness.insert('landingrailconfigs', [
          {
            _id: id(1),
            railId: 'beauty',
            market: 'TH',
            brands: [{ offerId: id(7), cashback: '5%' }],
          },
        ]);

        const [row] = await port().findEnabledLandingRails('TH');
        expectExactPortRow(row, [
          '_id',
          'railId',
          'market',
          'title',
          'emoji',
          'link',
          'cardVariant',
          'position',
          'enabled',
          'brands',
          'brandsDesktop',
          'brandsMobile',
        ]);
        expect(row).toEqual({
          _id: id(1),
          railId: 'beauty',
          market: 'TH',
          title: '',
          emoji: '',
          link: '',
          cardVariant: 'brandLogoBadge',
          position: 0,
          enabled: true,
          brands: [{ offerId: id(7), cashback: '5%' }],
          brandsDesktop: [],
          brandsMobile: [],
        });
      });
    });

    // ------------------------------------------------------------ cards

    describe('findLiveCardOffersByIds', () => {
      /** One decoy per condition of the live rule, each named by its id. */
      const notLive: Array<[string, Row]> = [
        ['disabled', { disabled: true }],
        ['in review', { status: 'pending_review' }],
        ['rejected', { status: 'rejected' }],
        ['unavailable', { partner_availability: 'unavailable' }],
        ['no cashback', { cashback_allowed: false }],
      ];

      it.each(notLive.map(([label, fields], index) => [label, fields, index]))(
        'leaves out an offer that is not live: %s',
        async (_label, fields, index) => {
          const decoy = 10 + (index as number);
          await harness.insert('offers', [
            liveOffer(decoy, fields as Row),
            liveOffer(1),
          ]);

          const rows = await port().findLiveCardOffersByIds([id(decoy), id(1)]);
          expect(idsOf(rows)).toEqual([id(1)]);
        },
      );

      it('counts an offer as live when the fields of the live rule are not stored', async () => {
        const bare = liveOffer(2);
        for (const field of [
          'disabled',
          'status',
          'partner_availability',
          'cashback_allowed',
        ]) {
          delete bare[field];
        }
        await harness.insert('offers', [bare, liveOffer(1)]);

        const rows = await port().findLiveCardOffersByIds([id(1), id(2)]);
        expect(idsOf(rows)).toEqual([id(1), id(2)]);
      });

      it('answers only the offers whose id is in the list', async () => {
        await harness.insert('offers', [
          liveOffer(3),
          liveOffer(1),
          liveOffer(2),
        ]);

        const rows = await port().findLiveCardOffersByIds([id(1), id(2)]);
        expect(idsOf(rows)).toEqual([id(1), id(2)]);
        await expect(port().findLiveCardOffersByIds([])).resolves.toEqual([]);
      });

      it('answers `_id` and the card fields, and nothing else', async () => {
        await harness.insert('offers', [liveOffer(1)]);

        const [row] = await port().findLiveCardOffersByIds([id(1)]);
        expectExactPortRow(row, ['_id', ...TOP_BRAND_CARD_FIELDS]);
        expect(row).toEqual({
          _id: id(1),
          brand_id: id(9001),
          offer_id: 1,
          offer_name: 'Shop 1',
          offer_name_display: 'Shop 1 Display',
          logo: 'https://cdn.example/1/logo.png',
          logo_desktop: 'https://cdn.example/1/desktop.png',
          logo_mobile: 'https://cdn.example/1/mobile.png',
          logo_circle: 'https://cdn.example/1/circle.png',
          banner: 'https://cdn.example/1/banner.png',
          banner_mobile: 'https://cdn.example/1/banner-mobile.png',
          commission_store: 5,
          product_type: [{ name: 'All', amount: '5' }],
        });
      });

      it('reads a card row as the schema does: an unstored product type list is empty', async () => {
        const sparse = liveOffer(1);
        for (const field of [
          'brand_id',
          'offer_name_display',
          'logo',
          'logo_desktop',
          'logo_mobile',
          'logo_circle',
          'banner',
          'banner_mobile',
          'commission_store',
          'product_type',
        ]) {
          delete sparse[field];
        }
        await harness.insert('offers', [sparse]);

        const [row] = await port().findLiveCardOffersByIds([id(1)]);
        expect(row).toEqual({
          _id: id(1),
          offer_id: 1,
          offer_name: 'Shop 1',
          product_type: [],
        });
      });

      it('fails the read for an id that cannot name a stored offer', async () => {
        await harness.insert('offers', [liveOffer(1)]);

        await expect(
          port().findLiveCardOffersByIds(['not-an-id', id(1)]),
        ).rejects.toThrow();
      });
    });

    describe('findLiveCardOffersByOfferIds', () => {
      const notLive: Array<[string, Row]> = [
        ['disabled', { disabled: true }],
        ['in review', { status: 'pending_review' }],
        ['rejected', { status: 'rejected' }],
        ['unavailable', { partner_availability: 'unavailable' }],
        ['no cashback', { cashback_allowed: false }],
      ];

      it.each(notLive.map(([label, fields], index) => [label, fields, index]))(
        'leaves out an offer that is not live: %s',
        async (_label, fields, index) => {
          const decoy = 10 + (index as number);
          await harness.insert('offers', [
            liveOffer(decoy, fields as Row),
            liveOffer(1),
          ]);

          const rows = await port().findLiveCardOffersByOfferIds([decoy, 1]);
          expect(idsOf(rows)).toEqual([id(1)]);
        },
      );

      it('answers only the offers whose provider offer id is in the list, every source of it', async () => {
        await harness.insert('offers', [
          liveOffer(3),
          liveOffer(1),
          liveOffer(4, { offer_id: 1, source: 'accesstrade' }),
          liveOffer(2),
        ]);

        const rows = await port().findLiveCardOffersByOfferIds([1, 2]);
        expect(idsOf(rows)).toEqual([id(1), id(2), id(4)]);
        await expect(port().findLiveCardOffersByOfferIds([])).resolves.toEqual(
          [],
        );
      });

      it('answers `_id` and the card fields, and nothing else', async () => {
        await harness.insert('offers', [liveOffer(1)]);

        const [row] = await port().findLiveCardOffersByOfferIds([1]);
        expectExactPortRow(row, ['_id', ...TOP_BRAND_CARD_FIELDS]);
        expect(row).toMatchObject({ _id: id(1), brand_id: id(9001) });
      });
    });

    describe('findCardBrands', () => {
      const brand = (n: number, fields: Row = {}): Row => ({
        _id: id(n),
        brand_name: `Brand ${n}`,
        logo: `https://media.example/${n}/logo.png`,
        logo_asset: { provider: 'r2', url: `https://media.example/${n}.png` },
        logo_circle: `https://media.example/${n}/circle.png`,
        logo_circle_asset: { provider: 'r2', url: `https://m.example/${n}` },
        banner: `https://media.example/${n}/banner.png`,
        banner_asset: { provider: 'r2', url: `https://media.example/b${n}` },
        disabled: false,
        brand_description: 'never read by a card',
        ...fields,
      });

      const withoutDisabled = (row: Row): Row => {
        const { disabled: _disabled, ...rest } = row;
        return rest;
      };

      it('answers the brands in the list that are not switched off', async () => {
        await harness.insert('brands', [
          brand(9, { disabled: true }),
          brand(8),
          brand(1),
          withoutDisabled(brand(2)),
          brand(3, { disabled: null }),
        ]);

        const rows = await port().findCardBrands([id(9), id(1), id(2), id(3)]);
        expectPlainRow(rows);
        expect(idsOf(rows)).toEqual([id(1), id(2), id(3)]);
      });

      it('answers `_id` and the presentation fields, and nothing else', async () => {
        await harness.insert('brands', [brand(1)]);

        const [row] = await port().findCardBrands([id(1)]);
        expectExactPortRow(row, ['_id', ...CARD_BRAND_FIELDS]);
        expect(row).toMatchObject({ _id: id(1), brand_name: 'Brand 1' });
      });
    });

    // ------------------------------------------------------------ ranking

    describe('rankApprovedConversionOfferIds', () => {
      let serial = 0;
      /** `count` conversions of one offer; every other field is shared. */
      const conversions = (
        offerId: unknown,
        count: number,
        fields: Row = {},
      ): Row[] =>
        Array.from({ length: count }, () => {
          serial += 1;
          return {
            conversion_id: `cv-${serial}`,
            offer_id: offerId,
            merchant_id: 7,
            user_id: 'member-1',
            conversion_status: 'approved',
            datetime_conversion: AFTER_SINCE,
            ...fields,
          };
        });

      it('answers the offer ids, the most conversions first', async () => {
        await harness.insert('conversions', [
          ...conversions(101, 4),
          ...conversions(102, 5),
          ...conversions(103, 3),
        ]);

        await expect(
          port().rankApprovedConversionOfferIds(SINCE, 50),
        ).resolves.toEqual([102, 101, 103]);
      });

      it('counts an approved row and a paid row, each alone, and no other status', async () => {
        await harness.insert('conversions', [
          ...conversions(201, 2),
          ...conversions(202, 3, { conversion_status: 'paid' }),
          ...conversions(203, 9, { conversion_status: 'pending' }),
          ...conversions(203, 9, { conversion_status: 'rejected' }),
          ...conversions(203, 9, { conversion_status: 'Approved' }),
          ...conversions(203, 9, { conversion_status: ' paid' }),
        ]);

        await expect(
          port().rankApprovedConversionOfferIds(SINCE, 50),
        ).resolves.toEqual([202, 201]);
      });

      it('counts a conversion dated at `since` and later, none before', async () => {
        await harness.insert('conversions', [
          ...conversions(302, 9, { datetime_conversion: BEFORE_SINCE }),
          ...conversions(301, 1, { datetime_conversion: SINCE }),
        ]);

        await expect(
          port().rankApprovedConversionOfferIds(SINCE, 50),
        ).resolves.toEqual([301]);
      });

      it('groups by the offer id alone: two offers whose rows share every other field stay apart', async () => {
        await harness.insert('conversions', [
          ...conversions(401, 3),
          ...conversions(402, 2),
        ]);

        await expect(
          port().rankApprovedConversionOfferIds(SINCE, 50),
        ).resolves.toEqual([401, 402]);
      });

      it('answers at most `limit` offer ids, the best ranked', async () => {
        await harness.insert('conversions', [
          ...conversions(501, 1),
          ...conversions(502, 4),
          ...conversions(503, 2),
          ...conversions(504, 3),
        ]);

        await expect(
          port().rankApprovedConversionOfferIds(SINCE, 2),
        ).resolves.toEqual([502, 504]);
      });

      it('answers an offer id as stored: text apart from the number', async () => {
        await harness.insert('conversions', [
          ...conversions(777, 1),
          ...conversions('777', 2),
        ]);

        await expect(
          port().rankApprovedConversionOfferIds(SINCE, 50),
        ).resolves.toEqual(['777', 777]);
      });

      it('answers the offer ids alone, and no conversion as an empty list', async () => {
        await expect(
          port().rankApprovedConversionOfferIds(SINCE, 50),
        ).resolves.toEqual([]);

        await harness.insert('conversions', conversions(601, 2));
        const ranked = await port().rankApprovedConversionOfferIds(SINCE, 50);
        expect(ranked).toEqual([601]);
      });

      it('answers both of two offer ids with the same count, in either order', async () => {
        await harness.insert('conversions', [
          ...conversions(701, 2),
          ...conversions(702, 2),
        ]);

        const ranked = await port().rankApprovedConversionOfferIds(SINCE, 50);
        expect([...ranked].sort()).toEqual([701, 702]);
      });
    });

    // ------------------------------------------------------------ failure

    describe('a store that is down', () => {
      beforeEach(async () => {
        await harness.insert('banners', [{ _id: id(1), market: 'TH' }]);
        await harness.insert('specific_page_banners', [
          { _id: id(1), target: 'all-shops', market: 'TH' },
        ]);
        await harness.insert('all_brand_banners', [{ _id: id(1) }]);
        await harness.insert('topbrandconfigs', [{ _id: id(1), market: 'TH' }]);
        await harness.insert('landingrailconfigs', [
          { _id: id(1), railId: 'on', market: 'TH', enabled: true },
        ]);
        await harness.insert('offers', [liveOffer(1)]);
        await harness.insert('brands', [{ _id: id(1), brand_name: 'B' }]);
        await harness.insert('conversions', [
          {
            offer_id: 1,
            conversion_status: 'approved',
            datetime_conversion: AFTER_SINCE,
          },
        ]);
      });

      const broken = () => harness.brokenPort();
      it.each<[string, () => Promise<unknown>]>([
        ['findHomeBanner', () => broken().findHomeBanner('TH')],
        ['findPageBanner', () => broken().findPageBanner('all-shops', 'TH')],
        [
          'findLegacyAllBrandsBanner',
          () => broken().findLegacyAllBrandsBanner(),
        ],
        ['findTopBrandConfig', () => broken().findTopBrandConfig('TH')],
        [
          'findEnabledLandingRails',
          () => broken().findEnabledLandingRails('TH'),
        ],
        [
          'findLiveCardOffersByIds',
          () => broken().findLiveCardOffersByIds([harness.idAt(1)]),
        ],
        [
          'findLiveCardOffersByOfferIds',
          () => broken().findLiveCardOffersByOfferIds([1]),
        ],
        ['findCardBrands', () => broken().findCardBrands([harness.idAt(1)])],
        [
          'rankApprovedConversionOfferIds',
          () => broken().rankApprovedConversionOfferIds(SINCE, 50),
        ],
      ])('%s throws the store failure, never an answer', async (_m, read) => {
        await expect(read()).rejects.toThrow();
      });
    });
  });
}
