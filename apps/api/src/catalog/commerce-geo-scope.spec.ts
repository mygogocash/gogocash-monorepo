import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { CommerceService } from './commerce.service';
import { MongoCommerceCartAdapter } from './commerce-cart.mongo.adapter';
import { MongoCommerceOrdersAdapter } from './commerce-orders.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { MongoUserReadAdapter } from '../user/user-read.mongo.adapter';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

function leanExec<T>(value: T) {
  return {
    select: () => ({
      lean: () => ({
        exec: () => Promise.resolve(value),
      }),
    }),
    lean: () => ({
      exec: () => Promise.resolve(value),
    }),
  };
}

function orderListQuery(value: unknown) {
  const query = {
    sort: jest.fn(),
    limit: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(value),
  };
  query.sort.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  query.lean.mockReturnValue(query);
  return query;
}

describe('CommerceService geo scope', () => {
  it('returns no admin orders for an empty country assignment', async () => {
    const orderModel = { find: jest.fn() };
    const service = new CommerceService(
      {} as never,
      new MongoCommerceCartAdapter({} as never),
      new MongoCatalogProductsAdapter({} as never),
      new MongoCommerceOrdersAdapter(
        orderModel as never,
        {} as never,
        {} as never,
      ),
    );

    await expect(service.listAdminOrders({}, EMPTY_ACCESS)).resolves.toEqual(
      [],
    );
    expect(orderModel.find).not.toHaveBeenCalled();
  });

  it('lists only orders whose buyer market is in countrySet', async () => {
    const thUserId = new Types.ObjectId();
    const userModel = {
      find: jest.fn().mockReturnValue(leanExec([{ _id: thUserId }])),
    };
    const orderModel = {
      find: jest.fn().mockReturnValue(orderListQuery([])),
    };
    const service = new CommerceService(
      {} as never,
      new MongoCommerceCartAdapter({} as never),
      new MongoCatalogProductsAdapter({} as never),
      new MongoCommerceOrdersAdapter(
        orderModel as never,
        {} as never,
        {} as never,
        userModel as never,
      ),
      new MongoUserReadAdapter(userModel as never),
    );

    await service.listAdminOrders({ status: 'paid' }, TH_ACCESS);

    expect(userModel.find).toHaveBeenCalledWith({
      market: { $in: ['TH', null] },
    });
    expect(orderModel.find).toHaveBeenCalledWith({
      status: 'paid',
      user_id: { $in: [String(thUserId)] },
    });
  });

  it('blocks updating an order whose buyer is outside countrySet', async () => {
    const orderId = new Types.ObjectId().toHexString();
    const orderModel = {
      findById: jest.fn().mockReturnValue(
        leanExec({
          _id: orderId,
          user_id: 'user-vn',
          status: 'paid',
          payment_status: 'paid',
        }),
      ),
    };
    const userModel = {
      findById: jest.fn().mockReturnValue(leanExec({ market: 'VN' })),
    };
    const service = new CommerceService(
      {} as never,
      new MongoCommerceCartAdapter({} as never),
      new MongoCatalogProductsAdapter({} as never),
      new MongoCommerceOrdersAdapter(
        orderModel as never,
        {} as never,
        {} as never,
        userModel as never,
      ),
      new MongoUserReadAdapter(userModel as never),
    );

    await expect(
      service.updateOrderStatus(
        orderId,
        { status: 'processing' } as never,
        TH_ACCESS,
      ),
    ).rejects.toMatchObject({
      message: ADMIN_GEO_OUT_OF_SCOPE,
    });
  });
});
