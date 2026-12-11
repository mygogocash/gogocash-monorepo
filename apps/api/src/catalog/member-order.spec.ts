import { CommerceService } from './commerce.service';
import { MongoCommerceCartAdapter } from './commerce-cart.mongo.adapter';
import { MongoCommerceOrdersAdapter } from './commerce-orders.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';

/*
 * `GET /commerce/orders` is a signed-in member reading their own orders. The
 * stored order also carries staff-only data (`admin_note`, written by an admin
 * when changing the status) and server bookkeeping. These assertions run on
 * the serialised JSON, which is what reaches the app.
 */

const MEMBER_ID = '507f1f77bcf86cd799439011';

const storedOrder = {
  _id: '65f0c0ffee0000000000a001',
  order_number: 'GGC-1700000000000-ABC123',
  user_id: MEMBER_ID,
  items: [
    {
      product_id: '65f0c0ffee0000000000b001',
      variant_sku: 'sku-1',
      quantity: 1,
      unit_amount: 1000,
      currency: 'THB',
      title: 'Test product',
      image_url: 'https://media.gogocash.co/p.png',
    },
  ],
  currency: 'THB',
  subtotal_amount: 1000,
  total_amount: 1000,
  status: 'processing',
  payment_status: 'paid',
  payment_provider: 'stripe',
  checkout_session_id: 'cs_test_secret_session',
  shipping_address: { line1: '1 Test Road' },
  admin_note: 'Staff only: customer called support twice',
  paid_at: new Date('2026-10-01T00:00:00.000Z'),
  fulfilled_at: undefined,
  createdAt: new Date('2026-10-01T00:00:00.000Z'),
  updatedAt: new Date('2026-10-02T00:00:00.000Z'),
  __v: 0,
};

function makeService(rows: unknown[]) {
  const exec = jest.fn().mockResolvedValue(rows);
  const lean = jest.fn().mockReturnValue({ exec });
  const limit = jest.fn().mockReturnValue({ lean });
  const sort = jest.fn().mockReturnValue({ limit });
  const find = jest.fn().mockReturnValue({ sort });
  const orderModel = { find };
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
  return { service, find };
}

async function serialisedOrders(rows: unknown[]) {
  const { service, find } = makeService(rows);
  const result = await service.listCustomerOrders(MEMBER_ID);
  return {
    json: JSON.parse(JSON.stringify(result)) as Record<string, unknown>[],
    find,
  };
}

describe('CommerceService.listCustomerOrders (member response)', () => {
  it("reads only the signed-in member's orders", async () => {
    const { find } = await serialisedOrders([storedOrder]);

    expect(find).toHaveBeenCalledWith({ user_id: MEMBER_ID });
  });

  it('returns exactly the fields the app reads', async () => {
    const { json } = await serialisedOrders([storedOrder]);

    expect(json).toEqual([
      {
        _id: '65f0c0ffee0000000000a001',
        order_number: 'GGC-1700000000000-ABC123',
        status: 'processing',
        payment_status: 'paid',
        total_amount: 1000,
        currency: 'THB',
      },
    ]);
  });

  it('never serialises the staff note, staff ids or audit fields', async () => {
    const { json } = await serialisedOrders([storedOrder]);
    const body = JSON.stringify(json);

    expect(body).not.toContain('admin_note');
    expect(body).not.toContain('Staff only');
    for (const field of [
      'user_id',
      'checkout_session_id',
      'payment_provider',
      'shipping_address',
      'createdAt',
      'updatedAt',
      '__v',
    ]) {
      expect(json[0]).not.toHaveProperty(field);
    }
  });

  it('keeps a field added to the order schema later private', async () => {
    const { json } = await serialisedOrders([
      { ...storedOrder, refunded_by: 'ops@gogocash.co', internal_flag: true },
    ]);

    expect(json[0]).not.toHaveProperty('refunded_by');
    expect(json[0]).not.toHaveProperty('internal_flag');
  });

  it('stringifies an ObjectId-like _id and tolerates missing values', async () => {
    const { json } = await serialisedOrders([
      {
        _id: { toString: () => '65f0c0ffee0000000000a002' },
        admin_note: 'note',
      },
    ]);

    expect(json).toEqual([
      {
        _id: '65f0c0ffee0000000000a002',
        order_number: '',
        status: '',
        payment_status: '',
        total_amount: 0,
        currency: '',
      },
    ]);
  });
});
