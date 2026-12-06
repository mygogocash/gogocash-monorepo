import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { CatalogProductsPort } from './catalog-products.port';

/**
 * The contract every `CatalogProductsPort` adapter keeps (#6464 Part K2). The
 * MongoDB adapter runs it on a real replica set and over the fake store; a
 * Postgres adapter runs the same suite, so they cannot drift. It pins what
 * the product routes rely on and a recording cannot see on its own: which
 * products each read returns, at which schedule bounds and in which order;
 * that the shop, search and brand filters match exactly what they say (a
 * search is literal text, without case); that a read answers the row as
 * stored, with no default filled in; and that a store failure throws.
 *
 * Every read test stores a decoy before its target, so a read that drops its
 * filter returns the decoy. Every failure test first makes the same call on a
 * healthy port, so it fails against a stub whose methods all throw.
 */
export interface CatalogProductsContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): CatalogProductsPort;
  /** A port whose store fails every read. */
  brokenPort(): CatalogProductsPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Stores these products as given, outside the port, in this order. */
  storeProducts(...rows: Array<Record<string, unknown>>): Promise<void>;
}

const id = (n: number) =>
  new Types.ObjectId(`64640b200000000000000${String(n).padStart(3, '0')}`);
const brand = (n: number) =>
  new Types.ObjectId(`64640b2b0000000000000${String(n).padStart(3, '0')}`);

const NOW = new Date('2099-04-05T04:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
const DAY = 24 * 60 * 60 * 1000;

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

/** A published product, live at NOW, with only the fields given. */
function live(n: number, fields: Record<string, unknown> = {}): StoredProduct {
  return product(n, { status: 'published', ...fields });
}

/** A published product with every field the schema stores. */
function fullProduct(
  n: number,
  fields: Record<string, unknown> = {},
): StoredProduct {
  return product(n, {
    description: `Description ${n}`,
    offer_id: new Types.ObjectId('64640b2c0000000000000001'),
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
    published_at: at(-2 * DAY),
    scheduled_start_at: at(-DAY),
    scheduled_end_at: at(DAY),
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

const ids = (rows: ReadonlyArray<{ _id: unknown }>) =>
  rows.map((row) => String(row._id));
const idsOf = (...ns: number[]) => ns.map((n) => String(id(n)));

export function describeCatalogProductsPortContract(
  name: string,
  makeHarness: () => CatalogProductsContractHarness,
): void {
  describe(`CatalogProductsPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();

    beforeEach(async () => {
      await h.reset();
    });

    describe('listPublished', () => {
      it('reads published products only, never a draft, an archived one or one with no status', async () => {
        await h.storeProducts(
          product(1, { status: 'draft' }),
          product(2, { status: 'archived' }),
          product(3),
          live(4),
        );

        const rows = await port().listPublished({ now: NOW, limit: 10 });

        expect(ids(rows)).toEqual(idsOf(4));
      });

      it('reads a product whose schedule holds at now, its bounds included, and none outside it', async () => {
        const published = (day: number) =>
          new Date(`2099-03-0${day}T00:00:00.000Z`);
        await h.storeProducts(
          live(1, { scheduled_start_at: at(1) }),
          live(2, { scheduled_end_at: at(-1) }),
          live(3, {
            scheduled_start_at: at(-2 * DAY),
            scheduled_end_at: at(-DAY),
          }),
          live(4, { published_at: published(4) }),
          live(5, { published_at: published(3), scheduled_start_at: NOW }),
          live(6, { published_at: published(2), scheduled_end_at: NOW }),
          live(7, {
            published_at: published(1),
            scheduled_start_at: at(-DAY),
            scheduled_end_at: at(DAY),
          }),
          live(8, { scheduled_start_at: null }),
          live(9, { scheduled_end_at: null }),
        );

        const rows = await port().listPublished({ now: NOW, limit: 10 });

        // A stored null start or end is no open bound: it neither is missing
        // nor compares with a date.
        expect(ids(rows)).toEqual(idsOf(4, 5, 6, 7));
      });

      it('reads the shop asked for only, by its exact slug, and every shop when none is asked for', async () => {
        await h.storeProducts(
          live(1, { shop_slug: 'tea-house-annex', published_at: at(-1) }),
          live(2, { shop_slug: 'Tea-House', published_at: at(-2) }),
          live(3, { published_at: at(-3) }),
          live(4, { shop_slug: 'tea-house', published_at: at(-4) }),
        );

        expect(
          ids(
            await port().listPublished({
              now: NOW,
              shopSlug: 'tea-house',
              limit: 10,
            }),
          ),
        ).toEqual(idsOf(4));
        expect(
          ids(await port().listPublished({ now: NOW, limit: 10 })),
        ).toEqual(idsOf(1, 2, 3, 4));
      });

      it('reads the titles that contain the search text, trimmed, without case and as literal text', async () => {
        await h.storeProducts(
          live(1, {
            title: 'Green leaf',
            description: 'oolong',
            published_at: at(-1),
          }),
          live(2, { title: 'Jasmine OOLONG tin', published_at: at(-2) }),
          live(3, { title: 'Iced oolong', published_at: at(-3) }),
          live(4, { title: 'Tea (a+)+b set', published_at: at(-4) }),
          live(5, { title: 'Tea aab set', published_at: at(-5) }),
        );

        expect(
          ids(
            await port().listPublished({
              now: NOW,
              search: '  Oolong ',
              limit: 10,
            }),
          ),
        ).toEqual(idsOf(2, 3));
        expect(
          ids(
            await port().listPublished({
              now: NOW,
              search: '(a+)+b',
              limit: 10,
            }),
          ),
        ).toEqual(idsOf(4));
      });

      it('orders by published_at, newest first and a product without one last, then the most recently created, and stops at the limit', async () => {
        const day = (d: number) => new Date(`2099-01-0${d}T00:00:00.000Z`);
        await h.storeProducts(
          live(1, { published_at: day(1), createdAt: day(9) }),
          live(2, { createdAt: day(8) }),
          live(3, { published_at: day(5), createdAt: day(1) }),
          live(4, { published_at: day(5), createdAt: day(3) }),
          live(5, { published_at: day(7), createdAt: day(2) }),
          live(6, { createdAt: day(9) }),
        );

        expect(
          ids(await port().listPublished({ now: NOW, limit: 10 })),
        ).toEqual(idsOf(5, 4, 3, 1, 6, 2));
        expect(ids(await port().listPublished({ now: NOW, limit: 3 }))).toEqual(
          idsOf(5, 4, 3),
        );
      });

      it('answers each row as stored, every field kept and no default filled in, as a plain row', async () => {
        const full = fullProduct(2, { legacy_field: 'kept' });
        const bare = live(3);
        await h.storeProducts(full, bare);

        const rows = await port().listPublished({ now: NOW, limit: 10 });

        expect(rows).toEqual([full, bare]);
        expect(Object.keys(rows[1]!).sort()).toEqual(Object.keys(bare).sort());
        expectPlainRow(rows);
      });

      it('throws when the store fails', async () => {
        await h.storeProducts(live(2));

        await expect(
          port().listPublished({ now: NOW, limit: 10 }),
        ).resolves.toHaveLength(1);
        await expect(
          h.brokenPort().listPublished({ now: NOW, limit: 10 }),
        ).rejects.toThrow();
      });
    });

    describe('findPublishedBySlug', () => {
      it('answers the published product with that exact slug, and no other', async () => {
        await h.storeProducts(
          live(1, { slug: 'tea-pot-large' }),
          live(2, { slug: 'tea-pot' }),
        );

        await expect(
          port().findPublishedBySlug({ now: NOW, slug: 'tea-pot' }),
        ).resolves.toEqual(live(2, { slug: 'tea-pot' }));
      });

      it('answers null for a product that is not published or whose schedule does not hold at now, its bounds included', async () => {
        await h.storeProducts(
          live(1),
          product(2, { status: 'draft', slug: 'draft-one' }),
          product(3, { slug: 'no-status' }),
          live(4, { slug: 'not-yet', scheduled_start_at: at(1) }),
          live(5, { slug: 'ended', scheduled_end_at: at(-1) }),
          live(6, { slug: 'null-start', scheduled_start_at: null }),
          live(7, { slug: 'starts-now', scheduled_start_at: NOW }),
          live(8, { slug: 'ends-now', scheduled_end_at: NOW }),
        );

        for (const slug of [
          'draft-one',
          'no-status',
          'not-yet',
          'ended',
          'null-start',
        ]) {
          await expect(
            port().findPublishedBySlug({ now: NOW, slug }),
          ).resolves.toBeNull();
        }
        expect(
          (await port().findPublishedBySlug({ now: NOW, slug: 'starts-now' }))
            ?._id,
        ).toEqual(id(7));
        expect(
          (await port().findPublishedBySlug({ now: NOW, slug: 'ends-now' }))
            ?._id,
        ).toEqual(id(8));
      });

      it('answers null for a slug no product has', async () => {
        await h.storeProducts(live(1));

        await expect(
          port().findPublishedBySlug({ now: NOW, slug: 'product-1' }),
        ).resolves.toMatchObject({ _id: id(1) });
        await expect(
          port().findPublishedBySlug({ now: NOW, slug: 'missing' }),
        ).resolves.toBeNull();
      });

      it('answers the row as stored, every field kept and no default filled in, as a plain row', async () => {
        const full = fullProduct(2, { legacy_field: 'kept' });
        const bare = live(3);
        await h.storeProducts(full, bare);

        const fullRow = await port().findPublishedBySlug({
          now: NOW,
          slug: 'product-2',
        });
        const bareRow = await port().findPublishedBySlug({
          now: NOW,
          slug: 'product-3',
        });

        expect(fullRow).toEqual(full);
        expect(bareRow).toEqual(bare);
        expect(Object.keys(bareRow!).sort()).toEqual(Object.keys(bare).sort());
        expectPlainRow([fullRow, bareRow]);
      });

      it('throws when the store fails', async () => {
        await h.storeProducts(live(2));

        await expect(
          port().findPublishedBySlug({ now: NOW, slug: 'product-2' }),
        ).resolves.toMatchObject({ _id: id(2) });
        await expect(
          h.brokenPort().findPublishedBySlug({ now: NOW, slug: 'product-2' }),
        ).rejects.toThrow();
      });
    });

    describe('findPublishedById', () => {
      it('answers the published product with that id, and no other', async () => {
        await h.storeProducts(live(1), live(2));

        await expect(
          port().findPublishedById({ now: NOW, id: id(2) }),
        ).resolves.toEqual(live(2));
      });

      it('answers null for a product that is not published or whose schedule does not hold at now, its bounds included', async () => {
        await h.storeProducts(
          live(1),
          product(2, { status: 'draft' }),
          product(3),
          live(4, { scheduled_start_at: at(1) }),
          live(5, { scheduled_end_at: at(-1) }),
          live(6, { scheduled_start_at: null }),
          live(7, { scheduled_start_at: NOW }),
          live(8, { scheduled_end_at: NOW }),
        );

        for (const n of [2, 3, 4, 5, 6]) {
          await expect(
            port().findPublishedById({ now: NOW, id: id(n) }),
          ).resolves.toBeNull();
        }
        expect(
          (await port().findPublishedById({ now: NOW, id: id(7) }))?._id,
        ).toEqual(id(7));
        expect(
          (await port().findPublishedById({ now: NOW, id: id(8) }))?._id,
        ).toEqual(id(8));
      });

      it('answers null for an id no product has', async () => {
        await h.storeProducts(live(1));

        await expect(
          port().findPublishedById({ now: NOW, id: id(1) }),
        ).resolves.toMatchObject({ _id: id(1) });
        await expect(
          port().findPublishedById({ now: NOW, id: id(9) }),
        ).resolves.toBeNull();
      });

      it('answers the row as stored, every field kept and no default filled in, as a plain row', async () => {
        const full = fullProduct(2, { legacy_field: 'kept' });
        const bare = live(3);
        await h.storeProducts(full, bare);

        const fullRow = await port().findPublishedById({ now: NOW, id: id(2) });
        const bareRow = await port().findPublishedById({ now: NOW, id: id(3) });

        expect(fullRow).toEqual(full);
        expect(bareRow).toEqual(bare);
        expect(Object.keys(bareRow!).sort()).toEqual(Object.keys(bare).sort());
        expectPlainRow([fullRow, bareRow]);
      });

      it('throws when the store fails', async () => {
        await h.storeProducts(live(2));

        await expect(
          port().findPublishedById({ now: NOW, id: id(2) }),
        ).resolves.toMatchObject({ _id: id(2) });
        await expect(
          h.brokenPort().findPublishedById({ now: NOW, id: id(2) }),
        ).rejects.toThrow();
      });
    });

    describe('listForAdmin', () => {
      it('reads products of every status and schedule, the most recently updated first, and stops at the limit', async () => {
        const updated = (day: number) =>
          new Date(`2099-03-0${day}T00:00:00.000Z`);
        await h.storeProducts(
          product(1, { status: 'draft', updatedAt: updated(2) }),
          product(2, { status: 'archived', updatedAt: updated(5) }),
          live(3, { scheduled_end_at: at(-DAY), updatedAt: updated(9) }),
          product(4, { updatedAt: updated(1) }),
        );

        expect(ids(await port().listForAdmin({ limit: 10 }))).toEqual(
          idsOf(3, 2, 1, 4),
        );
        expect(ids(await port().listForAdmin({ limit: 2 }))).toEqual(
          idsOf(3, 2),
        );
      });

      it('reads the shop asked for only, by its exact slug', async () => {
        await h.storeProducts(
          product(1, { shop_slug: 'tea-house-annex', updatedAt: at(2) }),
          product(2, { updatedAt: at(1) }),
          product(3, { shop_slug: 'tea-house', updatedAt: at(0) }),
        );

        expect(
          ids(await port().listForAdmin({ shopSlug: 'tea-house', limit: 10 })),
        ).toEqual(idsOf(3));
      });

      it('reads the titles that contain the search text, trimmed, without case and as literal text', async () => {
        await h.storeProducts(
          product(1, {
            title: 'Green leaf',
            description: 'oolong',
            updatedAt: at(3),
          }),
          product(2, { title: 'OOLONG tin', updatedAt: at(2) }),
          product(3, { title: 'Tea (a+)+b set', updatedAt: at(1) }),
          product(4, { title: 'Tea aab set', updatedAt: at(0) }),
        );

        expect(
          ids(await port().listForAdmin({ search: ' oolong  ', limit: 10 })),
        ).toEqual(idsOf(2));
        expect(
          ids(await port().listForAdmin({ search: '(a+)+b', limit: 10 })),
        ).toEqual(idsOf(3));
      });

      it('reads the brands asked for only, none for an empty list, and every brand when none is given', async () => {
        await h.storeProducts(
          product(1, { brand_id: brand(7), updatedAt: at(3) }),
          product(2, { brand_id: brand(2), updatedAt: at(2) }),
          product(3, { brand_id: brand(3), updatedAt: at(1) }),
          product(4, { brand_id: brand(2), updatedAt: at(0) }),
        );

        expect(
          ids(
            await port().listForAdmin({
              brandIds: [brand(2), brand(3)],
              limit: 10,
            }),
          ),
        ).toEqual(idsOf(2, 3, 4));
        await expect(
          port().listForAdmin({ brandIds: [], limit: 10 }),
        ).resolves.toEqual([]);
        expect(ids(await port().listForAdmin({ limit: 10 }))).toEqual(
          idsOf(1, 2, 3, 4),
        );
      });

      it('applies the shop, search and brand filters together', async () => {
        await h.storeProducts(
          product(1, {
            shop_slug: 'tea-house',
            title: 'Oolong',
            brand_id: brand(9),
            updatedAt: at(4),
          }),
          product(2, {
            shop_slug: 'other',
            title: 'Oolong',
            brand_id: brand(2),
            updatedAt: at(3),
          }),
          product(3, {
            shop_slug: 'tea-house',
            title: 'Green',
            brand_id: brand(2),
            updatedAt: at(2),
          }),
          product(4, {
            shop_slug: 'tea-house',
            title: 'Oolong tin',
            brand_id: brand(2),
            updatedAt: at(1),
          }),
        );

        expect(
          ids(
            await port().listForAdmin({
              shopSlug: 'tea-house',
              search: 'oolong',
              brandIds: [brand(2)],
              limit: 10,
            }),
          ),
        ).toEqual(idsOf(4));
      });

      it('answers each row as stored, every field kept and no default filled in, as a plain row', async () => {
        const full = fullProduct(2, {
          legacy_field: 'kept',
          updatedAt: at(DAY),
        });
        const bare = product(3, { updatedAt: at(0) });
        await h.storeProducts(full, bare);

        const rows = await port().listForAdmin({ limit: 10 });

        expect(rows).toEqual([full, bare]);
        expect(Object.keys(rows[1]!).sort()).toEqual(Object.keys(bare).sort());
        expectPlainRow(rows);
      });

      it('throws when the store fails', async () => {
        await h.storeProducts(product(2));

        await expect(port().listForAdmin({ limit: 10 })).resolves.toHaveLength(
          1,
        );
        await expect(
          h.brokenPort().listForAdmin({ limit: 10 }),
        ).rejects.toThrow();
      });
    });
  });
}
