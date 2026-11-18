import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import {
  BROWSE_COUPON_OFFER_FIELDS,
  PUBLIC_COUPON_READ_FIELDS,
  SHOP_COUPON_OFFER_FIELDS,
  type CouponListQuery,
  type OfferCouponReadPort,
} from './offer-coupon-read.port';

/**
 * The contract every `OfferCouponReadPort` adapter keeps (#6463 Part 13). The
 * MongoDB adapter runs it now; a later store runs the same suite.
 *
 * Each condition of a read is named by a row that matches every other
 * condition and differs in that one alone: an archived coupon, a coupon whose
 * archive mark is stored as null, a coupon of another offer, a coupon that
 * matches the search through neither field, an offer that lists only another
 * country. Each branch of an `$or` has a row that matches only through it (the
 * name and the code of the search, the global flag and each country token of
 * the scope), and the first and the last value of each `$in` have their own
 * row. A page is named by one more coupon than it holds. The port promises no
 * order for the admin list, so its pages are read as sets; the two public reads
 * promise an order, and a tie of the sort has a row on each side. A store
 * failure is a thrown error, never an empty answer.
 */

type Row = Record<string, unknown>;

export interface OfferCouponReadContractHarness {
  port(): OfferCouponReadPort;
  /** Empties the coupons and the offers. */
  reset(): Promise<void>;
  /**
   * Stores coupon rows outside the port. `_id` and `offer_id` are 24-hex
   * strings, stored as the store keeps ids. A row may leave `offer_id` out, or
   * give `null`.
   */
  insertCoupons(rows: Row[]): Promise<void>;
  /** Stores offer rows outside the port. `_id` and `brand_id` are hex. */
  insertOffers(rows: Row[]): Promise<void>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every read. */
  brokenPort(): OfferCouponReadPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

/**
 * What a call fails with, whether it throws at the call or rejects: a port
 * method may do either, and a contract does not tell them apart.
 */
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
    return undefined;
  } catch (error) {
    return error;
  }
}

const minute = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 60_000);
const FAR = { skip: 0, limit: 500 };

export function describeOfferCouponReadPortContract(
  name: string,
  harness: () => OfferCouponReadContractHarness,
): void {
  describe(`OfferCouponReadPort contract: ${name}`, () => {
    let h: OfferCouponReadContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const offerId = (n: number) => h.idAt(10 + n);
    const couponId = (n: number) => h.idAt(100 + n);
    const ids = (rows: readonly Row[]) => rows.map((row) => row._id as string);
    const sorted = (list: readonly string[]) => [...list].sort();
    const idsOf = (...numbers: number[]) => sorted(numbers.map(couponId));

    /** A stored coupon. `undefined` for `offer` leaves `offer_id` out. */
    const coupon = (
      n: number,
      offer: string | null | undefined,
      extra: Row = {},
    ): Row => ({
      _id: couponId(n),
      name: `Coupon ${n}`,
      code: `CODE${n}`,
      code_enabled: true,
      ...(offer === undefined ? {} : { offer_id: offer }),
      start_date: '2026-11-01',
      end_date: '2026-12-31',
      discount: 10,
      quantity: 0,
      quantity_used: 0,
      disabled: false,
      createdAt: minute(n),
      updatedAt: minute(n),
      ...extra,
    });

    /** A stored offer: the fields the reads take, and fields no read takes. */
    const offer = (n: number, extra: Row = {}): Row => ({
      _id: offerId(n),
      offer_name: `Shop ${n}`,
      offer_name_display: `Shop ${n} shown`,
      tracking_link: `https://track.example/${n}`,
      logo_circle: `https://cdn.example/${n}.png`,
      brand_id: h.idAt(900 + n),
      commissions: [{ rate: '9%' }],
      countries_iso: ['TH'],
      is_global: false,
      ...extra,
    });

    describe('findOfferIdsInCountrySet', () => {
      const geo = (n: number, extra: Row) => offer(n, extra);

      beforeEach(async () => {
        await h.insertOffers([
          geo(1, { countries_iso: ['TH'], is_global: false }),
          geo(2, { countries_iso: ['VN'], is_global: false }),
          geo(3, { countries_iso: ['VN'], is_global: true }),
          geo(4, { countries_iso: ['INTERNATIONAL'], is_global: false }),
          geo(5, { countries_iso: ['GLOBAL'], is_global: false }),
          geo(6, { countries_iso: [], is_global: false }),
          geo(7, { countries_iso: ['VN', 'TH'], is_global: false }),
        ]);
      });

      const seen = async (set: string[]) =>
        sorted(await h.port().findOfferIdsInCountrySet(set));

      it('includes an offer that lists the country', async () => {
        expect(await seen(['TH'])).toContain(offerId(1));
      });

      it('includes an offer flagged global that lists only another country', async () => {
        expect(await seen(['TH'])).toContain(offerId(3));
      });

      it('includes an offer that lists INTERNATIONAL and no country of the set', async () => {
        expect(await seen(['TH'])).toContain(offerId(4));
      });

      it('includes an offer that lists GLOBAL and no country of the set', async () => {
        expect(await seen(['TH'])).toContain(offerId(5));
      });

      it('leaves out an offer that lists only another country and is not global', async () => {
        expect(await seen(['TH'])).not.toContain(offerId(2));
      });

      it('leaves out an offer that lists no country and is not global', async () => {
        expect(await seen(['TH'])).not.toContain(offerId(6));
      });

      it('answers each offer once, whichever of its countries are in the set', async () => {
        expect(await seen(['TH', 'VN'])).toEqual(
          sorted([1, 2, 3, 4, 5, 7].map(offerId)),
        );
      });

      it('reads the first and the last country of the set', async () => {
        const both = await seen(['VN', 'TH']);
        expect(both).toContain(offerId(1));
        expect(both).toContain(offerId(2));
      });

      it('answers the exact set for one country', async () => {
        expect(await seen(['TH'])).toEqual(
          sorted([1, 3, 4, 5, 7].map(offerId)),
        );
      });

      it('sees no offer for an empty set', async () => {
        expect(await seen([])).toEqual([]);
      });

      it("sees every offer for 'all', each once, whatever it lists", async () => {
        expect(sorted(await h.port().findOfferIdsInCountrySet('all'))).toEqual(
          sorted([1, 2, 3, 4, 5, 6, 7].map(offerId)),
        );
      });

      it('answers hex strings, not ids', async () => {
        const answered = await h.port().findOfferIdsInCountrySet(['TH']);
        expect(answered.every((id) => /^[a-f0-9]{24}$/i.test(id))).toBe(true);
        expect(answered.every((id) => typeof id === 'string')).toBe(true);
      });
    });

    describe('listCoupons and countCoupons', () => {
      const q = (extra: Partial<CouponListQuery> = {}): CouponListQuery => ({
        ...extra,
      });

      /** What the list holds and what the count says, for one query. */
      const listed = async (query: CouponListQuery) => {
        const rows = await h.port().listCoupons(query, FAR);
        const count = await h.port().countCoupons(query);
        return { rows, count, ids: sorted(ids(rows)) };
      };

      describe('the archive mark', () => {
        beforeEach(async () => {
          await h.insertOffers([offer(1)]);
          await h.insertCoupons([
            coupon(1, offerId(1)),
            coupon(2, offerId(1), { archived_at: minute(50) }),
            coupon(3, offerId(1), { archived_at: null }),
            coupon(4, offerId(1)),
          ]);
        });

        it('lists the coupons that are not archived, and counts the same', async () => {
          const found = await listed(q());

          expect(found.ids).toEqual(idsOf(1, 4));
          expect(found.count).toBe(2);
        });

        it('leaves out an archived coupon', async () => {
          expect((await listed(q())).ids).not.toContain(couponId(2));
        });

        it('leaves out a coupon whose archive mark is stored as null', async () => {
          expect((await listed(q())).ids).not.toContain(couponId(3));
        });
      });

      describe('the offers of the scope', () => {
        beforeEach(async () => {
          await h.insertOffers([offer(1), offer(2), offer(3)]);
          await h.insertCoupons([
            coupon(1, offerId(1)),
            coupon(2, offerId(2)),
            coupon(3, offerId(3)),
            coupon(4, offerId(1)),
            coupon(5, null),
            coupon(6, undefined),
          ]);
        });

        it('lists only the coupons of the offers named, and counts the same', async () => {
          const found = await listed(q({ offerIds: [offerId(1), offerId(3)] }));

          expect(found.ids).toEqual(idsOf(1, 3, 4));
          expect(found.count).toBe(3);
        });

        it('leaves out the coupon of an offer that is not named', async () => {
          const found = await listed(q({ offerIds: [offerId(1), offerId(3)] }));

          expect(found.ids).not.toContain(couponId(2));
        });

        it('reads the first and the last offer named', async () => {
          const first = await listed(q({ offerIds: [offerId(1), offerId(2)] }));
          const last = await listed(q({ offerIds: [offerId(2), offerId(3)] }));

          expect(first.ids).toContain(couponId(1));
          expect(last.ids).toContain(couponId(3));
          expect(first.ids).toContain(couponId(2));
          expect(last.ids).toContain(couponId(2));
        });

        it('leaves out a coupon that names no offer, or null, when offers are named', async () => {
          const found = await listed(q({ offerIds: [offerId(1)] }));

          expect(found.ids).toEqual(idsOf(1, 4));
        });

        it('holds no coupon for an empty list of offers', async () => {
          const found = await listed(q({ offerIds: [] }));

          expect(found.rows).toEqual([]);
          expect(found.count).toBe(0);
        });

        it('lists every coupon, those naming no offer included, when no offers are named', async () => {
          const found = await listed(q());

          expect(found.ids).toEqual(idsOf(1, 2, 3, 4, 5, 6));
          expect(found.count).toBe(6);
        });
      });

      describe('the search', () => {
        beforeEach(async () => {
          await h.insertOffers([offer(1)]);
          await h.insertCoupons([
            coupon(1, offerId(1), { name: 'Alpha deal', code: 'ZZ1' }),
            coupon(2, offerId(1), { name: 'Plain', code: 'ALPHA2' }),
            coupon(3, offerId(1), { name: 'Neither', code: 'ZZ3' }),
            coupon(4, offerId(1), { name: 'Save [new] now', code: 'ZZ4' }),
            coupon(5, offerId(1), { name: 'Dot', code: 'D.5' }),
            coupon(6, offerId(1), { name: 'Dot too', code: 'DX5' }),
            coupon(7, offerId(1), { name: 'Star .* here', code: 'ZZ7' }),
            coupon(8, offerId(1), { name: 'Open ( bracket', code: 'ZZ8' }),
            coupon(9, offerId(1), { name: 'Padded  ', code: 'ZZ9' }),
          ]);
        });

        it('finds a coupon through its name alone, and counts the same', async () => {
          const found = await listed(q({ search: 'deal' }));

          expect(found.ids).toEqual(idsOf(1));
          expect(found.count).toBe(1);
        });

        it('finds a coupon through its code alone', async () => {
          expect((await listed(q({ search: 'ZZ3' }))).ids).toEqual(idsOf(3));
          expect((await listed(q({ search: 'alpha2' }))).ids).toEqual(idsOf(2));
        });

        it('finds a coupon through either field, name or code', async () => {
          const found = await listed(q({ search: 'alpha' }));

          expect(found.ids).toEqual(idsOf(1, 2));
          expect(found.count).toBe(2);
        });

        it('leaves out a coupon that matches through neither field', async () => {
          expect((await listed(q({ search: 'alpha' }))).ids).not.toContain(
            couponId(3),
          );
        });

        it('ignores the case of the text, in the name and in the code', async () => {
          expect((await listed(q({ search: 'ALPHA DEAL' }))).ids).toEqual(
            idsOf(1),
          );
          expect((await listed(q({ search: 'alpha2' }))).ids).toEqual(idsOf(2));
        });

        it('matches inside the name or the code, not only the whole value', async () => {
          expect((await listed(q({ search: 'lph' }))).ids).toEqual(idsOf(1, 2));
          expect((await listed(q({ search: 'ain' }))).ids).toEqual(idsOf(2));
        });

        it('reads regex characters as text: brackets', async () => {
          const found = await listed(q({ search: '[new]' }));

          expect(found.ids).toEqual(idsOf(4));
          expect(found.count).toBe(1);
        });

        it('does not let a dot stand for any character', async () => {
          expect((await listed(q({ search: 'D.5' }))).ids).toEqual(idsOf(5));
        });

        it('reads a star after a dot as two characters', async () => {
          expect((await listed(q({ search: '.*' }))).ids).toEqual(idsOf(7));
        });

        it('reads an open bracket without failing', async () => {
          expect((await listed(q({ search: '(' }))).ids).toEqual(idsOf(8));
        });

        it('does not trim the text: a trailing space is part of it', async () => {
          expect((await listed(q({ search: 'Padded  ' }))).ids).toEqual(
            idsOf(9),
          );
          expect((await listed(q({ search: 'Plain  ' }))).ids).toEqual([]);
        });

        it('lists every coupon when there is no search', async () => {
          const found = await listed(q());

          expect(found.ids).toEqual(idsOf(1, 2, 3, 4, 5, 6, 7, 8, 9));
        });
      });

      describe('the offer, the scope and the search together', () => {
        it('keeps every condition: archived, offer and search', async () => {
          await h.insertOffers([offer(1), offer(2)]);
          await h.insertCoupons([
            coupon(1, offerId(1), { name: 'Match one' }),
            coupon(2, offerId(2), { name: 'Match two' }),
            coupon(3, offerId(1), { name: 'Other' }),
            coupon(4, offerId(1), {
              name: 'Match four',
              archived_at: minute(9),
            }),
          ]);

          const found = await listed(
            q({ offerIds: [offerId(1)], search: 'match' }),
          );

          expect(found.ids).toEqual(idsOf(1));
          expect(found.count).toBe(1);
        });
      });

      describe('the page', () => {
        beforeEach(async () => {
          await h.insertOffers([offer(1)]);
          await h.insertCoupons(
            [1, 2, 3, 4, 5].map((n) => coupon(n, offerId(1))),
          );
        });

        it('pages by skip and limit: five coupons in pages of two, one more than a page holds', async () => {
          const pages = [
            await h.port().listCoupons(q(), { skip: 0, limit: 2 }),
            await h.port().listCoupons(q(), { skip: 2, limit: 2 }),
            await h.port().listCoupons(q(), { skip: 4, limit: 2 }),
          ];

          expect(pages.map((page) => page.length)).toEqual([2, 2, 1]);
          expect(sorted(pages.flatMap(ids))).toEqual(idsOf(1, 2, 3, 4, 5));
          expect(await h.port().countCoupons(q())).toBe(5);
        });

        it('answers an empty page past the last coupon, and the count is still five', async () => {
          expect(
            await h.port().listCoupons(q(), { skip: 9, limit: 2 }),
          ).toEqual([]);
          expect(await h.port().countCoupons(q())).toBe(5);
        });

        it('holds every coupon for a limit of 0, as a store reads it', async () => {
          const rows = await h.port().listCoupons(q(), { skip: 0, limit: 0 });

          expect(sorted(ids(rows))).toEqual(idsOf(1, 2, 3, 4, 5));
        });

        it('skips from the start of the list', async () => {
          const whole = ids(await h.port().listCoupons(q(), FAR));
          const rest = ids(
            await h.port().listCoupons(q(), { skip: 3, limit: 9 }),
          );

          expect(rest).toEqual(whole.slice(3));
        });
      });

      describe('the offer beside each coupon', () => {
        it('shows the offer in offer_id with its id and name only', async () => {
          await h.insertOffers([offer(1)]);
          await h.insertCoupons([coupon(1, offerId(1))]);

          const [row] = await h.port().listCoupons(q(), FAR);

          expect(row.offer_id).toEqual({
            _id: offerId(1),
            offer_name: 'Shop 1',
          });
          expectExactPortRow(row.offer_id, ['_id', 'offer_name']);
        });

        it('names each coupon by its own offer', async () => {
          await h.insertOffers([offer(1), offer(2), offer(3)]);
          await h.insertCoupons([
            coupon(1, offerId(2)),
            coupon(2, offerId(1)),
            coupon(3, offerId(3)),
            coupon(4, offerId(2)),
          ]);

          const rows = await h.port().listCoupons(q(), FAR);

          expect(
            Object.fromEntries(
              rows.map((row) => [row._id, row.offer_id?.offer_name]),
            ),
          ).toEqual({
            [couponId(1)]: 'Shop 2',
            [couponId(2)]: 'Shop 1',
            [couponId(3)]: 'Shop 3',
            [couponId(4)]: 'Shop 2',
          });
        });

        it('shows null for an offer that is not stored, null for a stored null, and no offer_id for a coupon that stores none', async () => {
          await h.insertOffers([offer(1)]);
          await h.insertCoupons([
            coupon(1, offerId(1)),
            coupon(2, offerId(2)),
            coupon(3, null),
            coupon(4, undefined),
          ]);

          const rows = await h.port().listCoupons(q(), FAR);
          const by = Object.fromEntries(rows.map((row) => [row._id, row]));

          expect(by[couponId(1)].offer_id).toEqual({
            _id: offerId(1),
            offer_name: 'Shop 1',
          });
          expect(by[couponId(2)]).toHaveProperty('offer_id', null);
          expect(by[couponId(3)]).toHaveProperty('offer_id', null);
          expect(by[couponId(4)]).not.toHaveProperty('offer_id');
        });

        it('leaves the offer name out of the offer when the offer stores none', async () => {
          const nameless = offer(1);
          delete nameless.offer_name;
          await h.insertOffers([nameless]);
          await h.insertCoupons([coupon(1, offerId(1))]);

          const [row] = await h.port().listCoupons(q(), FAR);

          expectExactPortRow(row.offer_id, ['_id']);
        });
      });

      describe('the coupon rows', () => {
        it('answers plain rows with ids as hex, the stored fields and the dates as dates', async () => {
          await h.insertOffers([offer(1)]);
          await h.insertCoupons([coupon(1, offerId(1))]);

          const [row] = await h.port().listCoupons(q(), FAR);

          expectExactPortRow(row, [
            '_id',
            'name',
            'code',
            'code_enabled',
            'offer_id',
            'start_date',
            'end_date',
            'discount',
            'quantity',
            'quantity_used',
            'disabled',
            'createdAt',
            'updatedAt',
          ]);
          expect(row._id).toBe(couponId(1));
          expect(row.createdAt).toEqual(minute(1));
          expect(row.name).toBe('Coupon 1');
        });

        it('answers an empty list for no coupon, and reads no offer', async () => {
          expect(await h.port().listCoupons(q(), FAR)).toEqual([]);
          expect(await h.port().countCoupons(q())).toBe(0);
        });
      });
    });

    describe('findPublicCouponsOfOffer', () => {
      /** A coupon with every field the public reads take, and fields they never do. */
      const full = (n: number, offerHex: string, extra: Row = {}): Row =>
        coupon(n, offerHex, {
          description: 'A full coupon.',
          start_time: '09:00',
          end_time: '18:00',
          eligibility: 'New members',
          min_spend: '500',
          min_spend_currency: 'THB',
          max_cap: 100,
          max_cap_enabled: true,
          max_cap_currency: 'THB',
          discount_type: 'percent',
          discount_currency: 'THB',
          unlimited_amount_enabled: false,
          one_time_use_enabled: true,
          usage_per_user: 2,
          terms_and_conditions: 'No stacking.',
          link: 'https://example.com/never-public',
          archived_by_admin_id: 'admin-1',
          archived_by_admin_email: 'admin@example.com',
          internal_note: 'never public',
          ...extra,
        });

      it('answers the fields the public reads take and no other, with the offer in offer_id', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([full(1, offerId(1))]);

        const [row] = await h.port().findPublicCouponsOfOffer(offerId(1));

        expectExactPortRow(row, [...PUBLIC_COUPON_READ_FIELDS]);
        expect(row._id).toBe(couponId(1));
        expect(row.quantity_used).toBe(0);
        expect(row.disabled).toBe(false);
        expect(row.terms_and_conditions).toBe('No stacking.');
      });

      it('leaves out a field the coupon does not store, and fills no default', async () => {
        await h.insertOffers([offer(1)]);
        const bare = coupon(1, offerId(1));
        delete bare.quantity_used;
        delete bare.disabled;
        await h.insertCoupons([bare]);

        const [row] = await h.port().findPublicCouponsOfOffer(offerId(1));

        expect(row).not.toHaveProperty('quantity_used');
        expect(row).not.toHaveProperty('disabled');
        expect(row).not.toHaveProperty('createdAt');
      });

      it('shows the offer with the shop fields and no logo, link of another read, or other field', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([coupon(1, offerId(1))]);

        const [row] = await h.port().findPublicCouponsOfOffer(offerId(1));

        expectExactPortRow(row.offer_id, ['_id', ...SHOP_COUPON_OFFER_FIELDS]);
        expect(row.offer_id).toEqual({
          _id: offerId(1),
          offer_name: 'Shop 1',
          offer_name_display: 'Shop 1 shown',
          tracking_link: 'https://track.example/1',
          brand_id: h.idAt(901),
        });
      });

      it('leaves out the coupons of another offer', async () => {
        await h.insertOffers([offer(1), offer(2)]);
        await h.insertCoupons([
          coupon(1, offerId(1)),
          coupon(2, offerId(2)),
          coupon(3, null),
          coupon(4, undefined),
        ]);

        const rows = await h.port().findPublicCouponsOfOffer(offerId(1));

        expect(ids(rows)).toEqual([couponId(1)]);
      });

      it('leaves out an archived coupon, and one whose archive mark is stored as null', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([
          coupon(1, offerId(1)),
          coupon(2, offerId(1), { archived_at: minute(50) }),
          coupon(3, offerId(1), { archived_at: null }),
        ]);

        const rows = await h.port().findPublicCouponsOfOffer(offerId(1));

        expect(ids(rows)).toEqual([couponId(1)]);
      });

      it('answers the coupons soonest end date first', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([
          coupon(1, offerId(1), { end_date: '2026-12-31' }),
          coupon(2, offerId(1), { end_date: '2026-11-20' }),
          coupon(3, offerId(1), { end_date: '2026-12-01' }),
        ]);

        const rows = await h.port().findPublicCouponsOfOffer(offerId(1));

        expect(ids(rows)).toEqual([couponId(2), couponId(3), couponId(1)]);
      });

      it('answers the newest coupon first when two end the same day, and one that stores no createdAt last of them', async () => {
        await h.insertOffers([offer(1)]);
        const undated = coupon(4, offerId(1), { end_date: '2026-12-01' });
        delete undated.createdAt;
        await h.insertCoupons([
          coupon(1, offerId(1), { end_date: '2026-12-01' }),
          coupon(2, offerId(1), { end_date: '2026-12-01' }),
          undated,
          coupon(3, offerId(1), { end_date: '2026-12-01' }),
        ]);

        const rows = await h.port().findPublicCouponsOfOffer(offerId(1));

        expect(ids(rows)).toEqual([
          couponId(3),
          couponId(2),
          couponId(1),
          couponId(4),
        ]);
      });

      it('shows null for an offer that is not stored', async () => {
        await h.insertCoupons([coupon(1, offerId(5))]);

        const [row] = await h.port().findPublicCouponsOfOffer(offerId(5));

        expect(row).toHaveProperty('offer_id', null);
        expect(row._id).toBe(couponId(1));
      });

      it('answers an empty list for an offer with no coupon, and for an offer that is not stored', async () => {
        await h.insertOffers([offer(1)]);

        expect(await h.port().findPublicCouponsOfOffer(offerId(1))).toEqual([]);
        expect(await h.port().findPublicCouponsOfOffer(offerId(7))).toEqual([]);
      });

      it('answers plain rows', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([coupon(1, offerId(1)), coupon(2, offerId(1))]);

        expectPlainRow(await h.port().findPublicCouponsOfOffer(offerId(1)));
      });
    });

    describe('findPublicCoupons', () => {
      it('answers every coupon that is not archived, and none that is', async () => {
        await h.insertOffers([offer(1), offer(2)]);
        await h.insertCoupons([
          coupon(1, offerId(1)),
          coupon(2, offerId(2)),
          coupon(3, offerId(1), { archived_at: minute(50) }),
          coupon(4, offerId(2), { archived_at: null }),
        ]);

        const rows = await h.port().findPublicCoupons(50);

        expect(sorted(ids(rows))).toEqual(idsOf(1, 2));
      });

      it('shows the offer with the browse fields, the logo included', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([coupon(1, offerId(1))]);

        const [row] = await h.port().findPublicCoupons(50);

        expectExactPortRow(row.offer_id, [
          '_id',
          ...BROWSE_COUPON_OFFER_FIELDS,
        ]);
        expect(row.offer_id).toEqual({
          _id: offerId(1),
          offer_name: 'Shop 1',
          offer_name_display: 'Shop 1 shown',
          tracking_link: 'https://track.example/1',
          logo_circle: 'https://cdn.example/1.png',
          brand_id: h.idAt(901),
        });
      });

      it('answers the fields the public reads take and no other', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([
          coupon(1, offerId(1), {
            link: 'https://example.com/never-public',
            internal_note: 'never public',
            archived_by_admin_id: 'admin-1',
          }),
        ]);

        const [row] = await h.port().findPublicCoupons(50);

        expectExactPortRow(row, [
          '_id',
          'name',
          'code',
          'code_enabled',
          'offer_id',
          'start_date',
          'end_date',
          'discount',
          'quantity',
          'quantity_used',
          'disabled',
        ]);
      });

      it('answers the coupons soonest end date first, and the newest first on a tie', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([
          coupon(1, offerId(1), { end_date: '2026-12-31' }),
          coupon(2, offerId(1), { end_date: '2026-12-01' }),
          coupon(3, offerId(1), { end_date: '2026-12-01' }),
          coupon(4, offerId(1), { end_date: '2026-11-20' }),
        ]);

        const rows = await h.port().findPublicCoupons(50);

        expect(ids(rows)).toEqual([
          couponId(4),
          couponId(3),
          couponId(2),
          couponId(1),
        ]);
      });

      it('stops at the limit, in that order: five coupons, a limit of three and one more', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([
          coupon(1, offerId(1), { end_date: '2026-12-31' }),
          coupon(2, offerId(1), { end_date: '2026-12-05' }),
          coupon(3, offerId(1), { end_date: '2026-12-04' }),
          coupon(4, offerId(1), { end_date: '2026-12-03' }),
          coupon(5, offerId(1), { end_date: '2026-12-02' }),
        ]);

        const three = await h.port().findPublicCoupons(3);
        const four = await h.port().findPublicCoupons(4);

        expect(ids(three)).toEqual([couponId(5), couponId(4), couponId(3)]);
        expect(ids(four)).toHaveLength(4);
      });

      it('shows null for an offer that is not stored or stored null, and no offer_id for a coupon that stores none', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([
          coupon(1, offerId(1), { end_date: '2026-11-21' }),
          coupon(2, offerId(2), { end_date: '2026-11-22' }),
          coupon(3, null, { end_date: '2026-11-23' }),
          coupon(4, undefined, { end_date: '2026-11-24' }),
        ]);

        const rows = await h.port().findPublicCoupons(50);

        expect(rows[0].offer_id).toEqual(
          expect.objectContaining({ _id: offerId(1) }),
        );
        expect(rows[1]).toHaveProperty('offer_id', null);
        expect(rows[2]).toHaveProperty('offer_id', null);
        expect(rows[3]).not.toHaveProperty('offer_id');
      });

      it('names each coupon by its own offer', async () => {
        await h.insertOffers([offer(1), offer(2)]);
        await h.insertCoupons([
          coupon(1, offerId(2), { end_date: '2026-11-21' }),
          coupon(2, offerId(1), { end_date: '2026-11-22' }),
          coupon(3, offerId(2), { end_date: '2026-11-23' }),
        ]);

        const rows = await h.port().findPublicCoupons(50);

        expect(rows.map((row) => row.offer_id?.offer_name)).toEqual([
          'Shop 2',
          'Shop 1',
          'Shop 2',
        ]);
      });

      it('answers an empty list for no coupon', async () => {
        expect(await h.port().findPublicCoupons(50)).toEqual([]);
      });

      it('answers plain rows', async () => {
        await h.insertOffers([offer(1)]);
        await h.insertCoupons([coupon(1, offerId(1))]);

        expectPlainRow(await h.port().findPublicCoupons(50));
      });
    });

    describe('findLiveCouponsOfOffers', () => {
      beforeEach(async () => {
        await h.insertCoupons([
          coupon(1, offerId(1)),
          coupon(2, offerId(2)),
          coupon(3, offerId(3)),
          coupon(4, offerId(1), { archived_at: minute(50) }),
          coupon(5, offerId(2), { archived_at: null }),
          coupon(6, null),
          coupon(7, undefined),
        ]);
      });

      it('answers the coupons of the offers named, and no other', async () => {
        const rows = await h
          .port()
          .findLiveCouponsOfOffers([offerId(1), offerId(3)]);

        expect(sorted(ids(rows))).toEqual(idsOf(1, 3));
      });

      it('reads the first and the last offer named', async () => {
        const rows = await h
          .port()
          .findLiveCouponsOfOffers([offerId(1), offerId(2), offerId(3)]);

        expect(sorted(ids(rows))).toEqual(idsOf(1, 2, 3));
      });

      it('leaves out an archived coupon, and one whose archive mark is stored as null', async () => {
        const rows = await h
          .port()
          .findLiveCouponsOfOffers([offerId(1), offerId(2)]);

        expect(sorted(ids(rows))).toEqual(idsOf(1, 2));
      });

      it('answers each coupon whole, as stored, with its offer as an id and no default filled in', async () => {
        const bare = coupon(8, offerId(4));
        delete bare.quantity_used;
        await h.insertCoupons([bare]);

        const [row] = await h.port().findLiveCouponsOfOffers([offerId(4)]);

        expectExactPortRow(row, [
          '_id',
          'name',
          'code',
          'code_enabled',
          'offer_id',
          'start_date',
          'end_date',
          'discount',
          'quantity',
          'disabled',
          'createdAt',
          'updatedAt',
        ]);
        expect(row.offer_id).toBe(offerId(4));
      });

      it('answers nothing for an empty list of offers, and for an offer with no coupon', async () => {
        expect(await h.port().findLiveCouponsOfOffers([])).toEqual([]);
        expect(await h.port().findLiveCouponsOfOffers([offerId(9)])).toEqual(
          [],
        );
      });
    });

    describe('when the store fails', () => {
      it('throws for every read, never an empty answer', async () => {
        const broken = h.brokenPort();
        const calls: Array<() => unknown> = [
          () => broken.findOfferIdsInCountrySet(['TH']),
          () => broken.listCoupons({}, FAR),
          () => broken.countCoupons({}),
          () => broken.findPublicCouponsOfOffer(offerId(1)),
          () => broken.findPublicCoupons(50),
          () => broken.findLiveCouponsOfOffers([offerId(1)]),
        ];
        for (const call of calls) {
          const failure = await failureOf(call);
          expect(h.isStoreDownError(failure)).toBe(true);
        }
      });
    });
  });
}
