import { Types } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { MongoOfferCouponWriteAdapter } from './offer-coupon-write.mongo.adapter';
import { describeOfferCouponWritePortContract } from './offer-coupon-write.port.contract';
import {
  BROKEN_COUPON_WRITE_STORE_MESSAGE,
  brokenCouponWriteStores,
  fakeCouponWriteStores,
} from './testing/fake-coupon-write-store';

/**
 * The coupon write port's contract on in-memory stand-ins (#6463 Part 15). CI
 * runs this file; `offer-coupon-write.port.contract.mongo.spec.ts` runs the
 * same suite on a real replica set and skips in CI.
 *
 * The real adapter runs over two models that have only the calls it sends,
 * and the real `MongoTransactionAdapter` over a connection whose sessions keep
 * a transaction's writes apart until it commits (see
 * `testing/fake-coupon-write-store.ts`).
 */

const idAt = (n: number) => n.toString(16).padStart(24, '0');

describe('MongoOfferCouponWriteAdapter on the fake stores (CI)', () => {
  const stores = fakeCouponWriteStores();
  const adapter = () =>
    new MongoOfferCouponWriteAdapter(
      stores.couponModel as never,
      stores.offerModel as never,
    );
  const transactions = () =>
    new MongoTransactionAdapter(stores.connection as never);

  describeOfferCouponWritePortContract('fake stores', () => ({
    port: adapter,
    transactions,
    reset: async () => stores.clear(),
    insertCoupons: async (rows) => stores.insertCoupons(rows),
    insertOffers: async (rows) => stores.insertOffers(rows),
    storedCoupon: async (id) => stores.storedCoupon(id),
    storedCouponIds: async () => stores.storedCouponIds(),
    idOf: (hex) => new Types.ObjectId(hex),
    idAt,
    brokenPort: () => {
      const broken = brokenCouponWriteStores();
      return new MongoOfferCouponWriteAdapter(
        broken.couponModel as never,
        broken.offerModel as never,
      );
    },
    isStoreDownError: (error) =>
      error instanceof Error &&
      error.message === BROKEN_COUPON_WRITE_STORE_MESSAGE,
  }));

  describe('the calls the adapter sends', () => {
    beforeEach(() => stores.clear());

    const coupon = idAt(101);
    const offer = idAt(11);

    /** `work` in a run, with the session the run's token carries. */
    async function inRun(
      work: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<unknown> {
      let session: unknown;
      await transactions().run(async (tx) => {
        session = mongoSessionOf(tx);
        await work(tx);
      });
      return session;
    }

    beforeEach(() => {
      stores.insertCoupons([
        {
          _id: new Types.ObjectId(coupon),
          name: 'Coupon',
          offer_id: new Types.ObjectId(offer),
        },
      ]);
      stores.insertOffers([
        { _id: new Types.ObjectId(offer), countries_iso: ['TH'] },
      ]);
      stores.calls.length = 0;
    });

    it('findCouponInRun: one lean findById of the id, whole, in the run', async () => {
      const session = await inRun((tx) =>
        adapter().findCouponInRun(coupon, tx),
      );

      expect(stores.calls).toEqual([
        {
          model: 'Coupon',
          method: 'findById',
          target: new Types.ObjectId(coupon),
          session,
          lean: true,
        },
      ]);
    });

    it('findOfferCountries: one lean findById of the value as given, with the two country fields, in the run only when given a token', async () => {
      const given = [new Types.ObjectId(offer)];
      await adapter().findOfferCountries(given);
      const session = await inRun((tx) =>
        adapter().findOfferCountries(given, tx),
      );

      expect(stores.calls).toEqual([
        {
          model: 'Offer',
          method: 'findById',
          target: given,
          select: 'countries_iso countries',
          lean: true,
        },
        {
          model: 'Offer',
          method: 'findById',
          target: given,
          select: 'countries_iso countries',
          lean: true,
          session,
        },
      ]);
      expect(stores.calls[0].target).toBe(given);
    });

    it("updateCoupon: one findByIdAndUpdate with a $set of the fields, offer_id an ObjectId in its place, the row after, in the run's session", async () => {
      const session = await inRun((tx) =>
        adapter().updateCoupon(
          coupon,
          { offer_id: offer, discount: 15, name: 'Edited' },
          tx,
        ),
      );

      expect(stores.calls).toHaveLength(1);
      const call = stores.calls[0];
      expect(call).toEqual({
        model: 'Coupon',
        method: 'findByIdAndUpdate',
        target: new Types.ObjectId(coupon),
        update: {
          $set: {
            offer_id: new Types.ObjectId(offer),
            discount: 15,
            name: 'Edited',
          },
        },
        options: { returnDocument: 'after', session },
        session,
      });
      expect(Object.keys((call.update as { $set: object }).$set)).toEqual([
        'offer_id',
        'discount',
        'name',
      ]);
    });

    it("createCoupon: one create of a list of one, offer_id an ObjectId in its place, in the run's session", async () => {
      const session = await inRun((tx) =>
        adapter().createCoupon(
          { offer_id: offer, discount: 0, disabled: false, name: 'New' },
          tx,
        ),
      );

      expect(stores.calls).toEqual([
        {
          model: 'Coupon',
          method: 'create',
          target: [
            {
              offer_id: new Types.ObjectId(offer),
              discount: 0,
              disabled: false,
              name: 'New',
            },
          ],
          options: { session },
          session,
        },
      ]);
    });

    it("archiveIfLive: one findOneAndUpdate of the live coupon with a $set of the fields, the row after, in the run's session", async () => {
      const at = new Date('2026-11-15T05:00:00.000Z');
      const session = await inRun((tx) =>
        adapter().archiveIfLive(
          coupon,
          { archived_at: at, archived_by_admin_id: 'a', disabled: true },
          tx,
        ),
      );

      expect(stores.calls).toEqual([
        {
          model: 'Coupon',
          method: 'findOneAndUpdate',
          target: {
            _id: new Types.ObjectId(coupon),
            archived_at: { $exists: false },
          },
          update: {
            $set: {
              archived_at: at,
              archived_by_admin_id: 'a',
              disabled: true,
            },
          },
          options: { returnDocument: 'after', session },
          session,
        },
      ]);
    });

    it("couponExists: one exists of the id, in the run's session", async () => {
      const session = await inRun((tx) => adapter().couponExists(coupon, tx));

      expect(stores.calls).toEqual([
        {
          model: 'Coupon',
          method: 'exists',
          target: { _id: new Types.ObjectId(coupon) },
          session,
        },
      ]);
    });

    it('findCouponOfferId: one lean findById of the id with offer_id only, outside any run', async () => {
      await adapter().findCouponOfferId(coupon);

      expect(stores.calls).toEqual([
        {
          model: 'Coupon',
          method: 'findById',
          target: new Types.ObjectId(coupon),
          select: 'offer_id',
          lean: true,
        },
      ]);
    });

    it('an id that is not 24-hex is refused before any call', async () => {
      await expect(adapter().findCouponOfferId('not-an-id')).rejects.toThrow();
      expect(stores.calls).toEqual([]);
    });
  });
});
