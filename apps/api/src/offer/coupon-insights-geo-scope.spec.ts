import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { MongoCouponInsightsAdapter } from './coupon-insights.mongo.adapter';
import { CouponInsightsService } from './coupon-insights.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const couponId = new Types.ObjectId().toHexString();
const actor = { adminId: 'admin-42' };
const OFFER_ID = new Types.ObjectId();

function chainResult<T>(value: T) {
  const query = {
    lean: jest.fn().mockResolvedValue(value),
    limit: jest.fn(),
    populate: jest.fn(),
    select: jest.fn(),
    skip: jest.fn(),
    sort: jest.fn(),
  };
  query.limit.mockReturnValue(query);
  query.populate.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.skip.mockReturnValue(query);
  query.sort.mockReturnValue(query);
  return query;
}

/**
 * A coupon whose `offer_id` is an object is a coupon with that offer stored
 * (`populate` used to join it inside the coupon read, and the adapter now reads
 * it second); a coupon whose `offer_id` is an id has no offer stored.
 */
function makeService(couponDoc: Record<string, unknown>) {
  const inline = couponDoc.offer_id;
  const offerStored =
    inline !== null &&
    typeof inline === 'object' &&
    !(inline instanceof Types.ObjectId);
  const couponModel = {
    exists: jest.fn(),
    findById: jest
      .fn()
      .mockReturnValue(
        chainResult(
          offerStored ? { ...couponDoc, offer_id: OFFER_ID } : couponDoc,
        ),
      ),
    updateOne: jest.fn(),
  };
  const activityModel = {
    countDocuments: jest.fn().mockResolvedValue(0),
    find: jest.fn().mockReturnValue(chainResult([])),
    updateOne: jest.fn(),
  };
  const offerModel = {
    find: jest
      .fn()
      .mockReturnValue(
        chainResult(offerStored ? [{ ...inline, _id: OFFER_ID }] : []),
      ),
  };
  return {
    couponModel,
    activityModel,
    offerModel,
    service: new CouponInsightsService(
      new MongoCouponInsightsAdapter(
        couponModel as never,
        activityModel as never,
        offerModel as never,
      ),
    ),
  };
}

describe('CouponInsightsService geo scope', () => {
  it('blocks reading a Vietnam coupon with a Thailand country token', async () => {
    const { service, activityModel } = makeService({
      _id: couponId,
      name: 'VN10',
      offer_id: { offer_name: 'Shopee VN', countries_iso: ['VN'] },
    });

    await expect(
      service.getInsights(couponId, { limit: 25, page: 1 }, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(activityModel.countDocuments).not.toHaveBeenCalled();
  });

  it('returns insights for an in-scope coupon', async () => {
    const { service } = makeService({
      _id: couponId,
      code: 'TH10',
      discount: 10,
      name: 'TH10',
      offer_id: { offer_name: 'Shopee TH', countries_iso: ['TH'] },
      quantity_used: 0,
    });

    await expect(
      service.getInsights(couponId, { limit: 25, page: 1 }, TH_ACCESS),
    ).resolves.toMatchObject({
      coupon: { name: 'TH10', offerName: 'Shopee TH' },
    });
  });

  it('blocks recording a redemption on an out-of-scope coupon', async () => {
    const { service, activityModel, couponModel } = makeService({
      _id: couponId,
      offer_id: { countries_iso: ['VN'] },
    });

    await expect(
      service.recordRedemption(
        couponId,
        { referenceId: 'merchant-order-42' },
        actor,
        TH_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(activityModel.updateOne).not.toHaveBeenCalled();
    expect(couponModel.updateOne).not.toHaveBeenCalled();
  });

  it('treats a coupon whose offer did not populate as out of scope', async () => {
    const { service } = makeService({
      _id: couponId,
      name: 'Orphan',
      offer_id: new Types.ObjectId(),
    });

    await expect(
      service.getInsights(couponId, { limit: 25, page: 1 }, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
  });
});
