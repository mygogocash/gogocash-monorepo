import { Types } from 'mongoose';

import type { CatalogProductWritesContractHarness } from './catalog-product-writes.port.contract';

/**
 * The contract every `CatalogProductsPort` adapter keeps for the slug check
 * before a product write (#6464 Part K4). It runs on the product writes'
 * harness (`catalog-product-writes.port.contract.ts`), on a real replica set
 * and over the fake store. It pins what the product create, the product
 * update and the Brand import approval rely on: which products hold a slug
 * (any status, compared exactly), the one product an update leaves out, the
 * transaction a check inside the approval joins, and store errors.
 *
 * Every test stores a decoy beside its target, so a check that drops its
 * filter answers from the decoy. Every failure test first makes the same call
 * on a healthy port, so it fails against a stub whose methods all throw.
 */
const id = (n: number) =>
  new Types.ObjectId(`64640b400000000000000${String(n).padStart(3, '0')}`);
const BRAND = new Types.ObjectId('64640b4b0000000000000001');

function product(n: number, fields: Record<string, unknown> = {}) {
  return {
    _id: id(n),
    title: `Product ${n}`,
    slug: `product-${n}`,
    brand_id: BRAND,
    default_sku: `SKU-${n}`,
    price_amount: 100 + n,
    currency: 'THB',
    ...fields,
  };
}

export function describeCatalogProductSlugPortContract(
  name: string,
  makeHarness: () => CatalogProductWritesContractHarness,
): void {
  describe(`CatalogProductsPort slug check contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();

    beforeEach(async () => {
      await h.reset();
    });

    it("answers true for another product's slug, of any status, and false for a slug no product has", async () => {
      await h.storeProducts(
        product(1, { slug: 'decoy' }),
        product(2, { slug: 'jasmine-tin', status: 'archived' }),
        product(3, { slug: 'rice-bag', status: 'published' }),
      );

      await expect(port().isSlugTaken('jasmine-tin')).resolves.toBe(true);
      await expect(port().isSlugTaken('rice-bag')).resolves.toBe(true);
      await expect(port().isSlugTaken('jasmine')).resolves.toBe(false);
      await expect(port().isSlugTaken('jasmine-tin-2')).resolves.toBe(false);
    });

    it('leaves the product being edited out, and only that product', async () => {
      await h.storeProducts(
        product(1, { slug: 'decoy' }),
        product(2, { slug: 'jasmine-tin' }),
      );

      await expect(port().isSlugTaken('jasmine-tin', id(2))).resolves.toBe(
        false,
      );
      await expect(port().isSlugTaken('jasmine-tin', id(1))).resolves.toBe(
        true,
      );
    });

    it('joins the transaction of the session it is given and sees its uncommitted product; without the session it is not there', async () => {
      await h.storeProducts(product(1, { slug: 'decoy' }));

      const answers = await h.inTransaction('abort', async (session) => {
        await port().create(
          {
            title: 'Pending',
            slug: 'pending',
            brand_id: BRAND,
            default_sku: 'PEN-1',
            price_amount: 1,
            currency: 'THB',
          },
          session,
        );
        return {
          inside: await port().isSlugTaken('pending', undefined, session),
          insideExcluded: await port().isSlugTaken('decoy', id(1), session),
          outside: await port().isSlugTaken('pending'),
        };
      });

      expect(answers).toEqual({
        inside: true,
        insideExcluded: false,
        outside: false,
      });
      await expect(port().isSlugTaken('pending')).resolves.toBe(false);
    });

    it('throws when the store fails, in a session and out of one', async () => {
      await h.storeProducts(product(2, { slug: 'jasmine-tin' }));

      await expect(port().isSlugTaken('jasmine-tin')).resolves.toBe(true);
      await expect(h.brokenPort().isSlugTaken('jasmine-tin')).rejects.toThrow();
      await expect(
        h.inTransaction('abort', (session) =>
          h.brokenPort().isSlugTaken('jasmine-tin', undefined, session),
        ),
      ).rejects.toThrow();
    });
  });
}
