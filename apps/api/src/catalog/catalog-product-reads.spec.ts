import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';

import { MongoBrandReadAdapter } from '../brand/brand-read.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { CatalogService } from './catalog.service';
import { FakeCatalogProductStore } from './testing/fake-catalog-product-store';

/**
 * #6464 Part K2: what CatalogService asks CatalogProductsPort for, read
 * through the real adapter over the in-memory store. The port's contract pins
 * the reads; this pins the service's side, which the catalog route recordings
 * cover only for slugs already in their stored form: the shop slug and the
 * product slug are normalised, the search and the admin's brand scope are
 * passed on, and each list keeps its default and its cap.
 */

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const BRAND_A = new Types.ObjectId('64640b2b0000000000000a01');
const BRAND_B = new Types.ObjectId('64640b2b0000000000000b01');

function product(n: number, fields: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(
      `64640b2d0000000000000${String(n).padStart(3, '0')}`,
    ),
    title: `Product ${n}`,
    slug: `product-${n}`,
    brand_id: BRAND_A,
    default_sku: `SKU-${n}`,
    price_amount: 100,
    currency: 'THB',
    status: 'published',
    ...fields,
  };
}

function serviceOver(
  store: FakeCatalogProductStore,
  offerModel?: { distinct: jest.Mock },
) {
  return new CatalogService(
    {} as never,
    new MongoCatalogProductsAdapter(store.model as never),
    new MongoBrandReadAdapter(
      {} as never,
      offerModel as never,
      undefined as never,
      undefined as never,
    ),
    {} as never,
    offerModel as never,
  );
}

const slugs = (rows: ReadonlyArray<{ slug?: unknown }>) =>
  rows.map((row) => row.slug);

describe('CatalogService product reads through CatalogProductsPort (#6464 Part K2)', () => {
  it('reads the public list by the normalised shop slug', async () => {
    const store = FakeCatalogProductStore.working();
    store.insert([
      product(1, { shop_slug: 'other-shop' }),
      product(2, { shop_slug: 'tea-house' }),
    ]);

    const rows = await serviceOver(store).listPublishedProducts({
      shop_slug: '  Tea House ',
    });

    expect(slugs(rows)).toEqual(['product-2']);
  });

  it('reads the public list by the search text', async () => {
    const store = FakeCatalogProductStore.working();
    store.insert([
      product(1, { title: 'Green leaf' }),
      product(2, { title: 'Oolong tin' }),
    ]);

    const rows = await serviceOver(store).listPublishedProducts({
      search: 'oolong',
    });

    expect(slugs(rows)).toEqual(['product-2']);
  });

  it('reads the product page by the normalised slug, and answers 404 for none', async () => {
    const store = FakeCatalogProductStore.working();
    store.insert([
      product(1, { slug: 'tea' }),
      product(2, { slug: 'tea-pot' }),
    ]);
    const service = serviceOver(store);

    await expect(service.getPublishedProduct(' Tea Pot ')).resolves.toEqual(
      expect.objectContaining({ slug: 'tea-pot' }),
    );
    await expect(service.getPublishedProduct('missing')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('reads the admin list by the normalised shop slug and the search text', async () => {
    const store = FakeCatalogProductStore.working();
    store.insert([
      product(1, { shop_slug: 'tea-house', title: 'Green leaf' }),
      product(2, { shop_slug: 'other-shop', title: 'Oolong' }),
      product(3, { shop_slug: 'tea-house', title: 'Oolong tin' }),
    ]);

    const rows = await serviceOver(store).listAdminProducts({
      shop_slug: ' Tea House',
      search: 'oolong',
    });

    expect(slugs(rows)).toEqual(['product-3']);
  });

  it("reads the admin list within a country admin's brand scope, and none when the scope is empty", async () => {
    const store = FakeCatalogProductStore.working();
    store.insert([
      product(1, { brand_id: BRAND_A }),
      product(2, { brand_id: BRAND_B }),
    ]);
    const inScope = { distinct: jest.fn().mockResolvedValue([BRAND_B]) };
    const noneInScope = { distinct: jest.fn().mockResolvedValue([]) };

    expect(
      slugs(await serviceOver(store, inScope).listAdminProducts({}, TH_ACCESS)),
    ).toEqual(['product-2']);
    await expect(
      serviceOver(store, noneInScope).listAdminProducts({}, TH_ACCESS),
    ).resolves.toEqual([]);
    expect(slugs(await serviceOver(store).listAdminProducts({}))).toEqual(
      expect.arrayContaining(['product-1', 'product-2']),
    );
  });

  it('keeps each list to its default and its cap', async () => {
    const store = FakeCatalogProductStore.working();
    store.insert(Array.from({ length: 120 }, (_, i) => product(i + 1)));
    const service = serviceOver(store);

    expect(await service.listPublishedProducts()).toHaveLength(20);
    expect(await service.listPublishedProducts({ limit: 30 })).toHaveLength(30);
    expect(await service.listPublishedProducts({ limit: 500 })).toHaveLength(
      100,
    );
    expect(await service.listAdminProducts()).toHaveLength(50);
    expect(await service.listAdminProducts({ limit: 60 })).toHaveLength(60);
    expect(await service.listAdminProducts({ limit: 500 })).toHaveLength(100);
  });
});
