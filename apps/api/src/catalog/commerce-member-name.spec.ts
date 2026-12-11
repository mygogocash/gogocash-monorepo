import { Types } from 'mongoose';

import { adminV2MemberName } from '@gogocash/contracts';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';

import { CommerceService } from './commerce.service';
import { MongoCommerceCartAdapter } from './commerce-cart.mongo.adapter';
import { MongoCommerceOrdersAdapter } from './commerce-orders.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { MongoUserReadAdapter } from '../user/user-read.mongo.adapter';

/**
 * #3667 (BE-01): every admin commerce order row carries `memberName` from
 * `adminV2MemberName(user.username)`. Withdraw rows stay out of scope.
 */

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

describe('CommerceService memberName (#3667 BE-01)', () => {
  const buyerId = new Types.ObjectId().toHexString();
  const blankBuyerId = new Types.ObjectId().toHexString();

  it('lists each order with memberName from the buyer username', async () => {
    const orders = [
      {
        _id: new Types.ObjectId(),
        order_number: 'GGC-1',
        user_id: buyerId,
        status: 'paid',
      },
      {
        _id: new Types.ObjectId(),
        order_number: 'GGC-2',
        user_id: blankBuyerId,
        status: 'paid',
      },
    ];
    const userModel = {
      find: jest.fn().mockReturnValue(
        leanExec([
          { _id: buyerId, username: '  somchai.k ' },
          { _id: blankBuyerId, username: '   ' },
        ]),
      ),
    };
    const orderModel = {
      find: jest.fn().mockReturnValue(orderListQuery(orders)),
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

    const rows = await service.listAdminOrders({}, HQ_ACCESS);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(
      expect.objectContaining({
        user_id: buyerId,
        memberName: adminV2MemberName('somchai.k'),
      }),
    );
    expect(rows[1]).toEqual(
      expect.objectContaining({
        user_id: blankBuyerId,
        memberName: adminV2MemberName(''),
      }),
    );
    expect(userModel.find).toHaveBeenCalled();
  });

  it('returns a null memberName when the buyer has no username row', async () => {
    const orphanId = new Types.ObjectId().toHexString();
    const orderModel = {
      find: jest.fn().mockReturnValue(
        orderListQuery([
          {
            _id: new Types.ObjectId(),
            order_number: 'GGC-3',
            user_id: orphanId,
            status: 'paid',
          },
        ]),
      ),
    };
    const userModel = {
      find: jest.fn().mockReturnValue(leanExec([])),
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

    const [row] = await service.listAdminOrders({}, HQ_ACCESS);

    expect(row?.memberName).toEqual(adminV2MemberName(undefined));
  });

  it('puts memberName on an order status update answer', async () => {
    const orderId = new Types.ObjectId().toHexString();
    const updated = {
      _id: orderId,
      order_number: 'GGC-4',
      user_id: buyerId,
      status: 'processing',
      payment_status: 'paid',
    };
    const orderModel = {
      findById: jest.fn().mockReturnValue(
        leanExec({
          _id: orderId,
          user_id: buyerId,
          status: 'paid',
          payment_status: 'paid',
        }),
      ),
      findByIdAndUpdate: jest.fn().mockReturnValue(leanExec(updated)),
    };
    const userModel = {
      find: jest
        .fn()
        .mockReturnValue(leanExec([{ _id: buyerId, username: 'nok.p' }])),
      findById: jest.fn().mockReturnValue(leanExec({ market: 'TH' })),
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

    const row = await service.updateOrderStatus(
      orderId,
      { status: 'processing' },
      HQ_ACCESS,
    );

    expect(row).toEqual(
      expect.objectContaining({
        user_id: buyerId,
        memberName: adminV2MemberName('nok.p'),
      }),
    );
  });
});
