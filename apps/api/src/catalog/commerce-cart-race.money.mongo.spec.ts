/**
 * #6464 (fix before Part K6): two requests for one member's cart at the same
 * moment, on a real MongoDB replica set. Each worker is its own
 * `CommerceService` over its own Mongoose connection, as two API instances.
 *
 * - First reads: exactly one active cart per member, with the partial unique
 *   index from `cart-active-index.migration.ts` created in the test database.
 * - Adds of two different items: both lines are kept, with their quantities.
 * - A repeated read returns the same cart; a repeated add of the same item
 *   follows today's rule (the new quantity replaces the old) and never adds a
 *   second line.
 *
 * Run: npm run test:mongo -- src/catalog/commerce-cart-race.money.mongo.spec.ts
 */
import { randomUUID } from 'node:crypto';

import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  ACTIVE_CART_INDEX,
  migrateActiveCartIndex,
  type ActiveCartIndexDatabase,
} from './cart-active-index.migration';
import { CommerceService } from './commerce.service';
import type { CommercePaymentProvider } from './providers/commerce-payment.provider';
import { Cart, CartSchema } from './schemas/cart.schema';
import {
  CatalogProduct,
  CatalogProductSchema,
} from './schemas/catalog-product.schema';

const URI = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = URI ? describe : describe.skip;

const ROUNDS = 20;
const TEA = new Types.ObjectId('0000000000000000000a6401');
const COFFEE = new Types.ObjectId('0000000000000000000a6402');

const unusedPaymentProvider = {} as CommercePaymentProvider;

function workerOn(connection: Connection): CommerceService {
  const cartModel = connection.model(Cart.name, CartSchema) as Model<Cart>;
  const productModel = connection.model(
    CatalogProduct.name,
    CatalogProductSchema,
  ) as Model<CatalogProduct>;
  const unused = {} as never;
  return new CommerceService(
    cartModel,
    productModel,
    unused,
    unused,
    unused,
    unusedPaymentProvider,
  );
}

function newMember(): string {
  return new Types.ObjectId().toHexString();
}

describeMongo('commerce cart, two workers at once (#6464)', () => {
  let first: Connection;
  let second: Connection;
  let workerA: CommerceService;
  let workerB: CommerceService;

  const carts = () => first.db!.collection(ACTIVE_CART_INDEX.collection);
  const activeCarts = (userId: string) =>
    carts().countDocuments({ user_id: userId, status: 'active' });

  beforeAll(async () => {
    const database = `commerce_cart_race_${randomUUID().slice(0, 8)}`;
    const uri = localMongoDatabaseUri(URI!, database);
    // autoIndex off: the schema's own indexes are built below, like the API,
    // and the active-cart index only by its migration.
    first = await mongoose
      .createConnection(uri, { autoIndex: false })
      .asPromise();
    second = await mongoose
      .createConnection(uri, { autoIndex: false })
      .asPromise();
    workerA = workerOn(first);
    workerB = workerOn(second);
    await first.model(Cart.name).createCollection();
    await first.model(Cart.name).createIndexes();

    const report = await migrateActiveCartIndex(
      first.db as unknown as ActiveCartIndexDatabase,
      { apply: true },
    );
    expect(report.index).toMatchObject({ action: 'created', ready: true });

    await first.db!.collection('catalog_products').insertMany([
      {
        _id: TEA,
        title: 'Tea box',
        slug: 'race-tea-box',
        status: 'published',
        default_sku: 'TEA-BOX',
        price_amount: 120,
        currency: 'THB',
        inventory_quantity: 50,
        reserved_quantity: 0,
        images: [],
        variants: [],
      },
      {
        _id: COFFEE,
        title: 'Coffee bag',
        slug: 'race-coffee-bag',
        status: 'published',
        default_sku: 'COFFEE-BAG',
        price_amount: 75,
        currency: 'THB',
        inventory_quantity: 50,
        reserved_quantity: 0,
        images: [],
        variants: [],
      },
    ]);
  });

  afterAll(async () => {
    await first?.dropDatabase();
    await Promise.all([first?.close(), second?.close()]);
  });

  it('keeps one active cart per member when two first reads arrive together', async () => {
    const perRound: number[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const member = newMember();
      const [a, b] = await Promise.all([
        workerA.getCart(member),
        workerB.getCart(member),
      ]);
      expect(String(a._id)).toBe(String(b._id));
      perRound.push(await activeCarts(member));
    }
    expect(perRound).toEqual(Array(ROUNDS).fill(1));
  });

  it('keeps both lines when two different items are added together', async () => {
    const lost: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const member = newMember();
      await workerA.getCart(member);
      await Promise.all([
        workerA.upsertCartItem(member, {
          product_id: TEA.toHexString(),
          variant_sku: 'TEA-BOX',
          quantity: 2,
        }),
        workerB.upsertCartItem(member, {
          product_id: COFFEE.toHexString(),
          variant_sku: 'COFFEE-BAG',
          quantity: 3,
        }),
      ]);
      const cart = await carts().findOne({ user_id: member, status: 'active' });
      const lines = Object.fromEntries(
        (cart?.items ?? []).map((line: Record<string, unknown>) => [
          line.variant_sku,
          line.quantity,
        ]),
      );
      const expected = { 'TEA-BOX': 2, 'COFFEE-BAG': 3 };
      if (
        JSON.stringify(lines, Object.keys(expected)) !==
          JSON.stringify(expected) ||
        cart?.items.length !== 2 ||
        cart?.subtotal_amount !== 2 * 120 + 3 * 75
      ) {
        lost.push(
          `round ${round}: ${JSON.stringify(lines)} subtotal ${cart?.subtotal_amount}`,
        );
      }
    }
    expect(lost).toEqual([]);
  });

  it('keeps the added line when another request removes a different line at the same moment', async () => {
    const lost: string[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const member = newMember();
      await workerA.upsertCartItem(member, {
        product_id: TEA.toHexString(),
        variant_sku: 'TEA-BOX',
        quantity: 1,
      });
      await Promise.all([
        workerA.removeCartItem(member, TEA.toHexString(), 'TEA-BOX'),
        workerB.upsertCartItem(member, {
          product_id: COFFEE.toHexString(),
          variant_sku: 'COFFEE-BAG',
          quantity: 4,
        }),
      ]);
      const cart = await carts().findOne({ user_id: member, status: 'active' });
      const skus = (cart?.items ?? []).map(
        (line: Record<string, unknown>) =>
          `${line.variant_sku}x${line.quantity}`,
      );
      if (
        JSON.stringify(skus) !== JSON.stringify(['COFFEE-BAGx4']) ||
        cart?.subtotal_amount !== 4 * 75
      ) {
        lost.push(
          `round ${round}: ${JSON.stringify(skus)} subtotal ${cart?.subtotal_amount}`,
        );
      }
    }
    expect(lost).toEqual([]);
  });

  it('returns the same cart id when the first read is repeated', async () => {
    const member = newMember();
    const created = await workerA.getCart(member);
    const again = await workerA.getCart(member);
    const fromOther = await workerB.getCart(member);
    expect(String(again._id)).toBe(String(created._id));
    expect(String(fromOther._id)).toBe(String(created._id));
    expect(await activeCarts(member)).toBe(1);
  });

  it('replaces the quantity of a repeated add and never adds a second line', async () => {
    const member = newMember();
    const addOn = (worker: CommerceService, quantity: number) =>
      worker.upsertCartItem(member, {
        product_id: TEA.toHexString(),
        variant_sku: 'TEA-BOX',
        quantity,
      });
    const add = (quantity: number) => addOn(workerA, quantity);
    await add(2);
    const repeated = await add(2);
    expect(repeated?.items).toHaveLength(1);
    expect(repeated?.items[0]).toMatchObject({
      variant_sku: 'TEA-BOX',
      quantity: 2,
    });
    expect(repeated?.subtotal_amount).toBe(240);

    const changed = await add(5);
    expect(changed?.items).toHaveLength(1);
    expect(changed?.items[0]).toMatchObject({ quantity: 5 });
    expect(changed?.subtotal_amount).toBe(600);

    // The same add from two workers at once still leaves one line.
    await Promise.all([addOn(workerA, 3), addOn(workerB, 3)]);
    const cart = await carts().findOne({ user_id: member, status: 'active' });
    expect(cart?.items).toHaveLength(1);
    expect(cart?.items[0]).toMatchObject({ quantity: 3 });
    expect(cart?.subtotal_amount).toBe(360);
  });

  it('throws any other insert error as before', async () => {
    // An empty user id fails the schema's required check, not the index.
    await expect(workerA.getCart('')).rejects.toThrow(/user_id/);
  });
});
