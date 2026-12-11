/**
 * #6464 (fix before Part K6): when the cart insert loses the race on the
 * one-active-cart index, `getCart` returns the cart that won. Any other insert
 * error is thrown as before. The real-MongoDB race is in
 * `commerce-cart-race.money.mongo.spec.ts`.
 */
import { CommerceService } from './commerce.service';
import type { CommercePaymentProvider } from './providers/commerce-payment.provider';
import { MongoCommerceCartAdapter } from './commerce-cart.mongo.adapter';
import { MongoCommerceOrdersAdapter } from './commerce-orders.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';

const MEMBER = '000000000000000000646431';
const WINNER = { _id: 'cart-winner', user_id: MEMBER, items: [] };

function serviceWith(reads: Array<typeof WINNER | null>, insertError: unknown) {
  const findOne = jest.fn(() => ({
    lean: () => ({ exec: async () => reads.shift() ?? null }),
  }));
  const create = jest.fn(async () => {
    throw insertError;
  });
  const unused = {} as never;
  const service = new CommerceService(
    {} as CommercePaymentProvider,
    new MongoCommerceCartAdapter({ findOne, create } as never),
    new MongoCatalogProductsAdapter(unused as never),
    new MongoCommerceOrdersAdapter(unused, unused, unused),
  );
  return { service, findOne, create };
}

function duplicateKey(keyPattern: Record<string, number>) {
  return Object.assign(new Error('E11000 duplicate key error'), {
    code: 11000,
    keyPattern,
  });
}

describe('CommerceService.getCart when two first reads race (#6464)', () => {
  it('returns the winning active cart after a duplicate key on the active-cart index', async () => {
    const { service, findOne, create } = serviceWith(
      [null, WINNER],
      duplicateKey({ user_id: 1 }),
    );
    await expect(service.getCart(MEMBER)).resolves.toBe(WINNER);
    expect(create).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledTimes(2);
    expect(findOne).toHaveBeenLastCalledWith({
      user_id: MEMBER,
      status: 'active',
    });
  });

  it('throws a duplicate key on any other index', async () => {
    const error = duplicateKey({ _id: 1 });
    const { service, findOne } = serviceWith([null, WINNER], error);
    await expect(service.getCart(MEMBER)).rejects.toBe(error);
    expect(findOne).toHaveBeenCalledTimes(1);
  });

  it('throws any error that is not a duplicate key', async () => {
    const error = Object.assign(new Error('not primary'), { code: 10107 });
    const { service } = serviceWith([null, WINNER], error);
    await expect(service.getCart(MEMBER)).rejects.toBe(error);
  });

  it('throws the duplicate key when the winning cart is gone by the second read', async () => {
    const error = duplicateKey({ user_id: 1 });
    const { service, findOne } = serviceWith([null, null], error);
    await expect(service.getCart(MEMBER)).rejects.toBe(error);
    expect(findOne).toHaveBeenCalledTimes(2);
  });
});
