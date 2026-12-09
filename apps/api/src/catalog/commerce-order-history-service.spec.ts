import { adminV2MemberName } from '@gogocash/contracts';

import { CommerceService } from './commerce.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { MongoCommerceCartAdapter } from './commerce-cart.mongo.adapter';
import { MongoCommerceOrdersAdapter } from './commerce-orders.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { MongoUserReadAdapter } from '../user/user-read.mongo.adapter';

const leanExec = <T>(value: T) => {
  const query = {
    select: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(value),
  };
  query.select.mockReturnValue(query);
  query.lean.mockReturnValue(query);
  return query;
};

describe('CommerceService order history (#4255)', () => {
  it('lists history oldest-first and empty for pre-change orders', async () => {
    const withHistory = {
      _id: '665f0c0ffee00000000000d1',
      user_id: '665f0c0ffee00000000000a1',
      status: 'paid',
      history: [
        {
          step: 'made',
          at: new Date('2026-10-01T10:00:00.000Z'),
          actor: { kind: 'member', admin_id: null, label: null },
          note: null,
        },
        {
          step: 'paid',
          at: new Date('2026-10-01T11:00:00.000Z'),
          actor: { kind: 'system', admin_id: null, label: null },
          note: null,
        },
      ],
    };
    const legacy = {
      _id: '665f0c0ffee00000000000d2',
      user_id: '665f0c0ffee00000000000a1',
      status: 'paid',
    };
    const orderModel = {
      find: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([withHistory, legacy]),
      }),
    };
    const userModel = {
      find: jest
        .fn()
        .mockReturnValue(
          leanExec([{ _id: '665f0c0ffee00000000000a1', username: 'ploy.s' }]),
        ),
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
    expect(rows[0]).toEqual(
      expect.objectContaining({
        memberName: adminV2MemberName('ploy.s'),
        history: [
          expect.objectContaining({ step: 'made' }),
          expect.objectContaining({ step: 'paid' }),
        ],
      }),
    );
    expect(rows[1].history).toEqual([]);
  });

  it('appends an admin history step and Platform activity on status change', async () => {
    const orderId = '665f0c0ffee00000000000d1';
    const order = {
      _id: orderId,
      user_id: '665f0c0ffee00000000000a1',
      status: 'paid',
      payment_status: 'paid',
    };
    const updated = {
      ...order,
      status: 'processing',
      history: [
        {
          step: 'packing',
          at: new Date('2026-10-02T10:00:00.000Z'),
          actor: {
            kind: 'admin',
            admin_id: 'admin-1',
            label: 'admin@gogocash.co',
          },
          note: 'start packing',
        },
      ],
    };
    const orderModel = {
      findById: jest.fn().mockReturnValue(leanExec(order)),
      findByIdAndUpdate: jest.fn().mockReturnValue(leanExec(updated)),
    };
    const userModel = {
      find: jest
        .fn()
        .mockReturnValue(
          leanExec([{ _id: '665f0c0ffee00000000000a1', username: 'ploy.s' }]),
        ),
      findById: jest.fn().mockReturnValue(leanExec({ market: 'TH' })),
    };
    const adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
      appendRequired: jest.fn().mockResolvedValue(undefined),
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
      adminActivity as never,
    );

    const row = await service.updateOrderStatus(
      orderId,
      { status: 'processing', admin_note: 'start packing' },
      HQ_ACCESS,
      { id: 'admin-1', label: 'admin@gogocash.co' },
    );

    expect(orderModel.findByIdAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'processing' }),
        $push: expect.objectContaining({
          history: expect.objectContaining({
            step: 'packing',
            note: 'start packing',
            actor: expect.objectContaining({
              kind: 'admin',
              admin_id: 'admin-1',
            }),
          }),
        }),
      }),
      expect.anything(),
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'commerce.order.status_changed',
        entity_id: orderId,
      }),
    );
    expect(row.history).toEqual([
      expect.objectContaining({ step: 'packing', note: 'start packing' }),
    ]);
  });
});
