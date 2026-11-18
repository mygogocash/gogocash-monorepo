import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type {
  CouponActivityKind,
  CouponInsightsPort,
} from './coupon-insights.port';

/**
 * The contract every `CouponInsightsPort` adapter keeps (#6463 Part 14). The
 * MongoDB adapter runs it, and so does the same adapter over the in-memory
 * stand-in CI can run; a later store runs the same suite.
 *
 * Each condition of a read or a write is named by a row that matches every
 * other condition and differs in that one alone: another coupon's fact of the
 * same kind, the same coupon's fact of another kind, a row under another dedupe
 * key, another coupon left as it was by a write. A page is named by one more row
 * than it holds. The page's sort has two keys and the fixture's ids rise
 * against the times, so a sort on the id alone, on the time alone, or in the
 * other direction of either, fails. A store failure is a thrown error, never an
 * empty answer and never `{ recorded: false }`.
 */

type Row = Record<string, unknown>;

export interface CouponInsightsContractHarness {
  port(): CouponInsightsPort;
  /** Empties the coupons, the activities and the offers. */
  reset(): Promise<void>;
  /**
   * Stores rows outside the port. `_id`, `offer_id` and `coupon_id` are 24-hex
   * strings, stored as the store keeps ids. A coupon may leave `offer_id` out,
   * or give `null`.
   */
  insertCoupons(rows: Row[]): Promise<void>;
  insertOffers(rows: Row[]): Promise<void>;
  insertActivities(rows: Row[]): Promise<void>;
  /** Every stored activity, as stored, ids as hex strings, in no promised order. */
  storedActivities(): Promise<Row[]>;
  /** One stored coupon as stored, ids as hex strings, or `null`. */
  storedCoupon(id: string): Promise<Row | null>;
  /** 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every call. */
  brokenPort(): CouponInsightsPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

/** What a call fails with, whether it throws at the call or rejects. */
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
    return undefined;
  } catch (error) {
    return error;
  }
}

const minute = (n: number) => new Date(Date.UTC(2026, 10, 15) + n * 60_000);

/** A row without the keys whose value is `undefined`: a store keeps those as null. */
const strip = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** The keys a stored fact holds besides the ones a store adds by itself. */
const STORE_KEYS = new Set(['_id', 'created_at', 'updated_at', '__v']);
const factKeys = (row: Row) =>
  Object.keys(row)
    .filter((key) => !STORE_KEYS.has(key))
    .sort();

export function describeCouponInsightsPortContract(
  name: string,
  harness: () => CouponInsightsContractHarness,
): void {
  describe(`CouponInsightsPort contract: ${name}`, () => {
    let h: CouponInsightsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const offerId = (n: number) => h.idAt(10 + n);
    const couponId = (n: number) => h.idAt(100 + n);
    const activityId = (n: number) => h.idAt(1000 + n);

    /** A stored offer: the fields a read takes, and fields no read takes. */
    const offer = (n: number, extra: Row = {}): Row =>
      strip({
        _id: offerId(n),
        offer_name: `Shop ${n}`,
        offer_name_display: `Shop ${n} shown`,
        countries_iso: ['TH'],
        countries: 'Thailand',
        tracking_link: `https://track.example/${n}`,
        logo_circle: `https://cdn.example/${n}.png`,
        brand_id: h.idAt(900 + n),
        ...extra,
      });

    /** A stored coupon. `undefined` for `offerRef` leaves `offer_id` out. */
    const coupon = (
      n: number,
      offerRef: string | null | undefined,
      extra: Row = {},
    ): Row =>
      strip({
        _id: couponId(n),
        name: `Coupon ${n}`,
        code: `CODE${n}`,
        discount: 10 + n,
        quantity_used: 0,
        quantity: 50,
        disabled: false,
        description: `Coupon ${n} text`,
        ...(offerRef === undefined ? {} : { offer_id: offerRef }),
        ...extra,
      });

    /** A stored fact. `at` is minutes after the base time. */
    const activity = (
      n: number,
      couponN: number,
      kind: CouponActivityKind,
      at: number,
      extra: Row = {},
    ): Row =>
      strip({
        _id: activityId(n),
        coupon_id: couponId(couponN),
        dedupe_key: `${couponId(couponN)}:${kind}:fact-${n}`,
        event_type: kind,
        occurred_at: minute(at),
        ...(kind === 'redemption'
          ? { reference_id: `ref-${n}`, recorded_by_admin_id: 'admin-1' }
          : {}),
        ...extra,
      });

    const quantityUsedOf = async (n: number) =>
      (await h.storedCoupon(couponId(n)))?.quantity_used;
    const withoutStamp = (row: Row | null): Row => {
      const { updatedAt: _stamp, ...rest } = row ?? {};
      return rest;
    };

    describe('couponExists', () => {
      beforeEach(async () => {
        await h.insertCoupons([coupon(1, undefined), coupon(2, undefined)]);
      });

      it('is true for a stored coupon', async () => {
        expect(await h.port().couponExists(couponId(1))).toBe(true);
        expect(await h.port().couponExists(couponId(2))).toBe(true);
      });

      it('is false for a coupon that is not stored, whatever else is stored', async () => {
        expect(await h.port().couponExists(couponId(3))).toBe(false);
      });

      it('is true for a coupon that carries an archive mark', async () => {
        await h.insertCoupons([
          coupon(4, undefined, { archived_at: minute(1) }),
        ]);
        expect(await h.port().couponExists(couponId(4))).toBe(true);
      });
    });

    describe('findCouponOfferScope', () => {
      beforeEach(async () => {
        await h.insertOffers([
          offer(1),
          offer(2, { countries_iso: ['VN'], countries: 'Vietnam' }),
        ]);
        await h.insertCoupons([
          coupon(1, offerId(1)),
          coupon(2, offerId(2)),
          coupon(3, offerId(9)),
          coupon(4, null),
          coupon(5, undefined),
        ]);
      });

      it("answers the coupon with its offer's id and country fields, and nothing else of either", async () => {
        const row = await h.port().findCouponOfferScope(couponId(1));

        expectExactPortRow(row, ['_id', 'offer_id']);
        expectExactPortRow(row?.offer_id, [
          '_id',
          'countries',
          'countries_iso',
        ]);
        expect(row).toEqual({
          _id: couponId(1),
          offer_id: {
            _id: offerId(1),
            countries_iso: ['TH'],
            countries: 'Thailand',
          },
        });
      });

      it("joins the coupon's own offer, not another stored offer", async () => {
        expect(await h.port().findCouponOfferScope(couponId(2))).toEqual({
          _id: couponId(2),
          offer_id: {
            _id: offerId(2),
            countries_iso: ['VN'],
            countries: 'Vietnam',
          },
        });
      });

      it('answers null for a coupon that is not stored', async () => {
        expect(await h.port().findCouponOfferScope(couponId(8))).toBeNull();
      });

      it('answers offer_id null for a coupon whose offer is not stored', async () => {
        expect(await h.port().findCouponOfferScope(couponId(3))).toEqual({
          _id: couponId(3),
          offer_id: null,
        });
      });

      it('answers offer_id null for a coupon that stores null', async () => {
        expect(await h.port().findCouponOfferScope(couponId(4))).toEqual({
          _id: couponId(4),
          offer_id: null,
        });
      });

      it('leaves offer_id out for a coupon that stores none', async () => {
        const row = await h.port().findCouponOfferScope(couponId(5));

        expectExactPortRow(row, ['_id']);
        expect(row).toEqual({ _id: couponId(5) });
      });

      it('leaves out a country field the offer does not store', async () => {
        await h.insertOffers([offer(6, { countries: undefined })]);
        await h.insertCoupons([coupon(6, offerId(6))]);

        const row = await h.port().findCouponOfferScope(couponId(6));

        expectExactPortRow(row?.offer_id, ['_id', 'countries_iso']);
      });
    });

    describe('findCouponForInsights', () => {
      beforeEach(async () => {
        await h.insertOffers([
          offer(1),
          offer(2, { offer_name: 'Other shop', countries_iso: ['VN'] }),
        ]);
        await h.insertCoupons([
          coupon(1, offerId(1), { quantity_used: 4 }),
          coupon(2, offerId(2)),
          coupon(3, offerId(9)),
          coupon(4, null),
          coupon(5, undefined),
        ]);
      });

      it('answers only the coupon fields the page shows, each as stored, and its offer with the name and country fields', async () => {
        const row = await h.port().findCouponForInsights(couponId(1));

        expectExactPortRow(row, [
          '_id',
          'code',
          'discount',
          'name',
          'offer_id',
          'quantity_used',
        ]);
        expectExactPortRow(row?.offer_id, [
          '_id',
          'countries',
          'countries_iso',
          'offer_name',
          'offer_name_display',
        ]);
        expect(row).toEqual({
          _id: couponId(1),
          name: 'Coupon 1',
          code: 'CODE1',
          discount: 11,
          quantity_used: 4,
          offer_id: {
            _id: offerId(1),
            offer_name: 'Shop 1',
            offer_name_display: 'Shop 1 shown',
            countries_iso: ['TH'],
            countries: 'Thailand',
          },
        });
      });

      it("joins the coupon's own offer, not another stored offer", async () => {
        const row = await h.port().findCouponForInsights(couponId(2));

        expect(row?.offer_id).toMatchObject({
          _id: offerId(2),
          offer_name: 'Other shop',
          countries_iso: ['VN'],
        });
      });

      it('leaves out a coupon field the coupon does not store', async () => {
        await h.insertCoupons([
          coupon(6, offerId(1), { code: undefined, discount: undefined }),
        ]);

        const row = await h.port().findCouponForInsights(couponId(6));

        expectExactPortRow(row, ['_id', 'name', 'offer_id', 'quantity_used']);
      });

      it('leaves out an offer field the offer does not store', async () => {
        await h.insertOffers([
          offer(7, { offer_name_display: undefined, countries: undefined }),
        ]);
        await h.insertCoupons([coupon(7, offerId(7))]);

        const row = await h.port().findCouponForInsights(couponId(7));

        expectExactPortRow(row?.offer_id, [
          '_id',
          'countries_iso',
          'offer_name',
        ]);
      });

      it('answers null for a coupon that is not stored', async () => {
        expect(await h.port().findCouponForInsights(couponId(8))).toBeNull();
      });

      it('answers offer_id null for a coupon whose offer is not stored', async () => {
        expect(
          (await h.port().findCouponForInsights(couponId(3)))?.offer_id,
        ).toBeNull();
      });

      it('answers offer_id null for a coupon that stores null', async () => {
        expect(
          (await h.port().findCouponForInsights(couponId(4)))?.offer_id,
        ).toBeNull();
      });

      it('leaves offer_id out for a coupon that stores none', async () => {
        const row = await h.port().findCouponForInsights(couponId(5));

        expect(row).not.toHaveProperty('offer_id');
        expect(row?._id).toBe(couponId(5));
      });
    });

    describe('recordEngagementOnce', () => {
      const view = (key = 'fact-view', extra: Row = {}) => ({
        couponId: couponId(1),
        dedupeKey: `${couponId(1)}:view:${key}`,
        eventType: 'view' as const,
        occurredAt: minute(5),
        ...extra,
      });

      it('stores a view and answers recorded true', async () => {
        await expect(h.port().recordEngagementOnce(view())).resolves.toEqual({
          recorded: true,
        });

        const rows = await h.storedActivities();
        expect(rows).toHaveLength(1);
        expect(factKeys(rows[0])).toEqual([
          'coupon_id',
          'dedupe_key',
          'event_type',
          'occurred_at',
        ]);
        expect(rows[0]).toMatchObject({
          coupon_id: couponId(1),
          dedupe_key: `${couponId(1)}:view:fact-view`,
          event_type: 'view',
          occurred_at: minute(5),
        });
      });

      it('stores a copy under its own type', async () => {
        await h.port().recordEngagementOnce({
          ...view('fact-copy'),
          eventType: 'copy',
        });

        expect((await h.storedActivities())[0]).toMatchObject({
          event_type: 'copy',
        });
      });

      it('answers recorded false for a stored key and leaves the stored row as it was', async () => {
        await h.port().recordEngagementOnce(view());

        await expect(
          h.port().recordEngagementOnce({
            ...view(),
            eventType: 'copy',
            occurredAt: minute(9),
          }),
        ).resolves.toEqual({ recorded: false });

        const rows = await h.storedActivities();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          event_type: 'view',
          occurred_at: minute(5),
        });
      });

      it('is not stopped by a stored row of the same coupon and kind under another key', async () => {
        await h.insertActivities([activity(1, 1, 'view', 1)]);

        await expect(h.port().recordEngagementOnce(view())).resolves.toEqual({
          recorded: true,
        });
        expect(await h.storedActivities()).toHaveLength(2);
      });

      it('is not stopped by a stored row of another coupon under the same event id', async () => {
        await h.insertActivities([
          activity(1, 2, 'view', 1, {
            dedupe_key: `${couponId(2)}:view:fact-view`,
          }),
        ]);

        await expect(h.port().recordEngagementOnce(view())).resolves.toEqual({
          recorded: true,
        });
        expect(await h.storedActivities()).toHaveLength(2);
      });

      it('two calls at once with one key store one row, and one of them answers true', async () => {
        const answers = await Promise.all([
          h.port().recordEngagementOnce(view()),
          h.port().recordEngagementOnce(view()),
        ]);

        expect(answers.map((answer) => answer.recorded).sort()).toEqual([
          false,
          true,
        ]);
        expect(await h.storedActivities()).toHaveLength(1);
      });

      it('two calls at once with two keys store two rows and both answer true', async () => {
        const answers = await Promise.all([
          h.port().recordEngagementOnce(view('fact-a')),
          h.port().recordEngagementOnce(view('fact-b')),
        ]);

        expect(answers).toEqual([{ recorded: true }, { recorded: true }]);
        expect(await h.storedActivities()).toHaveLength(2);
      });
    });

    describe('recordRedemptionOnce', () => {
      const redemption = (key = 'ref-1', extra: Row = {}) => ({
        couponId: couponId(1),
        dedupeKey: `${couponId(1)}:redemption:${key}`,
        occurredAt: minute(5),
        referenceId: key,
        recordedByAdminId: 'admin-1',
        recordedByAdminEmail: 'operator@example.test',
        userEmail: 'member@example.test',
        userId: 'customer-1',
        ...extra,
      });

      it('stores a redemption with every field it was given and answers recorded true', async () => {
        await expect(
          h.port().recordRedemptionOnce(redemption()),
        ).resolves.toEqual({ recorded: true });

        const rows = await h.storedActivities();
        expect(rows).toHaveLength(1);
        expect(factKeys(rows[0])).toEqual([
          'coupon_id',
          'dedupe_key',
          'event_type',
          'occurred_at',
          'recorded_by_admin_email',
          'recorded_by_admin_id',
          'reference_id',
          'user_email',
          'user_id',
        ]);
        expect(rows[0]).toMatchObject({
          coupon_id: couponId(1),
          dedupe_key: `${couponId(1)}:redemption:ref-1`,
          event_type: 'redemption',
          occurred_at: minute(5),
          recorded_by_admin_email: 'operator@example.test',
          recorded_by_admin_id: 'admin-1',
          reference_id: 'ref-1',
          user_email: 'member@example.test',
          user_id: 'customer-1',
        });
      });

      it('stores no field it was not given', async () => {
        await h.port().recordRedemptionOnce(
          redemption('ref-1', {
            recordedByAdminEmail: undefined,
            userEmail: undefined,
            userId: undefined,
          }),
        );

        expect(factKeys((await h.storedActivities())[0])).toEqual([
          'coupon_id',
          'dedupe_key',
          'event_type',
          'occurred_at',
          'recorded_by_admin_id',
          'reference_id',
        ]);
      });

      it('answers recorded false for a stored key and leaves the stored row as it was, whatever the repeat carries', async () => {
        await h.port().recordRedemptionOnce(redemption());

        await expect(
          h.port().recordRedemptionOnce(
            redemption('ref-1', {
              occurredAt: minute(9),
              recordedByAdminId: 'admin-2',
              userEmail: 'other@example.test',
            }),
          ),
        ).resolves.toEqual({ recorded: false });

        const rows = await h.storedActivities();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          occurred_at: minute(5),
          recorded_by_admin_id: 'admin-1',
          user_email: 'member@example.test',
        });
      });

      it('is not stopped by a stored redemption of the same coupon under another key', async () => {
        await h.insertActivities([activity(1, 1, 'redemption', 1)]);

        await expect(
          h.port().recordRedemptionOnce(redemption()),
        ).resolves.toEqual({ recorded: true });
        expect(await h.storedActivities()).toHaveLength(2);
      });

      it('is not stopped by a stored redemption of another coupon under the same reference', async () => {
        await h.insertActivities([
          activity(1, 2, 'redemption', 1, {
            dedupe_key: `${couponId(2)}:redemption:ref-1`,
            reference_id: 'ref-1',
          }),
        ]);

        await expect(
          h.port().recordRedemptionOnce(redemption()),
        ).resolves.toEqual({ recorded: true });
        expect(await h.storedActivities()).toHaveLength(2);
      });

      it('two calls at once with one key store one row, and one of them answers true', async () => {
        const answers = await Promise.all([
          h.port().recordRedemptionOnce(redemption()),
          h.port().recordRedemptionOnce(redemption()),
        ]);

        expect(answers.map((answer) => answer.recorded).sort()).toEqual([
          false,
          true,
        ]);
        expect(await h.storedActivities()).toHaveLength(1);
      });
    });

    describe('countActivities', () => {
      /** Coupon 1: 3 views, 2 copies, 4 redemptions. Coupon 2: 5, 6 and 7. */
      beforeEach(async () => {
        const rows: Row[] = [];
        let n = 0;
        const add = (
          couponN: number,
          kind: CouponActivityKind,
          count: number,
        ) => {
          for (let i = 0; i < count; i++) {
            n += 1;
            rows.push(activity(n, couponN, kind, n));
          }
        };
        add(1, 'view', 3);
        add(1, 'copy', 2);
        add(1, 'redemption', 4);
        add(2, 'view', 5);
        add(2, 'copy', 6);
        add(2, 'redemption', 7);
        await h.insertActivities(rows);
      });

      it.each([
        ['view', 3],
        ['copy', 2],
        ['redemption', 4],
      ] as const)(
        'counts the %s facts of the coupon and no other kind',
        async (kind, expected) => {
          expect(await h.port().countActivities(couponId(1), kind)).toBe(
            expected,
          );
        },
      );

      it.each([
        ['view', 5],
        ['copy', 6],
        ['redemption', 7],
      ] as const)(
        'counts the %s facts of another coupon for that coupon only',
        async (kind, expected) => {
          expect(await h.port().countActivities(couponId(2), kind)).toBe(
            expected,
          );
        },
      );

      it.each(['view', 'copy', 'redemption'] as const)(
        'counts 0 %s facts for a coupon with none',
        async (kind) => {
          expect(await h.port().countActivities(couponId(3), kind)).toBe(0);
        },
      );
    });

    describe('listRedemptions', () => {
      /**
       * Coupon 1's redemptions, with the ids rising AGAINST the times and the
       * ties stored lower id first, so only the two-key sort (newest first,
       * then the higher id first) returns the order below:
       *
       *   id 2 at 30 | id 5 at 20, id 4 at 20 | id 3 at 10, id 1 at 10
       *
       * Decoys: the coupon's own views and copies, newer than all of them, and
       * another coupon's redemption, the newest of all.
       */
      const ORDER = [2, 5, 4, 3, 1];
      const redemption = (n: number, at: number) =>
        activity(n, 1, 'redemption', at);

      beforeEach(async () => {
        await h.insertActivities([
          redemption(2, 30),
          redemption(4, 20),
          redemption(5, 20),
          redemption(1, 10),
          redemption(3, 10),
          activity(6, 1, 'view', 100),
          activity(7, 1, 'copy', 200),
          activity(8, 2, 'redemption', 300),
        ]);
      });

      const idsOf = async (skip: number, limit: number) =>
        (await h.port().listRedemptions(couponId(1), { skip, limit })).map(
          (row) => row._id,
        );
      const asIds = (numbers: number[]) => numbers.map(activityId);

      it('lists the redemptions of the coupon newest first, then the higher id first', async () => {
        expect(await idsOf(0, 10)).toEqual(asIds(ORDER));
      });

      it('holds the first two on the first page, with a third left over', async () => {
        expect(await idsOf(0, 2)).toEqual(asIds([2, 5]));
      });

      it('holds the next two on the second page, with a fifth left over', async () => {
        expect(await idsOf(2, 2)).toEqual(asIds([4, 3]));
      });

      it('holds the one left on the last page', async () => {
        expect(await idsOf(4, 2)).toEqual(asIds([1]));
      });

      it('answers [] for a page past the last', async () => {
        expect(await idsOf(5, 2)).toEqual([]);
        expect(await idsOf(50, 2)).toEqual([]);
      });

      it('holds exactly the limit when one more row exists', async () => {
        expect(await idsOf(0, 4)).toEqual(asIds([2, 5, 4, 3]));
        expect(await idsOf(0, 1)).toEqual(asIds([2]));
      });

      it('answers the rows whole, as stored, with ids as hex strings', async () => {
        const rows = await h
          .port()
          .listRedemptions(couponId(1), { skip: 0, limit: 1 });

        expectExactPortRow(rows[0], Object.keys(redemption(2, 30)));
        expect(rows[0]).toEqual(redemption(2, 30));
      });

      it('answers [] for a coupon with no redemption, whatever others hold', async () => {
        expect(
          await h.port().listRedemptions(couponId(3), { skip: 0, limit: 10 }),
        ).toEqual([]);
      });
    });

    describe('raiseQuantityUsed', () => {
      beforeEach(async () => {
        await h.insertCoupons([
          coupon(1, undefined, { quantity_used: 2 }),
          coupon(2, undefined, { quantity_used: 1 }),
        ]);
      });

      it('raises a stored count that is below', async () => {
        await h.port().raiseQuantityUsed(couponId(1), 5);

        expect(await quantityUsedOf(1)).toBe(5);
      });

      it('keeps a stored count that is above', async () => {
        await h.insertCoupons([coupon(3, undefined, { quantity_used: 9 })]);

        await h.port().raiseQuantityUsed(couponId(3), 5);

        expect(await quantityUsedOf(3)).toBe(9);
      });

      it('keeps a stored count that is equal', async () => {
        await h.port().raiseQuantityUsed(couponId(1), 2);

        expect(await quantityUsedOf(1)).toBe(2);
      });

      it('counts a stored null as 0', async () => {
        await h.insertCoupons([coupon(4, undefined, { quantity_used: null })]);

        await h.port().raiseQuantityUsed(couponId(4), 3);

        expect(await quantityUsedOf(4)).toBe(3);
      });

      it('leaves the other coupons as they were, whichever of two is raised', async () => {
        const first = await h.storedCoupon(couponId(1));
        const second = await h.storedCoupon(couponId(2));

        await h.port().raiseQuantityUsed(couponId(2), 5);
        expect(await h.storedCoupon(couponId(1))).toEqual(first);
        expect(await quantityUsedOf(2)).toBe(5);

        await h.port().raiseQuantityUsed(couponId(1), 7);
        expect(await quantityUsedOf(1)).toBe(7);
        // A store may stamp the time it changed a row, so the stamp is not compared.
        expect(withoutStamp(await h.storedCoupon(couponId(2)))).toEqual({
          ...withoutStamp(second),
          quantity_used: 5,
        });
      });

      it('creates no coupon when the coupon is not stored, and does not fail', async () => {
        await expect(
          h.port().raiseQuantityUsed(couponId(8), 5),
        ).resolves.toBeUndefined();

        expect(await h.storedCoupon(couponId(8))).toBeNull();
      });
    });

    describe('a store that is down', () => {
      it.each([
        [
          'couponExists',
          (p: CouponInsightsPort, c: string) => p.couponExists(c),
        ],
        [
          'findCouponOfferScope',
          (p: CouponInsightsPort, c: string) => p.findCouponOfferScope(c),
        ],
        [
          'findCouponForInsights',
          (p: CouponInsightsPort, c: string) => p.findCouponForInsights(c),
        ],
        [
          'recordEngagementOnce',
          (p: CouponInsightsPort, c: string) =>
            p.recordEngagementOnce({
              couponId: c,
              dedupeKey: `${c}:view:fact-view`,
              eventType: 'view',
              occurredAt: minute(1),
            }),
        ],
        [
          'recordRedemptionOnce',
          (p: CouponInsightsPort, c: string) =>
            p.recordRedemptionOnce({
              couponId: c,
              dedupeKey: `${c}:redemption:ref-1`,
              occurredAt: minute(1),
              referenceId: 'ref-1',
              recordedByAdminId: 'admin-1',
            }),
        ],
        [
          'countActivities',
          (p: CouponInsightsPort, c: string) => p.countActivities(c, 'view'),
        ],
        [
          'listRedemptions',
          (p: CouponInsightsPort, c: string) =>
            p.listRedemptions(c, { skip: 0, limit: 10 }),
        ],
        [
          'raiseQuantityUsed',
          (p: CouponInsightsPort, c: string) => p.raiseQuantityUsed(c, 1),
        ],
      ] as const)(
        '%s fails, and answers neither an empty value nor a duplicate',
        async (_method, call) => {
          const error = await failureOf(() =>
            call(h.brokenPort(), couponId(1)),
          );

          expect(error).toBeDefined();
          expect(h.isStoreDownError(error)).toBe(true);
        },
      );
    });
  });
}

/**
 * Counts that legacy rows store in other shapes than a number (#5604): the
 * stored count is read as a number before it is compared. A store with a typed
 * column has no such rows, so this is its own suite and the shared contract
 * above does not hold it.
 */
export function describeCouponInsightsLegacyCountContract(
  name: string,
  harness: () => CouponInsightsContractHarness,
): void {
  describe(`CouponInsightsPort legacy counts: ${name}`, () => {
    let h: CouponInsightsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const id = (n: number) => h.idAt(100 + n);
    const seed = async (stored: unknown, field = true) =>
      h.insertCoupons([
        {
          _id: id(1),
          name: 'Legacy',
          ...(field ? { quantity_used: stored } : {}),
        },
      ]);
    const countAfter = async (atLeast: number) => {
      await h.port().raiseQuantityUsed(id(1), atLeast);
      return (await h.storedCoupon(id(1)))?.quantity_used;
    };

    it('reads a count of text as a number, so the fifth use ends at 5', async () => {
      await seed('3');
      expect(await countAfter(5)).toBe(5);
    });

    it('keeps a text count above the recorded uses, and stores it as a number', async () => {
      await seed('7');
      const stored = await countAfter(1);

      expect(stored).toBe(7);
      expect(typeof stored).toBe('number');
    });

    it('counts text that is not a number as 0', async () => {
      await seed('n/a');
      expect(await countAfter(2)).toBe(2);
    });

    it('counts a coupon that stores no count as 0', async () => {
      await seed(undefined, false);
      expect(await countAfter(1)).toBe(1);
    });

    it('raises a negative count to the recorded uses', async () => {
      await seed(-3);
      expect(await countAfter(1)).toBe(1);
    });

    it('keeps a count that has a fraction when it is above', async () => {
      await seed(2.5);
      expect(await countAfter(2)).toBe(2.5);
    });
  });
}
