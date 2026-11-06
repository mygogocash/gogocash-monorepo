import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { OfferService } from './offer.service';

/*
 * #5603: a brand coupon edit checks the admin's countries against the offer
 * the coupon belongs to now, read in the save's transaction, as well as
 * against the offer the request names. Before, only the request's offer was
 * checked, so a Thailand admin could send a Vietnam coupon's id with a Thai
 * offer and move, rewrite or switch off that coupon. The real-Mongo twin is
 * coupon-edit-geo-scope.mongo.spec.ts; CI skips it, so these pin the rule.
 */

const couponId = new Types.ObjectId('65f0c0ffee1234567890abcd');
const TH_OFFER = new Types.ObjectId('65f0c0ffee1234567890ab01');
const TH_OFFER_2 = new Types.ObjectId('65f0c0ffee1234567890ab02');
const VN_OFFER = new Types.ObjectId('65f0c0ffee1234567890ab03');
const TH_VN_OFFER = new Types.ObjectId('65f0c0ffee1234567890ab05');
const actor = { id: '65f0c0ffee1234567890abc1', label: 'th-ops' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const OFFERS: Record<string, { countries_iso: string[] }> = {
  [TH_OFFER.toHexString()]: { countries_iso: ['TH'] },
  [TH_OFFER_2.toHexString()]: { countries_iso: ['TH'] },
  [VN_OFFER.toHexString()]: { countries_iso: ['VN'] },
  [TH_VN_OFFER.toHexString()]: { countries_iso: ['TH', 'VN'] },
};

/** A lean query as Mongoose chains it, answering `result`. */
function query(result: unknown) {
  const chain = {
    select: jest.fn(),
    session: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(result),
  };
  chain.select.mockReturnValue(chain);
  chain.session.mockReturnValue(chain);
  chain.lean.mockReturnValue(chain);
  return chain;
}

function transactionSession() {
  return {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
}

describe('OfferService brand coupon edit, country scope (#5603)', () => {
  let session: ReturnType<typeof transactionSession>;
  let startSession: jest.Mock;
  let appendRequired: jest.Mock;
  let append: jest.Mock;
  /** Every offer read, in call order, with the id it was asked for. */
  let offerReads: { id: string; chain: ReturnType<typeof query> }[];

  beforeEach(() => {
    session = transactionSession();
    startSession = jest.fn().mockResolvedValue(session);
    appendRequired = jest.fn().mockResolvedValue(undefined);
    append = jest.fn().mockResolvedValue(undefined);
    offerReads = [];
  });

  function setup(stored: Record<string, unknown> | null) {
    const couponRead = query(stored);
    const saved = stored
      ? {
          _id: couponId,
          toObject: () => ({ ...stored, discount: 99, name: 'HIJACK' }),
        }
      : null;
    const coupons = {
      db: { startSession },
      findById: jest.fn().mockReturnValue(couponRead),
      findByIdAndUpdate: jest.fn().mockResolvedValue(saved),
    };
    const offers = {
      findById: jest.fn((id: unknown) => {
        const chain = query(OFFERS[String(id)] ?? null);
        offerReads.push({ id: String(id), chain });
        return chain;
      }),
    };
    const positional = Array.from({ length: 23 }, () => ({}) as never);
    positional[0] = offers as never;
    positional[5] = coupons as never;
    const service = new (
      OfferService as unknown as new (...args: never[]) => OfferService
    )(...positional);
    // Property-injected in Nest (offer.service.ts), so set it the same way.
    Object.assign(service, { adminActivity: { append, appendRequired } });
    return { service, coupons, offers, couponRead, saved };
  }

  const editBody = (offerId: Types.ObjectId, extra = {}) => ({
    id: couponId.toHexString(),
    name: 'HIJACK',
    code: 'HIJACK',
    offer_id: offerId.toHexString(),
    discount: '99',
    ...extra,
  });

  async function expectOutOfScope(work: Promise<unknown>) {
    const error = await work.then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as Error).message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
  }

  function expectNothingWritten(coupons: { findByIdAndUpdate: jest.Mock }) {
    expect(coupons.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(appendRequired).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  }

  it('refuses a Thailand admin who moves a Vietnam coupon onto a Thai offer, before anything is written', async () => {
    const { service, coupons } = setup({
      _id: couponId,
      offer_id: VN_OFFER,
      name: 'VN50A',
      discount: 50,
    });

    await expectOutOfScope(
      service.updateCoupon(editBody(TH_OFFER) as never, TH_ACCESS, actor),
    );

    expectNothingWritten(coupons);
    // The request's offer, then the coupon's own offer.
    expect(offerReads.map((read) => read.id)).toEqual([
      TH_OFFER.toHexString(),
      VN_OFFER.toHexString(),
    ]);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('refuses a Thailand admin who switches off a Vietnam coupon, before anything is written', async () => {
    const { service, coupons } = setup({
      _id: couponId,
      offer_id: VN_OFFER,
      name: 'VN50B',
      disabled: false,
    });

    await expectOutOfScope(
      service.updateCoupon(
        editBody(TH_OFFER, { name: 'VN50B', disabled: true }) as never,
        TH_ACCESS,
        actor,
      ),
    );

    expectNothingWritten(coupons);
  });

  it('refuses a Thailand admin who edits a coupon on an offer that also sells in Vietnam', async () => {
    const { service, coupons } = setup({
      _id: couponId,
      offer_id: TH_VN_OFFER,
      name: 'BOTH',
    });

    await expectOutOfScope(
      service.updateCoupon(editBody(TH_OFFER) as never, TH_ACCESS, actor),
    );

    expectNothingWritten(coupons);
  });

  it('refuses a Thailand admin who edits a coupon with no offer, or whose offer is gone', async () => {
    for (const offerId of [undefined, new Types.ObjectId()]) {
      const { service, coupons } = setup({
        _id: couponId,
        ...(offerId ? { offer_id: offerId } : {}),
        name: 'ORPHAN',
      });

      await expectOutOfScope(
        service.updateCoupon(editBody(TH_OFFER) as never, TH_ACCESS, actor),
      );

      expectNothingWritten(coupons);
    }
  });

  it('refuses a Thailand admin who moves a Thai coupon onto a Vietnam offer, before the transaction opens', async () => {
    const { service, coupons } = setup({
      _id: couponId,
      offer_id: TH_OFFER,
      name: 'TH10',
    });

    await expectOutOfScope(
      service.updateCoupon(editBody(VN_OFFER) as never, TH_ACCESS, actor),
    );

    expect(startSession).not.toHaveBeenCalled();
    expect(coupons.findById).not.toHaveBeenCalled();
    expectNothingWritten(coupons);
  });

  it("checks the coupon's own offer in the save's transaction, after the coupon is read and before it is saved", async () => {
    const { service, coupons, couponRead, saved } = setup({
      _id: couponId,
      offer_id: TH_OFFER,
      name: 'TH10',
      code: 'TH10',
      discount: 10,
    });

    await expect(
      service.updateCoupon(editBody(TH_OFFER_2) as never, TH_ACCESS, actor),
    ).resolves.toBe(saved);

    expect(offerReads.map((read) => read.id)).toEqual([
      TH_OFFER_2.toHexString(),
      TH_OFFER.toHexString(),
    ]);
    const storedOfferRead = offerReads[1].chain;
    expect(storedOfferRead.select).toHaveBeenCalledWith(
      'countries_iso countries',
    );
    expect(storedOfferRead.session).toHaveBeenCalledWith(session);
    const order = (mock: jest.Mock) => mock.mock.invocationCallOrder[0];
    expect(order(session.withTransaction)).toBeLessThan(order(couponRead.exec));
    expect(order(couponRead.exec)).toBeLessThan(order(storedOfferRead.exec));
    expect(order(storedOfferRead.exec)).toBeLessThan(
      order(coupons.findByIdAndUpdate),
    );
    expect(order(coupons.findByIdAndUpdate)).toBeLessThan(
      order(appendRequired),
    );
    expect(coupons.findByIdAndUpdate).toHaveBeenCalledWith(
      couponId,
      { $set: expect.objectContaining({ offer_id: TH_OFFER_2 }) },
      { returnDocument: 'after', session },
    );
    expect(appendRequired).toHaveBeenCalledTimes(1);
  });

  it('lets head office move a Vietnam coupon onto a Thai offer without reading either offer', async () => {
    const { service, coupons, saved } = setup({
      _id: couponId,
      offer_id: VN_OFFER,
      name: 'VN50C',
      discount: 50,
    });

    await expect(
      service.updateCoupon(editBody(TH_OFFER) as never, HQ_ACCESS, actor),
    ).resolves.toBe(saved);

    expect(offerReads).toHaveLength(0);
    expect(coupons.findByIdAndUpdate).toHaveBeenCalledTimes(1);
    expect(appendRequired).toHaveBeenCalledTimes(1);
  });

  it('answers a Thailand admin as before (null) for an id that names no coupon, and records nothing', async () => {
    const { service } = setup(null);

    await expect(
      service.updateCoupon(editBody(TH_OFFER) as never, TH_ACCESS, actor),
    ).resolves.toBeNull();

    // Only the request's offer is read: there is no stored coupon to check.
    expect(offerReads.map((read) => read.id)).toEqual([TH_OFFER.toHexString()]);
    expect(appendRequired).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });
});
