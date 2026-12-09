import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  OfferBrowsePage,
  OfferBrowseQuery,
  OfferBrowseReadPort,
  OfferBrowseRow,
  OfferBrowseScope,
} from './offer-browse-read.port';

/**
 * The contract every `OfferBrowseReadPort` adapter keeps (#6463 Part 10). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each rule of a query is named by a row that matches every other rule and
 * differs in that one alone. Each branch of an either-or (a searched field, a
 * category arm, a country arm) and each value of a list has a row that matches
 * only through it. A page is named by one row more than it holds. The order is
 * the order the query sorts, and every sort key is pinned by rows that differ
 * in it alone. The page, the count and the dedupe candidates keep one set of
 * offers for one query, so each rule is read through all three. A store
 * failure is a thrown error, never an empty answer.
 */

export interface OfferBrowseReadContractHarness {
  port(): OfferBrowseReadPort;
  reset(): Promise<void>;
  insertOffers(docs: Record<string, unknown>[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  brokenPort(): OfferBrowseReadPort;
  /**
   * Whether a stored offer comes back with the schema's defaults filled in
   * (a MongoDB document read does; the in-memory fake keeps no schema).
   */
  fillsSchemaDefaults: boolean;
  /**
   * Whether string values in numeric `offer_id`/`merchant_id` columns are
   * omitted because PostgreSQL enforces `bigint` at the schema boundary.
   */
  omitStringNumericIdProbes?: boolean;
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

/** The fields the one-card-per-shop dedupe reads, and no others. */
export const DEDUPE_KEYS = [
  '_id',
  'offer_id',
  'merchant_id',
  'source',
  'brand_id',
  'offer_name',
  'offer_name_display',
  'commission_store',
  'cashback_allowed',
  'consecutive_mint_failures',
  'mint_circuit_last_failure_at',
] as const;

/** The public detail fields and the fields the customer values derive from. */
export const DETAIL_KEYS = [
  '_id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'description',
  'currency',
  'logo',
  'categories',
  'countries',
  'commissions',
  'commission_tracking',
  'tracking_type',
  'logo_desktop',
  'logo_mobile',
  'offer_name_display',
  'banner',
  'logo_circle',
  'commission_store',
  'max_cap',
  'banner_mobile',
  'extra_store',
  'extra_point',
  'product_type',
  'all_product_types',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
  'upsize_special_commission',
  'upsize_max_cap',
  'upsize_all_product_types',
  'upsize_product_types',
  'source',
  'brand_id',
  'is_global',
  'is_platform',
  'default_country',
  'policy_category_id',
  'custom_terms',
  'note_to_user',
  'offer_display_tags',
  'validation_terms',
  'payment_terms',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_days',
  'confirm_days',
  'flow_type',
  'tracking_subtitle',
  'confirm_subtitle',
  'competitor_rates',
] as const;

/** Stored on every offer below, and never part of a public row. */
const NEVER_PUBLIC = {
  tracking_link: 'https://track.example/secret',
  preview_url: 'https://track.example/preview',
  shop_now_url: 'https://track.example/shop-now',
  partner_description: 'Partner text',
  reviewed_by: 'admin-1',
  countries_iso: ['TH'],
  partner_availability: 'available',
  cashback_allowed: true,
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
  countries: 'Thailand',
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

const SEARCHED_FIELDS = [
  'offer_name',
  'offer_name_display',
  'categories',
  'lookup_value',
  'countries',
] as const;

type AdminScope = Extract<OfferBrowseScope, { kind: 'admin' }>;

export function describeOfferBrowseReadPortContract(
  name: string,
  harness: () => OfferBrowseReadContractHarness,
): void {
  describe(`OfferBrowseReadPort contract: ${name}`, () => {
    let h: OfferBrowseReadContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** A letters-only shop name, so no search below finds it by accident. */
    const shopName = (n: number) =>
      `Shop ${String.fromCharCode(65 + (n % 26))}${String.fromCharCode(
        65 + (Math.floor(n / 26) % 26),
      )}`;

    /** A live offer. `extra` overrides, and `undefined` removes a field. */
    const offer = (n: number, extra: Record<string, unknown> = {}) => {
      const row: Record<string, unknown> = {
        _id: h.idAt(n),
        offer_id: n,
        merchant_id: 1000 + n,
        source: 'involve',
        offer_name: shopName(n),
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

    const publicQuery = (
      over: Partial<Omit<OfferBrowseQuery, 'scope'>> = {},
    ): OfferBrowseQuery => ({
      scope: { kind: 'public' },
      search: '',
      category: '',
      country: undefined,
      ...over,
    });

    const adminQuery = (
      scope: Partial<AdminScope> = {},
      over: Partial<Omit<OfferBrowseQuery, 'scope'>> = {},
    ): OfferBrowseQuery => ({
      scope: { kind: 'admin', ...scope },
      search: '',
      category: '',
      country: undefined,
      ...over,
    });

    const EVERY_PAGE: OfferBrowsePage = {
      skip: 0,
      limit: 1_000,
      excludeIds: [],
    };
    const idList = (rows: readonly OfferBrowseRow[]) =>
      rows.map((row) => row._id as string);
    const sorted = (list: readonly string[]) => [...list].sort();
    const idsAt = (...numbers: number[]) => numbers.map((n) => h.idAt(n));

    /**
     * The offers a query holds, in the order the page lists them. The page, the
     * count and the dedupe candidates must hold the same offers, so each rule
     * below is read through all three.
     */
    async function holds(query: OfferBrowseQuery): Promise<string[]> {
      const page = await h.port().findPage(query, EVERY_PAGE);
      assertPlainPortRows(page);
      const ids = idList(page);
      expect(await h.port().countMatching(query, [])).toBe(ids.length);
      const candidates = await h.port().findMarketDedupeCandidates(query);
      assertPlainPortRows(candidates);
      expect(sorted(idList(candidates))).toEqual(sorted(ids));
      return ids;
    }

    describe('findPage in the public scope', () => {
      it('lists the live offers by id, ascending, whatever order they were stored in', async () => {
        await h.insertOffers([
          offer(5),
          offer(2),
          offer(9),
          offer(1),
          offer(7),
        ]);

        expect(await holds(publicQuery())).toEqual(idsAt(1, 2, 5, 7, 9));
      });

      it('holds at most `limit` offers when one more is on hand, and `skip` moves the window', async () => {
        await h.insertOffers([
          offer(4),
          offer(1),
          offer(3),
          offer(2),
          offer(5),
        ]);
        const page = (skip: number, limit: number) =>
          h
            .port()
            .findPage(publicQuery(), { skip, limit, excludeIds: [] })
            .then(idList);

        // Five offers on hand for a page of two: only two come back, then the
        // next two, then the one left.
        expect(await page(0, 2)).toEqual(idsAt(1, 2));
        expect(await page(2, 2)).toEqual(idsAt(3, 4));
        expect(await page(4, 2)).toEqual(idsAt(5));
        // One more offer on hand than the page holds (limit 4), the whole list
        // (limit 5), a window inside it, and past the end.
        expect(await page(0, 5)).toEqual(idsAt(1, 2, 3, 4, 5));
        expect(await page(0, 4)).toEqual(idsAt(1, 2, 3, 4));
        expect(await page(1, 4)).toEqual(idsAt(2, 3, 4, 5));
        expect(await page(5, 2)).toEqual([]);
        expect(await page(9, 2)).toEqual([]);
      });

      it('counts every offer of the query, not the ones a page holds', async () => {
        await h.insertOffers([offer(1), offer(2), offer(3)]);

        expect(await h.port().countMatching(publicQuery(), [])).toBe(3);
        const page = await h
          .port()
          .findPage(publicQuery(), { skip: 0, limit: 1, excludeIds: [] });
        expect(page).toHaveLength(1);
      });

      it('leaves out an offer the live rule refuses, one condition at a time, and keeps a legacy offer that names none of its fields', async () => {
        const refused = notLive(20);
        await h.insertOffers([
          offer(1),
          // A legacy offer: it predates every field the live rule reads.
          { _id: h.idAt(2), offer_id: 2, source: 'involve', offer_name: 'Old' },
          ...Object.values(refused),
        ]);

        expect(await holds(publicQuery())).toEqual(idsAt(1, 2));
      });

      it('returns the public list fields with their stored values, and no other field', async () => {
        await h.insertOffers([
          offer(1, {
            ...PUBLIC_VALUES,
            ...NEVER_PUBLIC,
            brand_id: h.idAt(900),
          }),
        ]);

        const rows = await h.port().findPage(publicQuery(), EVERY_PAGE);
        assertPlainPortRows(rows);
        expect(rows).toEqual([
          { _id: h.idAt(1), ...PUBLIC_VALUES, brand_id: h.idAt(900) },
        ]);
        expect(Object.keys(rows[0]).sort()).toEqual(
          [...PUBLIC_LIST_KEYS].sort(),
        );
      });

      it('fills the schema defaults into a stored offer that lacks the public fields', async () => {
        if (!h.fillsSchemaDefaults) return;
        await h.insertOffers([
          {
            _id: h.idAt(1),
            offer_id: 1,
            source: 'involve',
            offer_name: 'Old',
          },
        ]);

        const [row] = await h.port().findPage(publicQuery(), EVERY_PAGE);
        expect(row).toMatchObject({
          _id: h.idAt(1),
          offer_name: 'Old',
          status: 'approved',
          is_global: false,
          is_platform: false,
          product_type: [],
        });
      });
    });

    describe('the search rule', () => {
      it.each(SEARCHED_FIELDS)(
        'keeps an offer whose %s alone holds the text, and leaves out one that holds it in a field nobody searches',
        async (field) => {
          await h.insertOffers([
            offer(1, { [field]: 'a zeta shop' }),
            // Decoys: no text at all, and the text in a field that is not searched.
            offer(2),
            offer(3, { custom_terms: 'zeta', note_to_user: 'zeta' }),
          ]);

          expect(await holds(publicQuery({ search: 'zeta' }))).toEqual(
            idsAt(1),
          );
        },
      );

      it('reads the partner name in the admin scope only', async () => {
        await h.insertOffers([
          offer(1, { partner_display_name: 'Zeta Partner' }),
          offer(2),
        ]);

        expect(await holds(publicQuery({ search: 'zeta' }))).toEqual([]);
        expect(sorted(await holds(adminQuery({}, { search: 'zeta' })))).toEqual(
          idsAt(1),
        );
      });

      it('reads the text as plain text and never as a pattern', async () => {
        await h.insertOffers([
          offer(1, { offer_name: 'Health+Beauty' }),
          // `health+` read as a pattern matches these too.
          offer(2, { offer_name: 'Healthhh' }),
          offer(3, { offer_name: 'a.c' }),
          // `a.c` read as a pattern matches these too.
          offer(4, { offer_name: 'abc' }),
          offer(5, { offer_name: 'axc' }),
        ]);

        expect(await holds(publicQuery({ search: 'health+' }))).toEqual(
          idsAt(1),
        );
        expect(await holds(publicQuery({ search: 'a.c' }))).toEqual(idsAt(3));
        expect(await holds(publicQuery({ search: '.*' }))).toEqual([]);
      });

      it('ignores case, and never trims the text', async () => {
        await h.insertOffers([
          offer(1, { offer_name: 'Urban Sneaker Store' }),
          offer(2, { offer_name: 'Sneaker World' }),
        ]);

        expect(await holds(publicQuery({ search: 'SNEAKER' }))).toEqual(
          idsAt(1, 2),
        );
        // The spaces are part of the text: only the first name holds them.
        expect(await holds(publicQuery({ search: ' sneaker ' }))).toEqual(
          idsAt(1),
        );
        expect(await holds(publicQuery({ search: 'sneaker  ' }))).toEqual([]);
      });

      it('keeps the offer whose number is the text, and no offer whose number only starts with it', async () => {
        await h.insertOffers([
          offer(1, { offer_id: 4242 }),
          offer(2, { offer_id: 424 }),
          offer(3, { offer_id: 42420 }),
          // The text in a name still counts: the number is one more way in.
          offer(4, { offer_name: 'Plaza 4242' }),
          offer(5, { offer_id: 5, merchant_id: 4242 }),
        ]);

        expect(await holds(publicQuery({ search: '4242' }))).toEqual(
          idsAt(1, 4),
        );
        // The number is read from the trimmed text, the name from the text.
        expect(await holds(publicQuery({ search: ' 4242 ' }))).toEqual(
          idsAt(1),
        );
        expect(await holds(publicQuery({ search: '424' }))).toEqual(
          idsAt(2, 4),
        );
      });

      it('reads a number only in its plainest writing', async () => {
        await h.insertOffers([
          offer(1, { offer_id: 4242 }),
          offer(2, { offer_id: -5 }),
          offer(3, { offer_id: 0 }),
        ]);

        expect(await holds(publicQuery({ search: '-5' }))).toEqual(idsAt(2));
        expect(await holds(publicQuery({ search: '0' }))).toEqual(idsAt(3));
        for (const text of ['04242', '+4242', '4242.0', '4.242e3', '4242abc']) {
          expect(await holds(publicQuery({ search: text }))).toEqual([]);
        }
      });

      it('keeps the offer whose id is the text, trimmed, in either case, and reads no other text as an id', async () => {
        const upper = h.idAt(10).toUpperCase();
        await h.insertOffers([offer(7), offer(10), offer(8)]);

        expect(await holds(publicQuery({ search: h.idAt(7) }))).toEqual(
          idsAt(7),
        );
        expect(await holds(publicQuery({ search: ` ${h.idAt(7)} ` }))).toEqual(
          idsAt(7),
        );
        expect(await holds(publicQuery({ search: upper }))).toEqual(idsAt(10));
        // Not 24 hex characters: 23, 25, twelve letters, and 24 non-hex.
        for (const text of [
          h.idAt(7).slice(1),
          `0${h.idAt(7)}`,
          'abcdefghijkl',
          'z'.repeat(24),
        ]) {
          expect(await holds(publicQuery({ search: text }))).toEqual([]);
        }
      });

      it('answers every offer for an empty text', async () => {
        await h.insertOffers([offer(1), offer(2)]);

        expect(await holds(publicQuery({ search: '' }))).toEqual(idsAt(1, 2));
      });
    });

    describe('the category rule', () => {
      const shownLabel = (label: string, enabled = true) => ({
        offer_display_tags: {
          brand_category_enabled: enabled,
          brand_category_label: label,
        },
      });

      it('keeps an offer whose partner category holds the name, ignoring case, and none that does not', async () => {
        await h.insertOffers([
          offer(1, { categories: 'Electronics, Gadgets' }),
          offer(2, { categories: 'ELECTRONICS' }),
          // Decoys: another category, and none.
          offer(3, { categories: 'Home' }),
          offer(4),
        ]);

        expect(await holds(publicQuery({ category: 'electronics' }))).toEqual(
          idsAt(1, 2),
        );
        expect(await holds(publicQuery({ category: 'Electronics' }))).toEqual(
          idsAt(1, 2),
        );
      });

      it('keeps an offer whose shown brand-category label holds the name, and not one whose label is not shown', async () => {
        await h.insertOffers([
          // Matches only through the label.
          offer(1, { categories: 'Marketplace', ...shownLabel('Electronics') }),
          offer(2, { categories: 'Marketplace', ...shownLabel('electronics') }),
          // Decoys: the label is not shown, another label, a label with no flag.
          offer(3, {
            categories: 'Marketplace',
            ...shownLabel('Electronics', false),
          }),
          offer(4, { categories: 'Marketplace', ...shownLabel('Home') }),
          offer(5, {
            categories: 'Marketplace',
            offer_display_tags: { brand_category_label: 'Electronics' },
          }),
        ]);

        expect(await holds(publicQuery({ category: 'Electronics' }))).toEqual(
          idsAt(1, 2),
        );
      });

      it('reads the name as plain text and never as a pattern', async () => {
        await h.insertOffers([
          offer(1, { categories: 'Health+Beauty' }),
          // `Health+Beauty` read as a pattern matches these too.
          offer(2, { categories: 'HealthhBeauty' }),
          offer(3, { categories: 'a.c' }),
          offer(4, { categories: 'abc' }),
        ]);

        expect(await holds(publicQuery({ category: 'Health+Beauty' }))).toEqual(
          idsAt(1),
        );
        expect(await holds(publicQuery({ category: 'a.c' }))).toEqual(idsAt(3));
      });
    });

    describe('the country rule', () => {
      it('keeps the offers available in the country, each through its own branch, and no other', async () => {
        await h.insertOffers([
          // Each matches only through the branch the comment names.
          offer(1, { is_global: true, countries_iso: ['VN'] }),
          offer(2, { countries_iso: ['TH'] }),
          offer(3, { countries_iso: ['VN', 'TH'] }),
          offer(4, { countries_iso: ['INTERNATIONAL'] }),
          offer(5, { countries_iso: ['GLOBAL'] }),
          // Decoys: another market, the flag off, no market, an empty list.
          offer(20, { countries_iso: ['VN'] }),
          offer(21, { is_global: false, countries_iso: ['VN'] }),
          offer(22, { countries_iso: undefined }),
          offer(23, { is_global: false, countries_iso: [] }),
        ]);

        expect(await holds(publicQuery({ country: 'TH' }))).toEqual(
          idsAt(1, 2, 3, 4, 5),
        );
        expect(sorted(await holds(publicQuery({ country: 'VN' })))).toEqual(
          idsAt(1, 3, 4, 5, 20, 21),
        );
      });

      it('reads the country in any case, with spaces, or by its English name', async () => {
        await h.insertOffers([
          offer(1, { countries_iso: ['TH'] }),
          offer(2, { countries_iso: ['VN'] }),
        ]);

        for (const country of ['TH', 'th', ' Th ', 'Thailand']) {
          expect(await holds(publicQuery({ country }))).toEqual(idsAt(1));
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

        expect(await holds(publicQuery({ country: 'ZZ' }))).toEqual(
          idsAt(1, 2, 3),
        );
      });

      it('keeps every offer for a blank or missing country', async () => {
        await h.insertOffers([
          offer(1, { countries_iso: ['TH'] }),
          offer(2, { countries_iso: ['VN'] }),
          offer(3, { countries_iso: undefined }),
        ]);

        for (const country of [undefined, '', '   ']) {
          expect(await holds(publicQuery({ country }))).toEqual(idsAt(1, 2, 3));
        }
      });
    });

    describe('every rule together', () => {
      it('keeps the offer that meets the search, the category, the country and the live rule, and no offer that fails one alone', async () => {
        const target = {
          categories: 'Electronics',
          countries_iso: ['TH'],
          offer_name: 'Volt Mart',
        };
        await h.insertOffers([
          offer(1, target),
          // Each decoy fails exactly one rule.
          offer(2, { ...target, offer_name: 'Amp Store' }),
          offer(3, { ...target, categories: 'Home' }),
          offer(4, { ...target, countries_iso: ['VN'] }),
          ...Object.values(notLive(10, target)),
        ]);

        expect(
          await holds(
            publicQuery({
              search: 'mart',
              category: 'electronics',
              country: 'TH',
            }),
          ),
        ).toEqual(idsAt(1));
      });

      it('leaves out the excluded ids from the page and from the count, and ignores an id no offer of the query holds', async () => {
        await h.insertOffers([offer(1), offer(2), offer(3), offer(4)]);
        const query = publicQuery();
        const page = (excludeIds: string[], skip = 0, limit = 1_000) =>
          h.port().findPage(query, { skip, limit, excludeIds }).then(idList);

        expect(await page(idsAt(2, 4))).toEqual(idsAt(1, 3));
        expect(await h.port().countMatching(query, idsAt(2, 4))).toBe(2);
        // The window counts what is left: skip one, take one of the three left.
        expect(await page(idsAt(1), 1, 1)).toEqual(idsAt(3));
        // An id that names no offer, and none at all, leave nothing out.
        expect(await page(idsAt(99))).toEqual(idsAt(1, 2, 3, 4));
        expect(await h.port().countMatching(query, idsAt(99))).toBe(4);
        expect(await page([])).toEqual(idsAt(1, 2, 3, 4));
        expect(await h.port().countMatching(query, [])).toBe(4);
      });

      it('keeps a rule over the excluded ids: an excluded offer the query does not hold stays out of the count', async () => {
        await h.insertOffers([
          offer(1, { categories: 'Food' }),
          offer(2, { categories: 'Food' }),
          offer(3, { categories: 'Home' }),
        ]);

        expect(
          await h
            .port()
            .countMatching(publicQuery({ category: 'Food' }), idsAt(2, 3)),
        ).toBe(1);
      });
    });

    describe('findPage in the admin scope', () => {
      it('lists every offer, live or not, and returns every stored field', async () => {
        const refused = notLive(20, { categories: 'Food' });
        await h.insertOffers([
          offer(1, {
            ...PUBLIC_VALUES,
            ...NEVER_PUBLIC,
            brand_id: h.idAt(900),
            datetime_created: new Date('2026-10-02T00:00:00.000Z'),
          }),
          ...Object.values(refused),
        ]);

        const rows = await h.port().findPage(adminQuery(), EVERY_PAGE);
        assertPlainPortRows(rows);
        expect(sorted(idList(rows))).toEqual(
          sorted(idsAt(1, 20, 21, 22, 23, 24)),
        );
        expect(await h.port().countMatching(adminQuery(), [])).toBe(6);
        const full = rows.find((row) => row._id === h.idAt(1))!;
        expect(full).toMatchObject({
          ...PUBLIC_VALUES,
          ...NEVER_PUBLIC,
          brand_id: h.idAt(900),
          datetime_created: new Date('2026-10-02T00:00:00.000Z'),
        });
        expect(full.datetime_created).toBeInstanceOf(Date);
      });

      it('lists the newest first, then by shown name, then by name, and an undated offer last', async () => {
        const at = (day: string) => new Date(`2026-03-${day}T00:00:00.000Z`);
        await h.insertOffers([
          // Stored against every key: ties stored against the name and the
          // shown name, the older day before the newer, an undated offer first.
          offer(2, {
            datetime_created: at('02'),
            offer_name_display: 'Z',
            offer_name: 'x',
          }),
          offer(6, { datetime_created: null, offer_name_display: 'B' }),
          offer(3, {
            datetime_created: at('02'),
            offer_name_display: 'A',
            offer_name: 'y',
          }),
          offer(1, {
            datetime_created: at('01'),
            offer_name_display: 'B',
            offer_name: 'x',
          }),
          offer(5, { offer_name_display: 'A' }),
          offer(4, {
            datetime_created: at('02'),
            offer_name_display: 'A',
            offer_name: 'x',
          }),
        ]);

        // The same day: shown name A before Z; both A: name x before y. Then
        // the older day, then the two with no date, by shown name.
        const rows = await h.port().findPage(adminQuery(), EVERY_PAGE);
        expect(idList(rows)).toEqual(idsAt(4, 3, 2, 1, 5, 6));
        const window = await h
          .port()
          .findPage(adminQuery(), { skip: 2, limit: 3, excludeIds: [] });
        expect(idList(window)).toEqual(idsAt(2, 1, 5));
      });

      it('keeps the offers with the status, and none with another', async () => {
        await h.insertOffers([
          offer(1, { status: 'pending_review' }),
          offer(2, { status: 'approved' }),
          offer(3, { status: 'rejected' }),
          offer(4, { status: undefined }),
        ]);

        expect(
          sorted(await holds(adminQuery({ status: 'pending_review' }))),
        ).toEqual(idsAt(1));
        expect(sorted(await holds(adminQuery({ status: 'rejected' })))).toEqual(
          idsAt(3),
        );
        // An empty status is no rule.
        expect(sorted(await holds(adminQuery({ status: '' })))).toEqual(
          idsAt(1, 2, 3, 4),
        );
      });

      it('keeps the offers from the source, and none from another', async () => {
        await h.insertOffers([
          offer(1, { source: 'manual' }),
          offer(2, { source: 'involve' }),
          offer(3, { source: 'optimise' }),
        ]);

        expect(sorted(await holds(adminQuery({ source: 'manual' })))).toEqual(
          idsAt(1),
        );
        expect(sorted(await holds(adminQuery({ source: '' })))).toEqual(
          idsAt(1, 2, 3),
        );
      });

      it('keeps the offers listing the market, INTERNATIONAL or GLOBAL, each through its own value, and not an offer that is only flagged global', async () => {
        await h.insertOffers([
          offer(1, { countries_iso: ['VN'] }),
          offer(2, { countries_iso: ['INTERNATIONAL'] }),
          offer(3, { countries_iso: ['GLOBAL'] }),
          // Decoys: another market, and the global flag with another market
          // (the market rule reads no flag, the country rules do).
          offer(4, { countries_iso: ['TH'] }),
          offer(5, { is_global: true, countries_iso: ['TH'] }),
          offer(6, { countries_iso: undefined }),
        ]);

        for (const market of ['VN', 'vn', ' vn ']) {
          expect(sorted(await holds(adminQuery({ market })))).toEqual(
            idsAt(1, 2, 3),
          );
        }
      });

      it('ignores a market that is not two letters', async () => {
        await h.insertOffers([
          offer(1, { countries_iso: ['VN'] }),
          offer(2, { countries_iso: ['TH'] }),
        ]);

        for (const market of ['Thailand', '', ' ', 'V', 'VNM', undefined]) {
          expect(sorted(await holds(adminQuery({ market })))).toEqual(
            idsAt(1, 2),
          );
        }
      });

      it('keeps the offers a country set may see, each through its own branch, and none outside it', async () => {
        await h.insertOffers([
          offer(1, { is_global: true, countries_iso: ['VN'] }),
          offer(2, { countries_iso: ['TH'] }),
          offer(3, { countries_iso: ['INTERNATIONAL'] }),
          offer(4, { countries_iso: ['GLOBAL'] }),
          offer(5, { countries_iso: ['VN'] }),
          offer(6, { countries_iso: ['SG'] }),
          offer(7, { countries_iso: undefined }),
        ]);

        expect(sorted(await holds(adminQuery({ countrySet: ['TH'] })))).toEqual(
          idsAt(1, 2, 3, 4),
        );
        expect(
          sorted(await holds(adminQuery({ countrySet: ['TH', 'VN'] }))),
        ).toEqual(idsAt(1, 2, 3, 4, 5));
        expect(sorted(await holds(adminQuery({ countrySet: 'all' })))).toEqual(
          idsAt(1, 2, 3, 4, 5, 6, 7),
        );
        expect(sorted(await holds(adminQuery({})))).toEqual(
          idsAt(1, 2, 3, 4, 5, 6, 7),
        );
      });

      it('applies the status, source, market, country set, search, category and country together, and no decoy that fails one alone', async () => {
        const target = {
          status: 'pending_review',
          source: 'manual',
          countries_iso: ['TH'],
          categories: 'Electronics',
          offer_name: 'Volt Mart',
        };
        await h.insertOffers([
          offer(1, target),
          offer(2, { ...target, status: 'approved' }),
          offer(3, { ...target, source: 'involve' }),
          offer(4, { ...target, countries_iso: ['VN'] }),
          offer(5, { ...target, categories: 'Home' }),
          offer(6, { ...target, offer_name: 'Amp Store' }),
        ]);

        expect(
          await holds(
            adminQuery(
              {
                status: 'pending_review',
                source: 'manual',
                market: 'TH',
                countrySet: ['TH'],
              },
              { search: 'mart', category: 'electronics', country: 'TH' },
            ),
          ),
        ).toEqual(idsAt(1));
      });
    });

    describe('findMarketDedupeCandidates', () => {
      it('holds every offer of the query, with no limit', async () => {
        const many = Array.from({ length: 130 }, (_, index) =>
          offer(index + 1),
        );
        await h.insertOffers(many);

        const rows = await h.port().findMarketDedupeCandidates(publicQuery());
        expect(rows).toHaveLength(130);
        expect(sorted(idList(rows))).toEqual(
          sorted(many.map((row) => row._id as string)),
        );
      });

      it('returns the dedupe fields with their stored values, and no other field', async () => {
        const circuit = new Date('2026-11-01T00:00:00.000Z');
        await h.insertOffers([
          offer(1, {
            ...NEVER_PUBLIC,
            ...PUBLIC_VALUES,
            brand_id: h.idAt(900),
            consecutive_mint_failures: 3,
            mint_circuit_last_failure_at: circuit,
          }),
        ]);

        const rows = await h.port().findMarketDedupeCandidates(publicQuery());
        assertPlainPortRows(rows);
        expect(rows).toEqual([
          {
            _id: h.idAt(1),
            offer_id: PUBLIC_VALUES.offer_id,
            merchant_id: PUBLIC_VALUES.merchant_id,
            source: PUBLIC_VALUES.source,
            brand_id: h.idAt(900),
            offer_name: PUBLIC_VALUES.offer_name,
            offer_name_display: PUBLIC_VALUES.offer_name_display,
            commission_store: PUBLIC_VALUES.commission_store,
            cashback_allowed: true,
            consecutive_mint_failures: 3,
            mint_circuit_last_failure_at: circuit,
          },
        ]);
        expect(rows[0].mint_circuit_last_failure_at).toBeInstanceOf(Date);
        expect(Object.keys(rows[0]).sort()).toEqual([...DEDUPE_KEYS].sort());
      });

      it('does not leave out the offers a page would leave out', async () => {
        await h.insertOffers([offer(1), offer(2)]);

        // The candidates are every offer of the query: the exclusion is the
        // page's, taken after the dedupe has chosen what to exclude.
        const rows = await h.port().findMarketDedupeCandidates(publicQuery());
        expect(sorted(idList(rows))).toEqual(idsAt(1, 2));
      });
    });

    describe('findLiveOfferIds', () => {
      it('answers the live offers among the ids and no other, whatever the order of the ids', async () => {
        const refused = notLive(10);
        await h.insertOffers([
          offer(1),
          offer(2),
          offer(3),
          ...Object.values(refused),
          // Live, and not asked for.
          offer(20),
        ]);

        const ids = await h.port().findLiveOfferIds([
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
        expect(sorted(ids)).toEqual(idsAt(1, 2, 3));
        expect(ids.every((id) => typeof id === 'string')).toBe(true);
      });

      it('answers a live id once, when it is asked for twice', async () => {
        await h.insertOffers([offer(1), offer(2)]);

        const ids = await h
          .port()
          .findLiveOfferIds([h.idAt(1), h.idAt(1), h.idAt(2)]);
        expect(sorted(ids)).toEqual(idsAt(1, 2));
      });

      it('answers an empty list for no ids', async () => {
        await h.insertOffers([offer(1)]);

        expect(await h.port().findLiveOfferIds([])).toEqual([]);
      });
    });

    describe('findPublicDetail', () => {
      it('returns the public detail fields and the fields the customer values derive from, with their stored values, and no other field', async () => {
        const stored: Record<string, unknown> = {};
        for (const key of DETAIL_KEYS) {
          if (key !== '_id') stored[key] = `stored ${key}`;
        }
        Object.assign(stored, {
          offer_id: 7,
          merchant_id: 8,
          brand_id: h.idAt(900),
          tracking_days: 3,
          confirm_days: 45,
          validation_terms: 30,
          payment_terms: 60,
          commission_store: 5,
          max_cap: 100,
          extra_store: true,
          extra_point: 2,
          all_product_types: true,
          is_global: false,
          is_platform: false,
          confirm_mode: 'auto',
          flow_type: 'three_step',
          upsize_special_commission: 9,
          upsize_max_cap: 120,
          upsize_all_product_types: false,
          commissions: [{ rate: '9%' }],
          product_type: [{ name: 'All', amount: 5 }],
          upsize_product_types: [{ name: 'Fashion', amount: 9 }],
          competitor_rates: [{ platform: 'shopback', net_rate_percent: 4 }],
          offer_display_tags: { brand_category_enabled: true },
        });
        await h.insertOffers([
          { _id: h.idAt(1), source: 'involve', ...NEVER_PUBLIC, ...stored },
        ]);

        const row = await h.port().findPublicDetail(h.idAt(1));
        assertPlainPortRows([row!]);
        expect(row).toEqual({ _id: h.idAt(1), ...stored });
        expect(Object.keys(row!).sort()).toEqual([...DETAIL_KEYS].sort());
      });

      it('answers the live offer, and null for an id no offer has', async () => {
        await h.insertOffers([offer(1)]);

        expect((await h.port().findPublicDetail(h.idAt(1)))?._id).toBe(
          h.idAt(1),
        );
        expect(await h.port().findPublicDetail(h.idAt(2))).toBeNull();
      });

      it('answers null for an offer the live rule refuses, one condition at a time', async () => {
        const refused = notLive(10);
        await h.insertOffers([offer(1), ...Object.values(refused)]);

        expect(await h.port().findPublicDetail(h.idAt(1))).not.toBeNull();
        for (const n of [10, 11, 12, 13, 14]) {
          expect(await h.port().findPublicDetail(h.idAt(n))).toBeNull();
        }
      });

      it('answers null for a manual programme, and one with no usable offer id or merchant id, one condition at a time', async () => {
        const omitStrings = h.omitStringNumericIdProbes === true;
        await h.insertOffers([
          offer(1),
          offer(10, { source: 'manual' }),
          offer(11, { offer_id: 0 }),
          offer(12, { offer_id: -3 }),
          offer(13, { offer_id: undefined }),
          ...(omitStrings ? [] : [offer(14, { offer_id: '14' })]),
          offer(15, { merchant_id: 0 }),
          offer(16, { merchant_id: -3 }),
          offer(17, { merchant_id: undefined }),
          ...(omitStrings ? [] : [offer(18, { merchant_id: '1018' })]),
        ]);

        expect(await h.port().findPublicDetail(h.idAt(1))).not.toBeNull();
        const checked = omitStrings
          ? [10, 11, 12, 13, 15, 16, 17]
          : [10, 11, 12, 13, 14, 15, 16, 17, 18];
        for (const n of checked) {
          expect(await h.port().findPublicDetail(h.idAt(n))).toBeNull();
        }
      });
    });

    describe('findAdminDetail', () => {
      it('returns every stored field of a live or a refused offer, as stored, with string ids and real dates', async () => {
        const stored = {
          _id: h.idAt(1),
          ...offer(1, {
            ...PUBLIC_VALUES,
            ...NEVER_PUBLIC,
            brand_id: h.idAt(900),
            disabled: true,
            datetime_created: new Date('2026-10-02T00:00:00.000Z'),
            partner_currency_held: {
              currency: 'USD',
              kept: 'THB',
              since: new Date('2026-11-10T00:00:00.000Z'),
            },
            competitor_rates: [{ platform: 'shopback', net_rate_percent: 4 }],
          }),
        };
        await h.insertOffers([stored]);

        const row = await h.port().findAdminDetail(h.idAt(1));
        assertPlainPortRows([row!]);
        expect(row).toEqual(stored);
        expect(row!.datetime_created).toBeInstanceOf(Date);
        expect(
          (row!.partner_currency_held as { since: unknown }).since,
        ).toBeInstanceOf(Date);
      });

      it('fills in no schema default: an offer comes back as stored', async () => {
        const stored = {
          _id: h.idAt(1),
          offer_id: 1,
          source: 'involve',
          offer_name: 'Old',
        };
        await h.insertOffers([stored]);

        expect(await h.port().findAdminDetail(h.idAt(1))).toEqual(stored);
      });

      it('answers null for an id no offer has', async () => {
        await h.insertOffers([offer(1)]);

        expect(await h.port().findAdminDetail(h.idAt(2))).toBeNull();
      });
    });

    describe('when the store fails', () => {
      it('throws for every read, never an empty answer', async () => {
        const port = h.brokenPort();
        const query = publicQuery();
        await expect(port.findMarketDedupeCandidates(query)).rejects.toThrow();
        await expect(port.findPage(query, EVERY_PAGE)).rejects.toThrow();
        await expect(port.findPage(adminQuery(), EVERY_PAGE)).rejects.toThrow();
        await expect(port.countMatching(query, [])).rejects.toThrow();
        await expect(port.findLiveOfferIds([h.idAt(1)])).rejects.toThrow();
        await expect(port.findPublicDetail(h.idAt(1))).rejects.toThrow();
        await expect(port.findAdminDetail(h.idAt(1))).rejects.toThrow();
      });
    });
  });
}

function assertPlainPortRows(rows: readonly OfferBrowseRow[]): void {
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
