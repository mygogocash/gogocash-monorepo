import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type {
  OfferCatalogueReadPort,
  OfferCatalogueRow,
} from './offer-catalogue-read.port';

/**
 * The contract every `OfferCatalogueReadPort` adapter keeps (#6463 Part 9).
 * The MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each condition of a read is named by a row that matches every other
 * condition and differs in that one alone (the live rule has one decoy per
 * condition). Each branch of an either-or, and each value of a list, has a
 * row that matches only through it. A bound is named by a row exactly on it.
 * The order is the order the query sorts, with no ties, except where a test
 * names the tie it breaks (the quest's `_id`). A store failure, and a count
 * past its time bound, are thrown errors, never an empty answer.
 */

export interface OfferCatalogueReadContractHarness {
  port(): OfferCatalogueReadPort;
  /** Empties the offers, the quests and the links. */
  reset(): Promise<void>;
  insertOffers(docs: Record<string, unknown>[]): Promise<void>;
  /**
   * Stores quest rows outside the port (#6463 Part 18). `_id` is hex, and so
   * is a task's `offer` given as text, each stored as the store keeps ids.
   */
  insertQuests(docs: Record<string, unknown>[]): Promise<void>;
  /**
   * Stores a member's link rows outside the port (#6463 Part 18). `_id` and
   * `user_id` are hex, stored as the store keeps ids.
   */
  insertLinks(docs: Record<string, unknown>[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  brokenPort(): OfferCatalogueReadPort;
  /**
   * A port over a store whose reads each take longer than the counts' time
   * bound. Every row it holds is a live offer that both counts select: in
   * the category "Food", with terms picked from the category `idAt(1)`.
   * Optional: a store that cannot be slowed (an in-memory fake) leaves it
   * out, and the time-bound test does not run.
   */
  slowPort?(): OfferCatalogueReadPort;
  isTimeLimitError?(error: unknown): boolean;
}

/** The fields a public list row carries, and no others. */
const PUBLIC_LIST_KEYS = [
  '_id',
  'offer_id',
  'merchant_id',
  'source',
  'offer_name',
  'offer_name_display',
  'lookup_value',
  'categories',
  'countries',
  'is_global',
  'is_platform',
  'offer_display_tags',
  'commission_store',
  'product_type',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'banner',
  'banner_mobile',
  'logo_asset',
  'banner_asset',
  'extra_store',
  'disabled',
  'status',
  'brand_id',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_all_product_types',
  'upsize_product_types',
] as const;

/** The claim form reads these and no other field. */
const CLAIM_KEYS = [
  '_id',
  'offer_name_display',
  'offer_name',
  'disabled',
  'status',
  'brand_id',
] as const;

/** Stored on every offer below, and never part of a public row. */
const NEVER_PUBLIC = {
  tracking_link: 'https://track.example/secret',
  preview_url: 'https://track.example/preview',
  commissions: [{ rate: '9%' }],
  competitor_rates: [{ platform: 'other' }],
  custom_terms: 'Terms',
  partner_availability: 'available',
  cashback_allowed: true,
  extra_store_sort: 7,
  countries_iso: ['TH'],
};

/** The value of each public list field on the offers that carry them all. */
const PUBLIC_VALUES = {
  offer_id: 101,
  merchant_id: 201,
  source: 'involve',
  offer_name: 'Alpha Shop',
  offer_name_display: 'Alpha',
  lookup_value: 'alpha-shop',
  categories: 'Food',
  countries: ['Thailand'],
  is_global: false,
  is_platform: false,
  offer_display_tags: {
    brand_category_enabled: true,
    brand_category_label: 'Food',
  },
  commission_store: 5,
  product_type: [{ name: 'All', amount: 5 }],
  logo: 'https://cdn.example/logo.png',
  logo_desktop: 'https://cdn.example/logo-desktop.png',
  logo_mobile: 'https://cdn.example/logo-mobile.png',
  logo_circle: 'https://cdn.example/logo-circle.png',
  banner: 'https://cdn.example/banner.png',
  banner_mobile: 'https://cdn.example/banner-mobile.png',
  logo_asset: { provider: 'r2', url: 'https://cdn.example/logo.png' },
  banner_asset: { provider: 'r2', url: 'https://cdn.example/banner.png' },
  extra_store: true,
  disabled: false,
  status: 'approved',
  upsize_start_date: '2026-10-01',
  upsize_end_date: '2026-10-31',
  upsize_start_time: '00:00',
  upsize_end_time: '23:59',
  upsize_special_commission: 9,
  upsize_max_cap: 100,
  upsize_all_product_types: true,
  upsize_product_types: [{ name: 'Fashion', amount: 9 }],
};

export function describeOfferCatalogueReadPortContract(
  name: string,
  harness: () => OfferCatalogueReadContractHarness,
): void {
  describe(`OfferCatalogueReadPort contract: ${name}`, () => {
    let h: OfferCatalogueReadContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** A live offer. `extra` overrides, and `undefined` removes a field. */
    const offer = (n: number, extra: Record<string, unknown> = {}) => {
      const row: Record<string, unknown> = {
        _id: h.idAt(n),
        offer_id: n,
        source: 'involve',
        offer_name: `Shop ${String(n).padStart(3, '0')}`,
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
        ...extra,
      };
      for (const key of Object.keys(row)) {
        if (row[key] === undefined) delete row[key];
      }
      return row;
    };

    /** The offers the live rule refuses, each by one condition alone. */
    const notLive = (first: number, extra: Record<string, unknown> = {}) => ({
      disabled: offer(first, { ...extra, disabled: true }),
      pending: offer(first + 1, { ...extra, status: 'pending_review' }),
      rejected: offer(first + 2, { ...extra, status: 'rejected' }),
      unavailable: offer(first + 3, {
        ...extra,
        partner_availability: 'unavailable',
      }),
      noCashback: offer(first + 4, { ...extra, cashback_allowed: false }),
    });

    const ids = (rows: readonly OfferCatalogueRow[]) =>
      rows.map((row) => row._id as string);
    const sorted = (list: readonly string[]) => [...list].sort();

    describe('findExtraStoreOffers', () => {
      it('lists the live offers flagged extra_store by extra_store_sort, an offer with no sort first, and nothing else', async () => {
        const refused = notLive(20, { extra_store: true, extra_store_sort: 0 });
        await h.insertOffers([
          offer(1, { extra_store: true, extra_store_sort: 2 }),
          offer(2, { extra_store: true, extra_store_sort: 1 }),
          offer(3, { extra_store: true }),
          offer(4, { extra_store: true, extra_store_sort: 0 }),
          // A legacy row: it predates the fields the live rule reads.
          {
            _id: h.idAt(5),
            offer_id: 5,
            source: 'involve',
            extra_store: true,
            extra_store_sort: 3,
          },
          ...Object.values(refused),
          offer(30, { extra_store: false, extra_store_sort: 0 }),
          offer(31, { extra_store_sort: 0 }),
        ]);

        const rows = await h.port().findExtraStoreOffers();
        assertPlainPortRows(rows);
        expect(ids(rows)).toEqual([
          h.idAt(3),
          h.idAt(4),
          h.idAt(2),
          h.idAt(1),
          h.idAt(5),
        ]);
      });

      it('returns the public list fields with their stored values, and no other field', async () => {
        await h.insertOffers([
          offer(1, {
            ...PUBLIC_VALUES,
            ...NEVER_PUBLIC,
            brand_id: h.idAt(900),
          }),
        ]);

        const rows = await h.port().findExtraStoreOffers();
        assertPlainPortRows(rows);
        expect(rows).toEqual([
          { _id: h.idAt(1), ...PUBLIC_VALUES, brand_id: h.idAt(900) },
        ]);
        expect(Object.keys(rows[0]).sort()).toEqual(
          [...PUBLIC_LIST_KEYS].sort(),
        );
      });

      it('answers an empty list when no offer is flagged', async () => {
        await h.insertOffers([offer(1), offer(2, { extra_store: false })]);

        expect(await h.port().findExtraStoreOffers()).toEqual([]);
      });
    });

    describe('findClaimBrandOffers', () => {
      it('lists every offer, live or not, by shown name and then name, when no country is given', async () => {
        const refused = notLive(10, {
          offer_name_display: 'Refused',
        });
        await h.insertOffers([
          // Three offers that show one name: stored B, C, A, so neither the
          // stored order nor its reverse is the name order A, B, C.
          offer(1, { offer_name_display: 'Zeta', offer_name: 'B Name' }),
          offer(2, { offer_name_display: 'Zeta', offer_name: 'C Name' }),
          offer(4, { offer_name_display: 'Zeta', offer_name: 'A Name' }),
          offer(3, {
            offer_name_display: 'Alpha',
            offer_name: 'Z Name',
            brand_id: h.idAt(900),
          }),
          ...Object.values(refused).map((row, index) => ({
            ...row,
            offer_name: `Refused ${index}`,
          })),
        ]);

        const expected = [
          h.idAt(3),
          h.idAt(10),
          h.idAt(11),
          h.idAt(12),
          h.idAt(13),
          h.idAt(14),
          h.idAt(4),
          h.idAt(1),
          h.idAt(2),
        ];
        for (const country of [undefined, '', '   ']) {
          const rows = await h.port().findClaimBrandOffers(country);
          assertPlainPortRows(rows);
          expect(ids(rows)).toEqual(expected);
        }
      });

      it('returns the name fields and the brand link, and no other field', async () => {
        await h.insertOffers([
          offer(1, {
            ...NEVER_PUBLIC,
            offer_name_display: 'Alpha',
            offer_name: 'Alpha Shop',
            brand_id: h.idAt(900),
            categories: 'Food',
          }),
        ]);

        const rows = await h.port().findClaimBrandOffers(undefined);
        assertPlainPortRows(rows);
        expect(rows).toEqual([
          {
            _id: h.idAt(1),
            offer_name_display: 'Alpha',
            offer_name: 'Alpha Shop',
            disabled: false,
            status: 'approved',
            brand_id: h.idAt(900),
          },
        ]);
        expect(Object.keys(rows[0]).sort()).toEqual([...CLAIM_KEYS].sort());
      });

      it('with a country, keeps the offers available there, live or not, and no other', async () => {
        await h.insertOffers([
          // Matches only through is_global.
          offer(1, { is_global: true, countries_iso: ['VN'] }),
          // Matches only through the market in countries_iso.
          offer(2, { countries_iso: ['TH'] }),
          offer(3, { countries_iso: ['VN', 'TH'] }),
          // Each wildcard matches only through its own value.
          offer(4, { countries_iso: ['INTERNATIONAL'] }),
          offer(5, { countries_iso: ['GLOBAL'] }),
          // A programme that is not live is still a claim option.
          offer(6, { countries_iso: ['TH'], disabled: true }),
          offer(7, { countries_iso: ['TH'], status: 'pending_review' }),
          // Decoys: another market, the flag off, and no market at all.
          offer(20, { countries_iso: ['VN'] }),
          offer(21, { is_global: false, countries_iso: ['VN'] }),
          offer(22, { countries_iso: undefined }),
          offer(23, { is_global: false, countries_iso: [] }),
        ]);

        const th = await h.port().findClaimBrandOffers('TH');
        assertPlainPortRows(th);
        expect(sorted(ids(th))).toEqual(
          [1, 2, 3, 4, 5, 6, 7].map((n) => h.idAt(n)),
        );
        const vn = await h.port().findClaimBrandOffers('VN');
        expect(sorted(ids(vn))).toEqual(
          [1, 3, 4, 5, 20, 21].map((n) => h.idAt(n)),
        );
      });

      it('reads the country in any case, with spaces, or by its English name', async () => {
        await h.insertOffers([
          offer(1, { countries_iso: ['TH'] }),
          offer(2, { countries_iso: ['VN'] }),
        ]);

        for (const country of ['TH', 'th', ' Th ', 'Thailand']) {
          expect(ids(await h.port().findClaimBrandOffers(country))).toEqual([
            h.idAt(1),
          ]);
        }
      });

      it('keeps only the global and wildcard offers for a country no offer lists', async () => {
        await h.insertOffers([
          offer(1, { is_global: true, countries_iso: ['VN'] }),
          offer(2, { countries_iso: ['INTERNATIONAL'] }),
          offer(3, { countries_iso: ['GLOBAL'] }),
          offer(4, { countries_iso: ['TH'] }),
          offer(5, { countries_iso: undefined }),
        ]);

        const rows = await h.port().findClaimBrandOffers('ZZ');
        expect(sorted(ids(rows))).toEqual([1, 2, 3].map((n) => h.idAt(n)));
      });
    });

    describe('findLiveOffersByIds', () => {
      it('reads the live offers among the ids and no other, whatever the order of the ids', async () => {
        const refused = notLive(10);
        await h.insertOffers([
          offer(1),
          offer(2),
          offer(3),
          ...Object.values(refused),
          // Live, and not asked for.
          offer(20),
        ]);

        const rows = await h.port().findLiveOffersByIds([
          h.idAt(1),
          h.idAt(10),
          h.idAt(2),
          h.idAt(11),
          h.idAt(12),
          h.idAt(13),
          h.idAt(14),
          // Asked for, and no such offer.
          h.idAt(99),
          h.idAt(3),
        ]);
        assertPlainPortRows(rows);
        expect(sorted(ids(rows))).toEqual([1, 2, 3].map((n) => h.idAt(n)));
      });

      it('answers one row for an id asked for twice', async () => {
        await h.insertOffers([offer(1), offer(2)]);

        const rows = await h
          .port()
          .findLiveOffersByIds([h.idAt(1), h.idAt(1), h.idAt(2)]);
        expect(sorted(ids(rows))).toEqual([h.idAt(1), h.idAt(2)]);
      });

      it('answers an empty list for no ids', async () => {
        await h.insertOffers([offer(1)]);

        expect(await h.port().findLiveOffersByIds([])).toEqual([]);
      });

      it('returns the public list fields with their stored values, and no other field', async () => {
        await h.insertOffers([
          offer(1, {
            ...PUBLIC_VALUES,
            ...NEVER_PUBLIC,
            brand_id: h.idAt(900),
          }),
        ]);

        const rows = await h.port().findLiveOffersByIds([h.idAt(1)]);
        assertPlainPortRows(rows);
        expect(rows).toEqual([
          { _id: h.idAt(1), ...PUBLIC_VALUES, brand_id: h.idAt(900) },
        ]);
        expect(Object.keys(rows[0]).sort()).toEqual(
          [...PUBLIC_LIST_KEYS].sort(),
        );
      });
    });

    describe('findLegacyExtraPointOffers', () => {
      it('lists the live offers with more than one extra point, most points first and then by name', async () => {
        const refused = notLive(30, { extra_point: 8 });
        await h.insertOffers([
          // Equal points: the name decides. Stored Beta, Gamma, Alpha, so
          // neither the stored order nor its reverse is the name order.
          offer(1, { extra_point: 5, offer_name: 'Beta' }),
          offer(5, { extra_point: 5, offer_name: 'Gamma' }),
          offer(2, { extra_point: 5, offer_name: 'Alpha' }),
          offer(3, { extra_point: 9, offer_name: 'Top' }),
          offer(4, { extra_point: 1.5, offer_name: 'Low' }),
          // Exactly on the bound, below it, null, and no points at all.
          offer(20, { extra_point: 1 }),
          offer(21, { extra_point: 0 }),
          offer(22, { extra_point: null }),
          offer(23),
          ...Object.values(refused),
        ]);

        const rows = await h.port().findLegacyExtraPointOffers();
        assertPlainPortRows(rows);
        expect(ids(rows)).toEqual([
          h.idAt(3),
          h.idAt(2),
          h.idAt(1),
          h.idAt(5),
          h.idAt(4),
        ]);
      });

      it('returns the public list fields and extra_point, and no other field', async () => {
        await h.insertOffers([
          offer(1, {
            ...PUBLIC_VALUES,
            ...NEVER_PUBLIC,
            brand_id: h.idAt(900),
            extra_point: 6,
          }),
        ]);

        const rows = await h.port().findLegacyExtraPointOffers();
        assertPlainPortRows(rows);
        expect(rows).toEqual([
          {
            _id: h.idAt(1),
            ...PUBLIC_VALUES,
            brand_id: h.idAt(900),
            extra_point: 6,
          },
        ]);
        expect(Object.keys(rows[0]).sort()).toEqual(
          [...PUBLIC_LIST_KEYS, 'extra_point'].sort(),
        );
      });

      it('answers an empty list when no offer has more than one point', async () => {
        await h.insertOffers([offer(1, { extra_point: 1 }), offer(2)]);

        expect(await h.port().findLegacyExtraPointOffers()).toEqual([]);
      });
    });

    describe('countLiveBrandsInCategory', () => {
      const shownLabel = (label: string, enabled = true) => ({
        offer_display_tags: {
          brand_category_enabled: enabled,
          brand_category_label: label,
        },
      });

      it('counts the live offers whose partner category contains the name or whose shown label does, ignoring case', async () => {
        await h.insertOffers([
          // Only through the partner feed category.
          offer(1, { categories: 'Food, Drinks' }),
          offer(2, { categories: 'fast FOOD' }),
          // Only through the shown brand-category label.
          offer(3, { categories: 'Marketplace', ...shownLabel('Food') }),
          offer(4, { categories: 'Marketplace', ...shownLabel('Street food') }),
          // Decoys: no match, a label that is not shown, another label.
          offer(20, { categories: 'Fashion' }),
          offer(21, {
            categories: 'Marketplace',
            ...shownLabel('Food', false),
          }),
          offer(22, { categories: 'Marketplace', ...shownLabel('Fashion') }),
          offer(23),
        ]);

        expect(await h.port().countLiveBrandsInCategory('Food')).toBe(4);
        expect(await h.port().countLiveBrandsInCategory('food')).toBe(4);
        expect(await h.port().countLiveBrandsInCategory('Fashion')).toBe(2);
      });

      it('leaves out an offer the live rule refuses, one condition at a time', async () => {
        const refused = notLive(20, { categories: 'Food' });
        await h.insertOffers([
          offer(1, { categories: 'Food' }),
          ...Object.values(refused),
        ]);

        expect(await h.port().countLiveBrandsInCategory('Food')).toBe(1);
      });

      it('reads the name as plain text and never as a pattern', async () => {
        await h.insertOffers([
          offer(1, { categories: 'Health+Beauty' }),
          // `Health+Beauty` read as a pattern matches these two, not row 1.
          offer(2, { categories: 'HealthhBeauty' }),
          offer(3, { categories: 'HealthBeauty' }),
          offer(4, { categories: 'a.c' }),
          // `a.c` read as a pattern matches these two as well as row 4.
          offer(5, { categories: 'abc' }),
          offer(6, { categories: 'axc' }),
        ]);

        expect(await h.port().countLiveBrandsInCategory('Health+Beauty')).toBe(
          1,
        );
        expect(await h.port().countLiveBrandsInCategory('a.c')).toBe(1);
      });

      it('answers zero for a category no offer uses', async () => {
        await h.insertOffers([offer(1, { categories: 'Food' })]);

        expect(await h.port().countLiveBrandsInCategory('Travel')).toBe(0);
      });
    });

    describe('countTermsBrandsOfCategory', () => {
      const food = () => ({ id: h.idAt(500), name: 'Food' });
      const label = (text: string) => ({
        offer_display_tags: { brand_category_label: text },
      });

      it('counts the live offers whose terms are the category terms: picked, by label, or by partner category when the label has no text', async () => {
        await h.insertOffers([
          // Picked this category: only through the id.
          offer(1, { policy_category_id: h.idAt(500), categories: 'Other' }),
          // Picked none (empty, null or absent), the label names the category.
          offer(2, { policy_category_id: '', ...label(' FOOD ') }),
          offer(3, { policy_category_id: null, ...label('food') }),
          offer(4, { ...label('Food') }),
          // Picked none, the label has no text, the partner category decides.
          offer(5, { policy_category_id: '', categories: ' food' }),
          offer(6, { ...label('   '), categories: 'FOOD ' }),
          offer(7, { categories: 'Food' }),
          // Decoys: custom terms, another category's id, another label (the
          // partner category does not override a label that has text), a part
          // of the name, and a partner category that is a part of the name.
          offer(20, { policy_category_id: 'custom', ...label('Food') }),
          offer(21, { policy_category_id: h.idAt(501), ...label('Food') }),
          offer(22, {
            policy_category_id: '',
            ...label('Fashion'),
            categories: 'Food',
          }),
          offer(23, { policy_category_id: '', ...label('Seafood') }),
          offer(24, { policy_category_id: '', categories: 'Seafood' }),
          offer(25, { policy_category_id: '', categories: 'Food, Drinks' }),
          offer(26),
        ]);

        expect(await h.port().countTermsBrandsOfCategory(food())).toBe(7);
      });

      it('leaves out an offer the live rule refuses, one condition at a time', async () => {
        const refused = notLive(20, { policy_category_id: h.idAt(500) });
        await h.insertOffers([
          offer(1, { policy_category_id: h.idAt(500) }),
          ...Object.values(refused),
        ]);

        expect(await h.port().countTermsBrandsOfCategory(food())).toBe(1);
      });

      it('compares the whole trimmed name as plain text, so a pattern character is no wildcard', async () => {
        await h.insertOffers([
          offer(1, { policy_category_id: '', ...label('Health+Beauty') }),
          // `Health+Beauty` read as a pattern matches these two, not row 1.
          offer(2, { policy_category_id: '', ...label('HealthhBeauty') }),
          offer(3, { policy_category_id: '', ...label('HealthBeauty') }),
        ]);

        expect(
          await h.port().countTermsBrandsOfCategory({
            id: h.idAt(500),
            name: ' Health+Beauty ',
          }),
        ).toBe(1);
      });

      it('answers zero for a category no offer uses', async () => {
        await h.insertOffers([offer(1, { policy_category_id: h.idAt(501) })]);

        expect(await h.port().countTermsBrandsOfCategory(food())).toBe(0);
      });
    });

    describe('findNamesByProviderOfferIds', () => {
      const NAME_KEYS = ['_id', 'offer_id', 'offer_name', 'source'] as const;

      it('names the offers with these provider ids through each id of the list, with the name fields only', async () => {
        await h.insertOffers([
          // Each offer matches through its own id alone.
          offer(1, {
            merchant_id: 9,
            tracking_link: 'https://track.example/x',
          }),
          offer(2, { categories: 'Food', commission_store: 5 }),
          offer(3, { offer_name_display: 'Three' }),
          // A decoy: an id that is not on the list.
          offer(4),
        ]);

        const rows = await h.port().findNamesByProviderOfferIds([1, 2, 3]);

        assertPlainPortRows(rows);
        for (const row of rows) expectExactPortRow(row, NAME_KEYS);
        expect(sorted(ids(rows))).toEqual([h.idAt(1), h.idAt(2), h.idAt(3)]);
        expect(
          [...rows]
            .sort((a, b) => Number(a.offer_id) - Number(b.offer_id))
            .map((row) => [row.offer_id, row.offer_name, row.source]),
        ).toEqual([
          [1, 'Shop 001', 'involve'],
          [2, 'Shop 002', 'involve'],
          [3, 'Shop 003', 'involve'],
        ]);
      });

      it('answers each offer that shares a provider id, the same id on two networks', async () => {
        await h.insertOffers([
          offer(5, { _id: h.idAt(51), source: 'involve', offer_name: 'Alpha' }),
          offer(5, {
            _id: h.idAt(52),
            source: 'accesstrade',
            offer_name: 'Alpha AT',
          }),
          offer(6, { _id: h.idAt(61), source: 'accesstrade' }),
        ]);

        const rows = await h.port().findNamesByProviderOfferIds([5]);

        expect(
          [...rows]
            .map((row) => [row.source, row.offer_name])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        ).toEqual([
          ['accesstrade', 'Alpha AT'],
          ['involve', 'Alpha'],
        ]);
      });

      it('names an offer the live rule refuses too, one condition at a time', async () => {
        const refused = notLive(20);
        await h.insertOffers(Object.values(refused));

        const rows = await h
          .port()
          .findNamesByProviderOfferIds([20, 21, 22, 23, 24]);

        expect(sorted(ids(rows))).toEqual(
          [20, 21, 22, 23, 24].map((n) => h.idAt(n)),
        );
      });

      it('answers an empty list for no ids, and for ids no offer has', async () => {
        await h.insertOffers([offer(1)]);

        await expect(h.port().findNamesByProviderOfferIds([])).resolves.toEqual(
          [],
        );
        await expect(
          h.port().findNamesByProviderOfferIds([2, 3]),
        ).resolves.toEqual([]);
      });

      it('throws the store failure, where the healthy port answers the same call', async () => {
        await h.insertOffers([offer(1)]);
        const healthy = await h.port().findNamesByProviderOfferIds([1]);
        expect(healthy).toHaveLength(1);

        await expect(
          h.brokenPort().findNamesByProviderOfferIds([1]),
        ).rejects.toThrow();
      });
    });

    describe('findCurrentGgqQuest', () => {
      const NOW = new Date('2026-11-15T05:00:00.000Z');
      const DAY = 24 * 60 * 60 * 1000;
      const daysFromNow = (days: number) =>
        new Date(NOW.getTime() + days * DAY);

      /**
       * A GoGoQuest live at `NOW`, started ten days before it. `extra`
       * overrides, and `undefined` removes a field.
       */
      const quest = (n: number, extra: Record<string, unknown> = {}) => {
        const row: Record<string, unknown> = {
          _id: h.idAt(700 + n),
          name: `Quest ${n}`,
          quest_type: 'ggq',
          publication_status: 'published',
          status: 'open',
          start_date: daysFromNow(-10),
          end_date: daysFromNow(10),
          ...extra,
        };
        for (const key of Object.keys(row)) {
          if (row[key] === undefined) delete row[key];
        }
        return row;
      };
      const current = (now: Date = NOW) => h.port().findCurrentGgqQuest(now);
      const idOf = (row: OfferCatalogueRow | null) =>
        row === null ? null : row._id;

      it('answers null when no quest is stored, and when no stored quest is live', async () => {
        await expect(current()).resolves.toBeNull();

        await h.insertQuests([
          quest(1, { publication_status: 'draft' }),
          quest(2, { status: 'close' }),
          quest(3, { quest_type: 'sponsor' }),
        ]);

        await expect(current()).resolves.toBeNull();
      });

      it('answers the live quest that started last, though one that started before it was stored first and has the greater _id', async () => {
        await h.insertQuests([
          quest(2, { start_date: daysFromNow(-9) }),
          quest(1, { start_date: daysFromNow(-5) }),
        ]);

        expect(idOf(await current())).toBe(h.idAt(701));
      });

      it('breaks a tie on the start by the greater _id, whichever of the two was stored first', async () => {
        const start = daysFromNow(-5);
        await h.insertQuests([
          quest(3, { start_date: start }),
          quest(4, { start_date: start }),
        ]);
        expect(idOf(await current())).toBe(h.idAt(704));

        await h.reset();
        await h.insertQuests([
          quest(4, { start_date: start }),
          quest(3, { start_date: start }),
        ]);
        expect(idOf(await current())).toBe(h.idAt(704));
      });

      it('puts a quest with no start date, none or null, after every dated one', async () => {
        await h.insertQuests([
          quest(1, { start_date: daysFromNow(-30) }),
          quest(2, { start_date: undefined }),
          quest(3, { start_date: null }),
        ]);

        expect(idOf(await current())).toBe(h.idAt(701));
      });

      it.each([
        ['a sponsor quest', { quest_type: 'sponsor' }],
        ['a quest with an unrecognized type', { quest_type: 'unclassified' }],
        ['a draft', { publication_status: 'draft' }],
        ['a closed quest', { status: 'close' }],
        ['a quest that starts after now', { start_date: daysFromNow(1) }],
        [
          'a quest that ended before now',
          { start_date: daysFromNow(-1), end_date: daysFromNow(-0.5) },
        ],
      ])(
        'leaves out %s, though it starts after the live quest',
        async (_name, refused) => {
          await h.insertQuests([
            quest(1),
            quest(2, { start_date: daysFromNow(-1), ...refused }),
          ]);

          expect(idOf(await current())).toBe(h.idAt(701));
        },
      );

      it.each([
        ['ggq', { quest_type: 'ggq' }],
        ['null', { quest_type: null }],
        ['none stored', { quest_type: undefined }],
      ])(
        'counts a quest whose type is %s as a GoGoQuest',
        async (_name, type) => {
          await h.insertQuests([quest(1, type)]);

          expect(idOf(await current())).toBe(h.idAt(701));
        },
      );

      it.each([
        ['stores no publication status', { publication_status: undefined }],
        ['is published', { publication_status: 'published' }],
        [
          'has an archived publication status',
          { publication_status: 'archived' },
        ],
        ['stores no status', { status: undefined }],
        ['is scheduled', { status: 'scheduled' }],
        ['has a stored status of paused', { status: 'paused' }],
      ])(
        'counts a quest that %s as live: only a draft and a closed quest are left out',
        async (_name, field) => {
          await h.insertQuests([quest(1, field)]);

          expect(idOf(await current())).toBe(h.idAt(701));
        },
      );

      it.each([
        ['none stored', { start_date: undefined }],
        ['null', { start_date: null }],
        ['exactly now', { start_date: NOW }],
        ['a day before now', { start_date: daysFromNow(-1) }],
      ])(
        'counts a quest whose start is %s as started',
        async (_name, start) => {
          await h.insertQuests([quest(1, start)]);

          expect(idOf(await current())).toBe(h.idAt(701));
        },
      );

      it('leaves out a quest that starts one millisecond after now', async () => {
        await h.insertQuests([
          quest(1, { start_date: new Date(NOW.getTime() + 1) }),
        ]);

        await expect(current()).resolves.toBeNull();
      });

      it.each([
        ['none stored', { end_date: undefined }],
        ['null', { end_date: null }],
        ['exactly now', { end_date: NOW }],
        ['a day after now', { end_date: daysFromNow(1) }],
      ])('counts a quest whose end is %s as not ended', async (_name, end) => {
        await h.insertQuests([quest(1, end)]);

        expect(idOf(await current())).toBe(h.idAt(701));
      });

      it('leaves out a quest that ended one millisecond before now', async () => {
        await h.insertQuests([
          quest(1, { end_date: new Date(NOW.getTime() - 1) }),
        ]);

        await expect(current()).resolves.toBeNull();
      });

      it('reads at the time it is given, not at the clock', async () => {
        const then = new Date('2020-01-15T00:00:00.000Z');
        await h.insertQuests([
          quest(1, {
            start_date: new Date('2020-01-01T00:00:00.000Z'),
            end_date: new Date('2020-01-31T00:00:00.000Z'),
          }),
        ]);

        expect(idOf(await current(then))).toBe(h.idAt(701));
        await expect(current(NOW)).resolves.toBeNull();
      });

      it('answers every field the quest stores, as stored, with its ids as hex', async () => {
        await h.insertQuests([
          quest(1, {
            reward_model: 'task_v2',
            banner_assets: { desktop: 'https://cdn.example/q.png' },
            tasks: [
              {
                offer: h.idAt(11),
                points: 5,
                sort_order: 2,
                enabled: true,
                task_type: 'brand_purchase',
                wording_en: 'Buy at Alpha',
              },
              { offer: h.idAt(12), extra_point: 3, enabled: false },
            ],
          }),
        ]);

        const row = await current();

        assertPlainPortRows(row === null ? [] : [row]);
        expect(row).toEqual({
          _id: h.idAt(701),
          name: 'Quest 1',
          quest_type: 'ggq',
          publication_status: 'published',
          status: 'open',
          start_date: daysFromNow(-10),
          end_date: daysFromNow(10),
          reward_model: 'task_v2',
          banner_assets: { desktop: 'https://cdn.example/q.png' },
          tasks: [
            {
              offer: h.idAt(11),
              points: 5,
              sort_order: 2,
              enabled: true,
              task_type: 'brand_purchase',
              wording_en: 'Buy at Alpha',
            },
            { offer: h.idAt(12), extra_point: 3, enabled: false },
          ],
        });
      });

      it('throws the store failure, where the healthy port answers the same call', async () => {
        await h.insertQuests([quest(1)]);
        expect(idOf(await current())).toBe(h.idAt(701));

        await expect(h.brokenPort().findCurrentGgqQuest(NOW)).rejects.toThrow();
      });
    });

    describe('findMemberLinks', () => {
      const STAMP = new Date('2026-11-10T05:00:00.000Z');
      const MEMBER = () => h.idAt(1);
      const OTHER = () => h.idAt(2);

      /** A link the member minted. `undefined` removes a field. */
      const link = (
        n: number,
        member: string,
        extra: Record<string, unknown> = {},
      ) => {
        const row: Record<string, unknown> = {
          _id: h.idAt(800 + n),
          user_id: member,
          offer_id: 500 + n,
          merchant_id: 600 + n,
          source: 'involve',
          deeplink: `https://track.example/link-${n}`,
          createdAt: STAMP,
          updatedAt: STAMP,
          ...extra,
        };
        for (const key of Object.keys(row)) {
          if (row[key] === undefined) delete row[key];
        }
        return row;
      };
      const page = (skip: number, limit: number) => ({ skip, limit });

      it("answers the member's links newest first by _id, whatever order they were stored in, and no link of another member", async () => {
        await h.insertLinks([
          link(2, MEMBER()),
          link(9, OTHER()),
          link(3, MEMBER()),
          link(1, MEMBER()),
        ]);

        const rows = await h.port().findMemberLinks(MEMBER(), page(0, 10));

        expect(ids(rows)).toEqual([h.idAt(803), h.idAt(802), h.idAt(801)]);
      });

      it('passes over skip links and holds at most limit, both counted newest first', async () => {
        await h.insertLinks([1, 2, 3, 4, 5].map((n) => link(n, MEMBER())));

        const rows = await h.port().findMemberLinks(MEMBER(), page(1, 2));

        expect(ids(rows)).toEqual([h.idAt(804), h.idAt(803)]);
      });

      it('holds exactly limit links when one more is stored', async () => {
        await h.insertLinks([1, 2, 3, 4].map((n) => link(n, MEMBER())));

        const rows = await h.port().findMemberLinks(MEMBER(), page(0, 3));

        expect(ids(rows)).toEqual([h.idAt(804), h.idAt(803), h.idAt(802)]);
      });

      it('answers [] for a page past the last link, and for a member with no link', async () => {
        await h.insertLinks([link(1, MEMBER()), link(2, OTHER())]);

        await expect(
          h.port().findMemberLinks(MEMBER(), page(1, 10)),
        ).resolves.toEqual([]);
        await expect(
          h.port().findMemberLinks(h.idAt(3), page(0, 10)),
        ).resolves.toEqual([]);
      });

      it('answers every field a link stores, as stored, with its ids as hex', async () => {
        await h.insertLinks([
          link(1, MEMBER(), {
            source: 'xtra_click',
            destination_url: 'https://shop.example/p/1',
            destination_hash: 'abc123',
            share: { channel: 'line', count: 2 },
          }),
        ]);

        const rows = await h.port().findMemberLinks(MEMBER(), page(0, 10));

        assertPlainPortRows(rows);
        expect(rows).toEqual([
          {
            _id: h.idAt(801),
            user_id: MEMBER(),
            offer_id: 501,
            merchant_id: 601,
            source: 'xtra_click',
            deeplink: 'https://track.example/link-1',
            destination_url: 'https://shop.example/p/1',
            destination_hash: 'abc123',
            share: { channel: 'line', count: 2 },
            createdAt: STAMP,
            updatedAt: STAMP,
          },
        ]);
      });

      it('throws for a member id that is not an id', async () => {
        await h.insertLinks([link(1, MEMBER())]);

        let failure: unknown;
        try {
          await h.port().findMemberLinks('not-an-object-id', page(0, 10));
        } catch (error) {
          failure = error;
        }

        expect(failure).toBeInstanceOf(Error);
      });

      it('throws the store failure, where the healthy port answers the same call', async () => {
        await h.insertLinks([link(1, MEMBER())]);
        await expect(
          h.port().findMemberLinks(MEMBER(), page(0, 10)),
        ).resolves.toHaveLength(1);

        await expect(
          h.brokenPort().findMemberLinks(MEMBER(), page(0, 10)),
        ).rejects.toThrow();
      });
    });

    describe('when the store fails', () => {
      it('throws for every read, never an empty answer', async () => {
        const port = h.brokenPort();
        await expect(port.findExtraStoreOffers()).rejects.toThrow();
        await expect(port.findClaimBrandOffers(undefined)).rejects.toThrow();
        await expect(port.findClaimBrandOffers('TH')).rejects.toThrow();
        await expect(port.findLiveOffersByIds([h.idAt(1)])).rejects.toThrow();
        await expect(port.findLegacyExtraPointOffers()).rejects.toThrow();
        await expect(port.countLiveBrandsInCategory('Food')).rejects.toThrow();
        await expect(
          port.countTermsBrandsOfCategory({ id: h.idAt(1), name: 'Food' }),
        ).rejects.toThrow();
        await expect(port.findCurrentGgqQuest(new Date())).rejects.toThrow();
        await expect(
          port.findMemberLinks(h.idAt(1), { skip: 0, limit: 10 }),
        ).rejects.toThrow();
      });

      it('throws when a count passes its time bound', async () => {
        if (!h.slowPort || !h.isTimeLimitError) return;
        const slow = h.slowPort();
        const counts = await Promise.allSettled([
          slow.countLiveBrandsInCategory('Food'),
          slow.countTermsBrandsOfCategory({ id: h.idAt(1), name: 'Food' }),
        ]);
        for (const count of counts) {
          expect(count.status).toBe('rejected');
          if (count.status === 'rejected') {
            expect(h.isTimeLimitError(count.reason)).toBe(true);
          }
        }
      });
    });
  });
}

function assertPlainPortRows(rows: readonly OfferCatalogueRow[]): void {
  expect(Array.isArray(rows)).toBe(true);
  for (const row of rows) {
    expectPlainRow(row);
    expect(bsonPaths(row)).toEqual([]);
    expect(typeof row._id).toBe('string');
  }
}

function bsonPaths(value: unknown, path = '$'): string[] {
  if (value === null || typeof value !== 'object') return [];
  if (value instanceof Date) return [];
  if ('_bsontype' in value) return [path];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => bsonPaths(item, `${path}[${index}]`));
  }
  return Object.entries(value).flatMap(([key, item]) =>
    bsonPaths(item, `${path}.${key}`),
  );
}
