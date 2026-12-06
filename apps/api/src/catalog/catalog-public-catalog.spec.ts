import { MongoBrandReadAdapter } from '../brand/brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from '../brand/brand-write.mongo.adapter';
import { MongoCatalogBannersAdapter } from './catalog-banners.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { CatalogService } from './catalog.service';
import {
  STORED_CATALOG_CREATOR,
  STORED_CATALOG_EDITOR,
  adminOnlyCatalogFieldsIn,
  storedCatalogBanner,
  storedCatalogProduct,
} from 'src/test-support/stored-catalog';

/*
 * GET /catalog/home, GET /catalog/products and GET /catalog/products/:slug
 * need no login. Each returned the stored banner and product records whole,
 * including `created_by` and `updated_by`, which hold the email address of
 * the admin who wrote them. These tests read the serialised response, as an
 * anonymous caller would. The admin catalogue lists keep the full record.
 */

function listQuery(value: unknown) {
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

function oneQuery(value: unknown) {
  const query = {
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(value),
  };
  query.lean.mockReturnValue(query);
  return query;
}

function serviceWith({
  banners = [] as unknown[],
  products = [] as unknown[],
}) {
  const bannerModel = { find: jest.fn().mockReturnValue(listQuery(banners)) };
  const productModel = {
    find: jest.fn().mockReturnValue(listQuery(products)),
    findOne: jest.fn().mockReturnValue(oneQuery(products[0] ?? null)),
  };
  const brandModel = { find: jest.fn().mockReturnValue(listQuery([])) };
  return new CatalogService(
    new MongoCatalogBannersAdapter(bannerModel as never),
    new MongoCatalogProductsAdapter(productModel as never),
    new MongoBrandReadAdapter(
      brandModel as never,
      undefined as never,
      undefined as never,
      undefined as never,
    ),
    new MongoBrandWriteAdapter(brandModel as never),
  );
}

function serialised(value: unknown) {
  return JSON.parse(JSON.stringify(value));
}

function expectNoAdminIdentity(json: unknown) {
  const text = JSON.stringify(json);
  expect(adminOnlyCatalogFieldsIn(json)).toEqual([]);
  expect(text).not.toContain(STORED_CATALOG_CREATOR);
  expect(text).not.toContain(STORED_CATALOG_EDITOR);
  expect(text).not.toContain('@gogocash.co');
}

function bannerFieldsTheAppReads(
  banner: ReturnType<typeof storedCatalogBanner>,
) {
  // apps/app/src/catalog/types.ts CustomerCatalogBanner
  return {
    _id: String(banner._id),
    title: 'Flash sale',
    subtitle: 'This weekend only',
    image_url: banner.image_url,
    image_alt: 'Flash sale banner',
    placement: 'home_hero',
    cta_type: 'product',
    cta_value: 'ggc-tote',
  };
}

function productFieldsTheAppReads(
  product: ReturnType<typeof storedCatalogProduct>,
) {
  // apps/app/src/catalog/types.ts CustomerCatalogProduct
  return {
    _id: String(product._id),
    title: 'GoGoCash tote',
    slug: 'ggc-tote',
    description: 'Canvas tote bag',
    brand_id: String(product.brand_id),
    shop_slug: 'ggc-shop',
    default_sku: 'TOTE-1',
    price_amount: 49900,
    currency: 'THB',
    inventory_quantity: 12,
    reserved_quantity: 2,
    images: product.images,
    status: 'published',
  };
}

describe('Catalog public routes > public banner and product shape', () => {
  it('GET /catalog/home > given a published banner and product with audit fields > then the serialised response carries no admin identity', async () => {
    const banner = storedCatalogBanner();
    const product = storedCatalogProduct();
    const service = serviceWith({ banners: [banner], products: [product] });

    const json = serialised(await service.getHome({}));

    expectNoAdminIdentity(json);
    expect(json.banners).toEqual([bannerFieldsTheAppReads(banner)]);
    expect(json.products).toEqual([productFieldsTheAppReads(product)]);
  });

  it('GET /catalog/products > given a published product with audit fields > then the serialised list carries only the app fields', async () => {
    const product = storedCatalogProduct();
    const service = serviceWith({ products: [product] });

    const json = serialised(await service.listPublishedProducts());

    expectNoAdminIdentity(json);
    expect(json).toEqual([productFieldsTheAppReads(product)]);
  });

  it('GET /catalog/products/:slug > given a published product with audit fields > then the serialised product carries only the app fields', async () => {
    const product = storedCatalogProduct();
    const service = serviceWith({ products: [product] });

    const json = serialised(await service.getPublishedProduct('ggc-tote'));

    expectNoAdminIdentity(json);
    expect(json).toEqual(productFieldsTheAppReads(product));
  });

  it('GET /admin/catalog/banners and /admin/catalog/products > given the same records > then admin keeps the audit fields behind admin auth', async () => {
    const banner = storedCatalogBanner();
    const product = storedCatalogProduct();
    const service = serviceWith({ banners: [banner], products: [product] });

    const banners = serialised(await service.listAdminBanners());
    const products = serialised(await service.listAdminProducts());

    expect(banners[0]).toEqual(
      expect.objectContaining({
        created_by: STORED_CATALOG_CREATOR,
        updated_by: STORED_CATALOG_EDITOR,
        priority: 7,
      }),
    );
    expect(products[0]).toEqual(
      expect.objectContaining({
        created_by: STORED_CATALOG_CREATOR,
        updated_by: STORED_CATALOG_EDITOR,
        variants: expect.any(Array),
      }),
    );
  });
});
