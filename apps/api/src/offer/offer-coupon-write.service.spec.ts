import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { MongoOfferCouponWriteAdapter } from './offer-coupon-write.mongo.adapter';
import { OfferService } from './offer.service';
import { fakeCouponWriteStores } from './testing/fake-coupon-write-store';

/**
 * #6463 Part 15, in CI: the coupon saves on the real adapter and the real
 * `MongoTransactionAdapter` over the in-memory stand-ins. `TransactionPort.run`
 * reports a duplicate key that leaves a run as `DuplicateKeyError` (#6557);
 * before the move the store's own error reached the caller, so the service
 * throws the cause again: the very same object, and nothing the run wrote is
 * kept. (Neither collection has a unique index today; the probe of main
 * against the move drove both codes through both services.) The archive's
 * fields and its country check are pinned here too: Mongoose drops an
 * `undefined` key from a `$set`, so on MongoDB a stray empty email field is
 * invisible, and the fake records the update as the service built it.
 */
const actor = { id: '65f0c0ffee1234567890abce', label: 'ops' };
const archiver = { adminId: actor.id, adminEmail: 'ops@gogocash.co' };
const offerHex = '65f0c0ffee1234567890ab11';
const couponHex = '65f0c0ffee1234567890ab21';

describe('OfferService coupon saves on the fake stores (#6463 Part 15)', () => {
  const stores = fakeCouponWriteStores();

  function serviceWith(appendRequired: jest.Mock): OfferService {
    const positional = Array.from({ length: 6 }, () => ({}) as never);
    const service = new (
      OfferService as unknown as new (...args: never[]) => OfferService
    )(...positional);
    // Property-injected in Nest (offer.service.ts), so set them the same way.
    Object.assign(service, {
      adminActivity: { append: jest.fn(), appendRequiredInTx: appendRequired },
      couponWrites: new MongoOfferCouponWriteAdapter(
        stores.couponModel as never,
        stores.offerModel as never,
      ),
      transactions: new MongoTransactionAdapter(stores.connection as never),
    });
    return service;
  }

  const live = () => ({
    _id: new Types.ObjectId(couponHex),
    name: 'Live coupon',
    offer_id: new Types.ObjectId(offerHex),
    start_date: '2026-11-01',
    end_date: '2026-12-01',
    discount: 10,
    disabled: false,
  });

  beforeEach(() => {
    stores.clear();
    stores.insertCoupons([live()]);
  });

  const body = (extra: Record<string, unknown> = {}) => ({
    name: 'Saved coupon',
    offer_id: offerHex,
    start_date: '2026-11-01',
    end_date: '2026-12-01',
    discount: '15',
    ...extra,
  });

  const saves: Array<[string, (service: OfferService) => Promise<unknown>]> = [
    ['the create', (s) => s.updateCoupon(body() as never, undefined, actor)],
    [
      'the edit',
      (s) => s.updateCoupon(body({ id: couponHex }) as never, undefined, actor),
    ],
    ['the archive', (s) => s.archiveCoupon(couponHex, archiver)],
  ];

  describe.each([11000, 11001])(
    'a duplicate key (%i) from the event write',
    (code) => {
      it.each(saves)(
        '%s: the caller gets the store error itself, not DuplicateKeyError, and nothing is kept',
        async (_name, save) => {
          const duplicate = Object.assign(
            new Error(
              'E11000 duplicate key error collection: admin_activity_events',
            ),
            { code },
          );
          const appendRequired = jest.fn().mockRejectedValue(duplicate);
          const before = stores.storedCoupon(couponHex);

          const error = await save(serviceWith(appendRequired)).then(
            () => 'answered',
            (thrown: unknown) => thrown,
          );

          expect(error).toBe(duplicate);
          expect(error).not.toBeInstanceOf(DuplicateKeyError);
          expect(appendRequired).toHaveBeenCalledTimes(1);
          expect(stores.storedCouponIds()).toEqual([couponHex]);
          expect(stores.storedCoupon(couponHex)).toEqual(before);
        },
      );
    },
  );

  it.each(saves)(
    '%s: any other error of the event write reaches the caller as it came',
    async (_name, save) => {
      const lost = new Error('activity insert failed');
      const appendRequired = jest.fn().mockRejectedValue(lost);

      await expect(save(serviceWith(appendRequired))).rejects.toBe(lost);
      expect(stores.storedCouponIds()).toEqual([couponHex]);
      expect(stores.storedCoupon(couponHex)).toMatchObject({
        discount: 10,
        disabled: false,
      });
    },
  );

  describe('the archive', () => {
    const vnOfferHex = '65f0c0ffee1234567890ab12';
    const vnCouponHex = '65f0c0ffee1234567890ab22';
    const TH_ACCESS: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };

    beforeEach(() => {
      stores.insertOffers([
        { _id: new Types.ObjectId(offerHex), countries_iso: ['TH'] },
        { _id: new Types.ObjectId(vnOfferHex), countries_iso: ['VN'] },
      ]);
      stores.insertCoupons([
        {
          ...live(),
          _id: new Types.ObjectId(vnCouponHex),
          offer_id: new Types.ObjectId(vnOfferHex),
        },
      ]);
      stores.calls.length = 0;
    });

    const archiveSets = () =>
      stores.calls
        .filter((call) => call.method === 'findOneAndUpdate')
        .map((call) => Object.keys((call.update as { $set: object }).$set));

    it('sets the archive fields in this order, and no email field for an admin with no email', async () => {
      const appendRequired = jest.fn().mockResolvedValue(undefined);

      await serviceWith(appendRequired).archiveCoupon(couponHex, archiver);
      stores.insertCoupons([live()]);
      await serviceWith(appendRequired).archiveCoupon(couponHex, {
        adminId: actor.id,
      });

      expect(archiveSets()).toEqual([
        [
          'archived_at',
          'archived_by_admin_id',
          'archived_by_admin_email',
          'disabled',
        ],
        ['archived_at', 'archived_by_admin_id', 'disabled'],
      ]);
    });

    it('refuses a Thailand admin a Vietnam coupon with 403 before the run, and archives nothing; a Thai coupon is archived', async () => {
      const appendRequired = jest.fn().mockResolvedValue(undefined);
      const before = stores.storedCoupon(vnCouponHex);

      await expect(
        serviceWith(appendRequired).archiveCoupon(
          vnCouponHex,
          archiver,
          TH_ACCESS,
        ),
      ).rejects.toEqual(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
      expect(archiveSets()).toEqual([]);
      expect(stores.storedCoupon(vnCouponHex)).toEqual(before);

      await expect(
        serviceWith(appendRequired).archiveCoupon(
          couponHex,
          archiver,
          TH_ACCESS,
        ),
      ).resolves.toMatchObject({ alreadyArchived: false });
      expect(appendRequired).toHaveBeenCalledTimes(1);
    });
  });

  it.each(saves)(
    '%s: the event writer is called once, with the session of the open run',
    async (_name, save) => {
      const inOpenRun: boolean[] = [];
      const appendRequired = jest.fn(
        async (_entry: unknown, tx: TransactionToken) => {
          // The fake session holds the run's writes until it commits.
          const session = mongoSessionOf(tx) as { pending?: unknown };
          inOpenRun.push(session?.pending != null);
        },
      );

      await save(serviceWith(appendRequired));

      expect(inOpenRun).toEqual([true]);
    },
  );
});
