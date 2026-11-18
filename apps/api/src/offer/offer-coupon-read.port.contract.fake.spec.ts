import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoOfferCouponReadAdapter } from './offer-coupon-read.mongo.adapter';
import {
  BROWSE_COUPON_OFFER_FIELDS,
  PUBLIC_COUPON_READ_FIELDS,
  SHOP_COUPON_OFFER_FIELDS,
} from './offer-coupon-read.port';
import { describeOfferCouponReadPortContract } from './offer-coupon-read.port.contract';
import {
  BROKEN_COUPON_STORE_MESSAGE,
  brokenCouponStores,
  fakeCouponStores,
} from './testing/fake-coupon-store';

/**
 * The coupon port contract on in-memory fakes (#6463 Part 13). CI runs this
 * file. `offer-coupon-read.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB and skips in CI.
 *
 * The real adapter runs over two models that have only the calls it sends (see
 * `testing/fake-coupon-store.ts`): an option added to a call is a missing
 * method and fails.
 */

const ID_FIELDS = ['_id', 'offer_id', 'brand_id'] as const;
const HEX_ID = /^[a-f0-9]{24}$/i;

/** A row as the store keeps it: a hex id is an ObjectId. */
function stored(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const field of ID_FIELDS) {
    const value = out[field];
    if (typeof value === 'string' && HEX_ID.test(value)) {
      out[field] = new Types.ObjectId(value);
    }
  }
  return out;
}

const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));
const minute = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 60_000);

describe('MongoOfferCouponReadAdapter on the fake stores (CI)', () => {
  const stores = fakeCouponStores();
  const adapter = () =>
    new MongoOfferCouponReadAdapter(
      stores.couponModel as never,
      stores.offerModel as never,
    );
  const brokenAdapter = () => {
    const broken = brokenCouponStores();
    return new MongoOfferCouponReadAdapter(
      broken.couponModel as never,
      broken.offerModel as never,
    );
  };

  describeOfferCouponReadPortContract('fake stores', () => ({
    port: adapter,
    reset: async () => stores.clear(),
    insertCoupons: async (rows) => stores.insertCoupons(rows.map(stored)),
    insertOffers: async (rows) => stores.insertOffers(rows.map(stored)),
    idAt,
    brokenPort: brokenAdapter,
    isStoreDownError: (error) =>
      error instanceof Error && error.message === BROKEN_COUPON_STORE_MESSAGE,
  }));

  describe('the queries the adapter sends', () => {
    beforeEach(() => stores.clear());

    const offer = (n: number, extra: Record<string, unknown> = {}) => ({
      _id: oid(n),
      offer_name: `Shop ${n}`,
      ...extra,
    });
    const coupon = (
      n: number,
      offerId: unknown,
      extra: Record<string, unknown> = {},
    ) => ({
      _id: oid(100 + n),
      name: `Coupon ${n}`,
      ...(offerId === undefined ? {} : { offer_id: offerId }),
      end_date: '2026-12-31',
      createdAt: minute(n),
      ...extra,
    });

    it('keeps the public coupon fields in the order the service has always selected them', () => {
      expect(PUBLIC_COUPON_READ_FIELDS.join(' ')).toBe(
        [
          '_id name description code code_enabled offer_id start_date end_date',
          'start_time end_time eligibility min_spend min_spend_currency max_cap',
          'max_cap_enabled max_cap_currency discount discount_type',
          'discount_currency quantity unlimited_amount_enabled',
          'one_time_use_enabled usage_per_user terms_and_conditions disabled',
          'quantity_used',
        ].join(' '),
      );
      expect(SHOP_COUPON_OFFER_FIELDS.join(' ')).toBe(
        'offer_name offer_name_display tracking_link brand_id',
      );
      expect(BROWSE_COUPON_OFFER_FIELDS.join(' ')).toBe(
        'offer_name offer_name_display tracking_link logo_circle brand_id',
      );
    });

    describe('findOfferIdsInCountrySet', () => {
      it('reads the offer ids with one distinct and the scope clause: global, or a country, INTERNATIONAL or GLOBAL', async () => {
        await adapter().findOfferIdsInCountrySet(['TH', 'VN']);

        expect(stores.calls).toEqual([
          {
            model: 'Offer',
            method: 'distinct',
            field: '_id',
            filter: {
              $or: [
                { is_global: true },
                {
                  countries_iso: {
                    $in: ['TH', 'VN', 'INTERNATIONAL', 'GLOBAL'],
                  },
                },
              ],
            },
          },
        ]);
      });

      it('reads an empty set as an id that is in no list, and every offer for all', async () => {
        await adapter().findOfferIdsInCountrySet([]);
        await adapter().findOfferIdsInCountrySet('all');

        expect(stores.calls.map((call) => call.filter)).toEqual([
          { _id: { $in: [] } },
          {},
        ]);
      });
    });

    describe('listCoupons and countCoupons', () => {
      it('reads a page with a hydrated find of the filter with the skip and the limit and no sort, then the offers by name', async () => {
        stores.insertOffers([offer(1), offer(2)]);
        stores.insertCoupons([coupon(1, oid(1)), coupon(2, oid(2))]);

        await adapter().listCoupons({}, { skip: 1, limit: 7 });

        expect(stores.calls).toEqual([
          {
            model: 'Coupon',
            method: 'find',
            filter: { archived_at: { $exists: false } },
            skip: 1,
            limit: 7,
          },
          {
            model: 'Offer',
            method: 'find',
            filter: { _id: { $in: [oid(2)] } },
            select: 'offer_name',
          },
        ]);
      });

      it('builds the filter in the order the service did: archive mark, offers, then the search on the name and on the code', async () => {
        await adapter().listCoupons(
          { offerIds: [idAt(2), idAt(1)], search: 'a.b' },
          { skip: 0, limit: 1 },
        );

        const [call] = stores.calls;
        expect(Object.keys(call.filter)).toEqual([
          'archived_at',
          'offer_id',
          '$or',
        ]);
        expect(call.filter).toEqual({
          archived_at: { $exists: false },
          offer_id: { $in: [oid(2), oid(1)] },
          $or: [
            { name: { $regex: 'a\\.b', $options: 'i' } },
            { code: { $regex: 'a\\.b', $options: 'i' } },
          ],
        });
      });

      it('escapes the search as text and keeps its case flag: the pattern and the flags are pinned', async () => {
        await adapter().listCoupons(
          { search: '[x]+(a|b)' },
          { skip: 0, limit: 1 },
        );
        await adapter().countCoupons({ search: '.*' });

        const patterns = stores.calls.map((call) => call.filter.$or);
        expect(patterns[0]).toEqual([
          { name: { $regex: '\\[x\\]\\+\\(a\\|b\\)', $options: 'i' } },
          { code: { $regex: '\\[x\\]\\+\\(a\\|b\\)', $options: 'i' } },
        ]);
        expect(patterns[1]).toEqual([
          { name: { $regex: '\\.\\*', $options: 'i' } },
          { code: { $regex: '\\.\\*', $options: 'i' } },
        ]);
      });

      it('sends the search as it is, not trimmed', async () => {
        await adapter().countCoupons({ search: ' Alpha ' });

        expect(stores.calls[0].filter.$or).toEqual([
          { name: { $regex: ' Alpha ', $options: 'i' } },
          { code: { $regex: ' Alpha ', $options: 'i' } },
        ]);
      });

      it('sends no search clause and no offer clause when the query has none', async () => {
        await adapter().countCoupons({});

        expect(stores.calls[0].filter).toEqual({
          archived_at: { $exists: false },
        });
      });

      it('sends an empty list of offers as it is', async () => {
        await adapter().countCoupons({ offerIds: [] });

        expect(stores.calls[0].filter).toEqual({
          archived_at: { $exists: false },
          offer_id: { $in: [] },
        });
      });

      it('counts with the same filter as the list, one countDocuments and nothing else', async () => {
        const query = { offerIds: [idAt(1)], search: 'x' };
        await adapter().listCoupons(query, { skip: 0, limit: 5 });
        await adapter().countCoupons(query);

        const [list, count] = stores.calls;
        expect(count).toEqual({
          model: 'Coupon',
          method: 'countDocuments',
          filter: list.filter,
        });
      });

      it('reads the offers once for the page, in the order they first appear, each once, with a null for a stored null, and no offer for a page that names none', async () => {
        stores.insertOffers([offer(1), offer(2)]);
        stores.insertCoupons([
          coupon(1, oid(2)),
          coupon(2, oid(1)),
          coupon(3, oid(2)),
          coupon(4, null),
          coupon(5, undefined),
        ]);

        await adapter().listCoupons({}, { skip: 0, limit: 50 });
        const named = stores.calls.filter((call) => call.model === 'Offer');
        stores.clear();
        stores.insertCoupons([coupon(6, null), coupon(7, undefined)]);
        await adapter().listCoupons({}, { skip: 0, limit: 50 });

        expect(named).toEqual([
          {
            model: 'Offer',
            method: 'find',
            filter: { _id: { $in: [oid(2), oid(1), null] } },
            select: 'offer_name',
          },
        ]);
        expect(stores.calls.map((call) => call.model)).toEqual(['Coupon']);
      });

      it('reads no offer for an empty page', async () => {
        await adapter().listCoupons({}, { skip: 0, limit: 5 });

        expect(stores.calls.map((call) => call.model)).toEqual(['Coupon']);
      });

      it('sends no offer lookup when every coupon stores null, as populate did not', async () => {
        stores.insertCoupons([coupon(1, null), coupon(2, null)]);

        await adapter().listCoupons({}, { skip: 0, limit: 5 });

        expect(stores.calls.map((call) => call.model)).toEqual(['Coupon']);
      });

      it('sends a null among the ids when one coupon stores null beside a coupon with an offer', async () => {
        stores.insertOffers([offer(1)]);
        stores.insertCoupons([coupon(1, oid(1)), coupon(2, null)]);

        await adapter().listCoupons({}, { skip: 0, limit: 5 });

        expect(stores.calls[1].filter).toEqual({
          _id: { $in: [oid(1), null] },
        });
      });
    });

    describe('the public reads', () => {
      it('reads a shop with one lean find: the filter, the public fields, the sort, no limit, then the offers', async () => {
        stores.insertOffers([offer(1)]);
        stores.insertCoupons([coupon(1, oid(1))]);

        await adapter().findPublicCouponsOfOffer(idAt(1));

        expect(stores.calls).toEqual([
          {
            model: 'Coupon',
            method: 'find',
            filter: { archived_at: { $exists: false }, offer_id: oid(1) },
            select: PUBLIC_COUPON_READ_FIELDS.join(' '),
            sort: { end_date: 1, createdAt: -1 },
            lean: true,
          },
          {
            model: 'Offer',
            method: 'find',
            filter: { _id: { $in: [oid(1)] } },
            select: SHOP_COUPON_OFFER_FIELDS.join(' '),
            lean: true,
          },
        ]);
      });

      it('reads the browse with one lean find: every live coupon, the sort and the limit, then the offers with the logo', async () => {
        stores.insertOffers([offer(1)]);
        stores.insertCoupons([coupon(1, oid(1))]);

        await adapter().findPublicCoupons(200);

        expect(stores.calls).toEqual([
          {
            model: 'Coupon',
            method: 'find',
            filter: { archived_at: { $exists: false } },
            select: PUBLIC_COUPON_READ_FIELDS.join(' '),
            sort: { end_date: 1, createdAt: -1 },
            limit: 200,
            lean: true,
          },
          {
            model: 'Offer',
            method: 'find',
            filter: { _id: { $in: [oid(1)] } },
            select: BROWSE_COUPON_OFFER_FIELDS.join(' '),
            lean: true,
          },
        ]);
      });

      it('reads no offer when no coupon is stored, or none names one', async () => {
        await adapter().findPublicCoupons(10);
        stores.insertCoupons([coupon(1, null), coupon(2, undefined)]);
        await adapter().findPublicCouponsOfOffer(idAt(5));
        await adapter().findPublicCoupons(10);

        expect(stores.calls.map((call) => call.model)).toEqual([
          'Coupon',
          'Coupon',
          'Coupon',
        ]);
      });

      it('sends an offer id that is stored as text as text, and an id and the same id as text as two entries', async () => {
        stores.insertOffers([offer(1)]);
        stores.insertCoupons([
          coupon(1, oid(1)),
          coupon(2, idAt(1)),
          coupon(3, idAt(1)),
        ]);

        const rows = await adapter().findPublicCoupons(50);

        expect(stores.calls[1].filter).toEqual({
          _id: { $in: [idAt(1), oid(1)] },
        });
        expect(rows.map((row) => row.offer_id?._id)).toEqual([
          idAt(1),
          idAt(1),
          idAt(1),
        ]);
      });

      it('fails the whole read for an offer id that is text and not an id, after the coupons were read', async () => {
        stores.insertCoupons([coupon(1, 'not-an-id')]);

        await expect(adapter().findPublicCoupons(50)).rejects.toThrow(
          /Cast to ObjectId failed/,
        );
        expect(stores.calls.map((call) => call.model)).toEqual([
          'Coupon',
          'Offer',
        ]);
      });

      it('joins a coupon that stores its offer id as text to the offer, as populate did', async () => {
        stores.insertOffers([offer(1)]);
        stores.insertCoupons([coupon(1, idAt(1))]);

        const [row] = await adapter().findPublicCoupons(50);

        expect(row.offer_id).toEqual(
          expect.objectContaining({ _id: idAt(1), offer_name: 'Shop 1' }),
        );
      });

      it('is not found by a shop whose id is an id, when the coupon stores its offer id as text', async () => {
        stores.insertOffers([offer(1)]);
        stores.insertCoupons([coupon(1, idAt(1))]);

        expect(await adapter().findPublicCouponsOfOffer(idAt(1))).toEqual([]);
      });
    });

    describe('findLiveCouponsOfOffers', () => {
      it('reads the live coupons of the offers with one lean find, whole: no projection and no sort', async () => {
        await adapter().findLiveCouponsOfOffers([idAt(2), idAt(1)]);

        expect(stores.calls).toEqual([
          {
            model: 'Coupon',
            method: 'find',
            filter: {
              archived_at: { $exists: false },
              offer_id: { $in: [oid(2), oid(1)] },
            },
            lean: true,
          },
        ]);
      });
    });

    describe('an id that is not an id', () => {
      it('throws and reads nothing, for each read that takes an id', async () => {
        const attempts: Array<() => unknown> = [
          () =>
            adapter().listCoupons(
              { offerIds: ['nope'] },
              { skip: 0, limit: 1 },
            ),
          () => adapter().countCoupons({ offerIds: ['nope'] }),
          () => adapter().findPublicCouponsOfOffer('nope'),
          () => adapter().findLiveCouponsOfOffers(['nope']),
        ];
        for (const attempt of attempts) {
          await expect(
            Promise.resolve().then(() => attempt()),
          ).rejects.toBeInstanceOf(Error);
        }

        expect(stores.calls).toEqual([]);
      });
    });

    describe('when only the offer lookup fails', () => {
      const offersDown = () => {
        const broken = brokenCouponStores();
        return new MongoOfferCouponReadAdapter(
          stores.couponModel as never,
          broken.offerModel as never,
        );
      };

      it('fails each read that names an offer, after its coupons were read, and never answers a row without its offer', async () => {
        stores.insertCoupons([coupon(1, oid(1))]);
        const reads = [
          () => offersDown().listCoupons({}, { skip: 0, limit: 5 }),
          () => offersDown().findPublicCouponsOfOffer(idAt(1)),
          () => offersDown().findPublicCoupons(5),
        ];
        for (const read of reads) {
          await expect(read()).rejects.toThrow(BROKEN_COUPON_STORE_MESSAGE);
        }

        expect(stores.calls.map((call) => call.model)).toEqual([
          'Coupon',
          'Coupon',
          'Coupon',
        ]);
      });

      it('fails the country scope read', async () => {
        await expect(
          offersDown().findOfferIdsInCountrySet(['TH']),
        ).rejects.toThrow(BROKEN_COUPON_STORE_MESSAGE);
      });
    });
  });

  describe('logging', () => {
    it('logs nothing, on success or on a store failure: no Nest level, no console and no stream', async () => {
      // Rows are stored, so every read answers something to log.
      stores.clear();
      stores.insertOffers([{ _id: oid(1), offer_name: 'Shop 1' }]);
      stores.insertCoupons([
        {
          _id: oid(101),
          name: 'Coupon 1',
          offer_id: oid(1),
          end_date: '2026-12-31',
          createdAt: minute(1),
        },
      ]);
      const capture = captureEveryLog();
      try {
        for (const port of [adapter(), brokenAdapter()]) {
          const attempts = [
            () => port.findOfferIdsInCountrySet(['TH']),
            () => port.listCoupons({ search: 'a' }, { skip: 0, limit: 10 }),
            () => port.countCoupons({ search: 'a' }),
            () => port.findPublicCouponsOfOffer(idAt(1)),
            () => port.findPublicCoupons(10),
            () => port.findLiveCouponsOfOffers([idAt(1)]),
          ];
          for (const attempt of attempts) {
            await Promise.resolve(attempt()).catch(() => undefined);
          }
        }
      } finally {
        capture.restore();
      }

      expect(capture.calls).toEqual([]);
      expect(capture.writes).toEqual([]);
    });
  });
});
