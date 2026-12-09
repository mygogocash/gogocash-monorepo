import { Types, type ClientSession } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { CatalogProductsPort } from './catalog-products.port';

/**
 * The contract every `CatalogProductsPort` adapter keeps for the product
 * writes (#6464 Part K3); `catalog-products.port.contract.ts` is the reads'
 * (K2). The MongoDB adapter runs it on a real replica set and over the fake
 * store; a Postgres adapter runs the same suite, so they cannot drift. It
 * pins what the product create, update and archive routes and the Brand
 * import approval rely on and a recording cannot see on its own: that a
 * create applies the schema and answers the product with its keys in the
 * order the create built them (the route's body bytes); that a create with
 * a session lives and dies with its transaction; that a taken slug is the
 * store's own refusal and stores nothing; that the id read answers the row
 * as stored; and that an update lands only on its product, only at the
 * version given, and answers the row after the write as stored.
 *
 * Every read and update test stores a decoy beside its target, so a call
 * that drops its filter reaches the decoy. Every failure test first makes
 * the same call on a healthy port, so it fails against a stub whose methods
 * all throw.
 */
export interface CatalogProductWritesContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): CatalogProductsPort;
  /** A port whose store fails every read and refuses every write. */
  brokenPort(): CatalogProductsPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Stores these products as given, outside the port, in this order. */
  storeProducts(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Every stored product, read outside the port, in the order stored. */
  storedProducts(): Promise<Array<Record<string, unknown>>>;
  /**
   * Runs `work` with a session inside a transaction, then commits or aborts
   * that transaction, and answers what `work` answered.
   */
  inTransaction<T>(
    outcome: 'commit' | 'abort',
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T>;
  /**
   * Whether `updateAtVersion` allows a negative `price_amount` (Mongo skips
   * schema validators on `findOneAndUpdate`; Postgres enforces
   * `catalog_products_price_amount_min CHECK (price_amount >= 0)`). Defaults
   * to `true`.
   */
  allowsNegativePriceUpdate?: boolean;
}

const id = (n: number) =>
  new Types.ObjectId(`64640b300000000000000${String(n).padStart(3, '0')}`);
const brand = (n: number) =>
  new Types.ObjectId(`64640b3b0000000000000${String(n).padStart(3, '0')}`);

const NOW = new Date('2099-04-05T04:00:00.000Z');

type StoredProduct = Record<string, unknown> & { _id: Types.ObjectId };

/** A stored product with only the fields given (and the required ones). */
function product(
  n: number,
  fields: Record<string, unknown> = {},
): StoredProduct {
  return {
    _id: id(n),
    title: `Product ${n}`,
    slug: `product-${n}`,
    brand_id: brand(1),
    default_sku: `SKU-${n}`,
    price_amount: 100 + n,
    currency: 'THB',
    ...fields,
  };
}

/** A product with every field the schema stores. */
function fullProduct(
  n: number,
  fields: Record<string, unknown> = {},
): StoredProduct {
  return product(n, {
    description: `Description ${n}`,
    offer_id: new Types.ObjectId('64640b3c0000000000000001'),
    shop_slug: 'tea-house',
    inventory_quantity: 7,
    reserved_quantity: 2,
    images: ['https://media.example.invalid/p.webp'],
    variants: [
      {
        sku: `SKU-${n}-L`,
        title: 'Large',
        attributes: { size: 'L' },
        price_amount: 150,
        currency: 'THB',
        inventory_quantity: 3,
        reserved_quantity: 1,
        active: true,
        image_url: 'https://media.example.invalid/l.webp',
      },
    ],
    tags: ['tea'],
    status: 'published',
    published_at: new Date('2099-04-03T04:00:00.000Z'),
    scheduled_start_at: new Date('2099-04-04T04:00:00.000Z'),
    scheduled_end_at: new Date('2099-04-06T04:00:00.000Z'),
    seo_title: `SEO ${n}`,
    seo_description: `SEO description ${n}`,
    created_by: 'creator@example.invalid',
    updated_by: 'editor@example.invalid',
    createdAt: new Date('2099-01-01T00:00:00.000Z'),
    updatedAt: new Date('2099-02-01T00:00:00.000Z'),
    __v: 0,
    ...fields,
  });
}

/** A new product's fields, as `CatalogService` builds them. */
function newProduct(
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    title: 'Jasmine tin',
    slug: 'jasmine-tin',
    brand_id: brand(1),
    default_sku: 'JAS-1',
    price_amount: 120,
    currency: 'THB',
    ...fields,
  };
}

const ids = (rows: ReadonlyArray<Record<string, unknown>>) =>
  rows.map((row) => String(row._id));
const idsOf = (...ns: number[]) => ns.map((n) => String(id(n)));

export function describeCatalogProductWritesPortContract(
  name: string,
  makeHarness: () => CatalogProductWritesContractHarness,
): void {
  describe(`CatalogProductsPort writes contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();

    beforeEach(async () => {
      await h.reset();
    });

    describe('create', () => {
      it('stores the product with the schema applied and answers it as the create built it, its keys in that order', async () => {
        const before = Date.now();
        const answered = await port().create(
          newProduct({
            status: 'published',
            title: '  Jasmine tin ',
            currency: 'thb',
            offer_id: undefined,
            published_at: NOW,
            not_in_the_schema: 'dropped',
            created_by: 'creator@example.invalid',
            updated_by: 'creator@example.invalid',
          }),
          null,
        );
        const after = Date.now();

        expect(answered).toEqual({
          _id: expect.any(Types.ObjectId),
          title: 'Jasmine tin',
          slug: 'jasmine-tin',
          brand_id: brand(1),
          default_sku: 'JAS-1',
          price_amount: 120,
          currency: 'THB',
          inventory_quantity: 0,
          reserved_quantity: 0,
          images: [],
          variants: [],
          tags: [],
          status: 'published',
          published_at: NOW,
          created_by: 'creator@example.invalid',
          updated_by: 'creator@example.invalid',
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
          __v: 0,
        });
        expect(Object.keys(answered)).toEqual([
          'title',
          'slug',
          'brand_id',
          'default_sku',
          'price_amount',
          'currency',
          'inventory_quantity',
          'reserved_quantity',
          'images',
          'tags',
          'status',
          'published_at',
          'created_by',
          'updated_by',
          '_id',
          // Mongoose fills a list of subdocuments the fields do not name
          // after the _id.
          'variants',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        const createdAt = (answered.createdAt as Date).getTime();
        expect(createdAt).toBeGreaterThanOrEqual(before);
        expect(createdAt).toBeLessThanOrEqual(after);
        expect(answered.updatedAt).toEqual(answered.createdAt);
        expectPlainRow([answered]);

        const stored = await h.storedProducts();
        expect(stored).toEqual([answered]);
        // The stored row has its _id first, so an answer read back after the
        // insert would carry a different key order from the created one.
        expect(Object.keys(stored[0]!)[0]).toBe('_id');
      });

      it('keeps a list the fields name as undefined in its schema position, as the admin route sends it', async () => {
        const answered = await port().create(
          newProduct({
            variants: undefined,
            images: undefined,
            scheduled_start_at: undefined,
          }),
          null,
        );

        expect(answered).toMatchObject({ variants: [], images: [] });
        expect(answered).not.toHaveProperty('scheduled_start_at');
        expect(Object.keys(answered)).toEqual([
          'title',
          'slug',
          'brand_id',
          'default_sku',
          'price_amount',
          'currency',
          'inventory_quantity',
          'reserved_quantity',
          'images',
          'variants',
          'tags',
          'status',
          '_id',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        expect(await h.storedProducts()).toEqual([answered]);
      });

      it('stores a product of the status given, with its variants as given', async () => {
        const variant = {
          sku: 'JAS-1-L',
          title: 'Large',
          attributes: { size: 'L' },
          price_amount: 150,
          currency: 'THB',
          inventory_quantity: 3,
          reserved_quantity: 0,
          active: true,
          image_url: 'https://media.example.invalid/l.webp',
        };

        const answered = await port().create(
          newProduct({
            status: 'draft',
            inventory_quantity: 4,
            variants: [variant],
            tags: ['tea'],
          }),
          null,
        );

        expect(answered).toMatchObject({
          status: 'draft',
          inventory_quantity: 4,
          variants: [variant],
          tags: ['tea'],
        });
        expect(answered).not.toHaveProperty('published_at');
        expect(Object.keys(answered)).toEqual([
          'title',
          'slug',
          'brand_id',
          'default_sku',
          'price_amount',
          'currency',
          'inventory_quantity',
          'reserved_quantity',
          'images',
          'variants',
          'tags',
          'status',
          '_id',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        expect(await h.storedProducts()).toEqual([answered]);
      });

      it('writes inside the transaction of the session given: kept when it commits, gone when it aborts', async () => {
        const committed = await h.inTransaction('commit', (session) =>
          port().create(newProduct({ slug: 'kept' }), session),
        );
        const aborted = await h.inTransaction('abort', (session) =>
          port().create(newProduct({ slug: 'gone' }), session),
        );

        expect(aborted).toMatchObject({ slug: 'gone' });
        expect(await h.storedProducts()).toEqual([committed]);
      });

      it("refuses a slug another product has with the store's own error, and stores nothing", async () => {
        await h.storeProducts(product(1, { slug: 'jasmine-tin' }));

        await expect(port().create(newProduct(), null)).rejects.toThrow();
        expect(ids(await h.storedProducts())).toEqual(idsOf(1));
        await expect(
          port().create(newProduct({ slug: 'jasmine-tin-2' }), null),
        ).resolves.toMatchObject({ slug: 'jasmine-tin-2' });
      });

      it('throws when the store fails', async () => {
        await expect(port().create(newProduct(), null)).resolves.toMatchObject({
          slug: 'jasmine-tin',
        });
        await expect(
          h.brokenPort().create(newProduct({ slug: 'other' }), null),
        ).rejects.toThrow();
      });
    });

    describe('findById', () => {
      it('answers the product with that id as stored, every field kept and no default filled in, as a plain row', async () => {
        const full = fullProduct(2, { legacy_field: 'kept' });
        const bare = product(3);
        await h.storeProducts(full, bare);

        const fullRow = await port().findById(id(2));
        const bareRow = await port().findById(id(3));

        expect(fullRow).toEqual(full);
        expect(bareRow).toEqual(bare);
        expect(Object.keys(bareRow!).sort()).toEqual(Object.keys(bare).sort());
        expectPlainRow([fullRow, bareRow]);
      });

      it('answers null for an id no product has', async () => {
        await h.storeProducts(product(1));

        await expect(port().findById(id(9))).resolves.toBeNull();
      });

      it('throws when the store fails', async () => {
        await h.storeProducts(product(2));

        await expect(port().findById(id(2))).resolves.toMatchObject({
          _id: id(2),
        });
        await expect(h.brokenPort().findById(id(2))).rejects.toThrow();
      });
    });

    describe('updateAtVersion', () => {
      const VERSION = new Date('2099-02-01T00:00:00.000Z');

      it('sets the fields given on that product only, moves its updatedAt, and answers the row after the write as stored', async () => {
        const decoy = product(1, { updatedAt: VERSION });
        await h.storeProducts(decoy, product(2, { updatedAt: VERSION }));
        const before = Date.now();

        const row = await port().updateAtVersion({
          id: id(2),
          set: { title: 'Renamed', inventory_quantity: 9 },
        });

        expect(row).toEqual({
          ...product(2),
          title: 'Renamed',
          inventory_quantity: 9,
          updatedAt: expect.any(Date),
        });
        expect((row!.updatedAt as Date).getTime()).toBeGreaterThanOrEqual(
          before,
        );
        // As stored: no default fills a field the row lacks.
        expect(row).not.toHaveProperty('reserved_quantity');
        expectPlainRow([row]);
        expect(await h.storedProducts()).toEqual([decoy, row]);
      });

      it('replaces a list with the list given', async () => {
        await h.storeProducts(
          product(2, {
            variants: [{ sku: 'A', inventory_quantity: 1 }],
            images: ['https://media.example.invalid/a.webp'],
          }),
        );

        const row = await port().updateAtVersion({
          id: id(2),
          set: { variants: [{ sku: 'B', inventory_quantity: 2 }], images: [] },
        });

        expect(row).toMatchObject({
          variants: [{ sku: 'B', inventory_quantity: 2 }],
          images: [],
        });
      });

      it('lands at the version given, and answers null and changes nothing at any other', async () => {
        await h.storeProducts(product(2, { updatedAt: VERSION }));

        await expect(
          port().updateAtVersion({
            id: id(2),
            expectedUpdatedAt: new Date(VERSION.getTime() - 1),
            set: { title: 'Older' },
          }),
        ).resolves.toBeNull();
        await expect(
          port().updateAtVersion({
            id: id(2),
            expectedUpdatedAt: new Date(VERSION.getTime() + 1),
            set: { title: 'Newer' },
          }),
        ).resolves.toBeNull();
        expect(await h.storedProducts()).toEqual([
          product(2, { updatedAt: VERSION }),
        ]);

        await expect(
          port().updateAtVersion({
            id: id(2),
            expectedUpdatedAt: new Date(VERSION.getTime()),
            set: { title: 'Current' },
          }),
        ).resolves.toMatchObject({ _id: id(2), title: 'Current' });
      });

      it('lands only the first of two writes made against one version, even when they race', async () => {
        await h.storeProducts(
          product(2, { updatedAt: VERSION }),
          product(3, { updatedAt: VERSION }),
        );

        const first = await port().updateAtVersion({
          id: id(2),
          expectedUpdatedAt: VERSION,
          set: { inventory_quantity: 9 },
        });
        const second = await port().updateAtVersion({
          id: id(2),
          expectedUpdatedAt: VERSION,
          set: { inventory_quantity: 4 },
        });
        const raced = await Promise.all(
          [5, 6].map((quantity) =>
            port().updateAtVersion({
              id: id(3),
              expectedUpdatedAt: VERSION,
              set: { inventory_quantity: quantity },
            }),
          ),
        );

        expect(first).toMatchObject({ inventory_quantity: 9 });
        expect(second).toBeNull();
        expect(raced.filter((row) => row !== null)).toHaveLength(1);
        const stored = await h.storedProducts();
        expect(stored[0]).toMatchObject({ inventory_quantity: 9 });
        expect(stored[1]).toMatchObject({
          inventory_quantity: raced.find((row) => row !== null)!
            .inventory_quantity,
        });
      });

      it('answers null for an id no product has, and stores nothing', async () => {
        await h.storeProducts(product(1));

        await expect(
          port().updateAtVersion({ id: id(9), set: { title: 'Ghost' } }),
        ).resolves.toBeNull();
        expect(await h.storedProducts()).toEqual([product(1)]);
      });

      it("does not run the schema's validators on the update", async () => {
        if (h.allowsNegativePriceUpdate === false) return;
        await h.storeProducts(product(2));

        await expect(
          port().updateAtVersion({ id: id(2), set: { price_amount: -1 } }),
        ).resolves.toMatchObject({ price_amount: -1 });
      });

      it('throws when the store fails', async () => {
        await h.storeProducts(product(2));

        await expect(
          port().updateAtVersion({ id: id(2), set: { title: 'Healthy' } }),
        ).resolves.toMatchObject({ title: 'Healthy' });
        await expect(
          h.brokenPort().updateAtVersion({ id: id(2), set: { title: 'Down' } }),
        ).rejects.toThrow();
      });
    });
  });
}
