import { MongoBrandReadAdapter } from '../brand/brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from '../brand/brand-write.mongo.adapter';
import { MongoCatalogBannersAdapter } from './catalog-banners.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { CatalogService } from './catalog.service';
import {
  STORED_MAIN_LINK_SETTER,
  adminOnlyBrandFieldsIn,
  storedBrand,
} from 'src/test-support/stored-brand';

/*
 * GET /catalog/shops and GET /catalog/home need no login. Both returned each
 * published Brand as stored, including `main_links[].set_by` (the admin who
 * set the main link) and audit timestamps. These tests read the serialised
 * response, as an anonymous caller would. The admin shop list keeps the full
 * record.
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

function serviceWith(brands: unknown[]) {
  const bannerModel = { find: jest.fn().mockReturnValue(listQuery([])) };
  const productModel = { find: jest.fn().mockReturnValue(listQuery([])) };
  const brandModel = { find: jest.fn().mockReturnValue(listQuery(brands)) };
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

function shopFieldsTheAppReads(brand: ReturnType<typeof storedBrand>) {
  // apps/app/src/catalog/types.ts CustomerCatalogShop
  return {
    _id: String(brand._id),
    brand_name: 'Agoda',
    brand_slug: 'agoda',
    logo: brand.logo,
    logo_circle: brand.logo_circle,
    banner: brand.banner,
    shop_slug: 'agoda-shop',
    support_email: 'help@agoda.example',
    support_url: 'https://agoda.example/help',
  };
}

describe('Catalog public shops > public Brand shape', () => {
  const originalPublicBaseUrl = process.env.R2_PUBLIC_BASE_URL;
  const originalExtraOrigins = process.env.R2_TRUSTED_EXTRA_ORIGINS;

  beforeEach(() => {
    delete process.env.R2_PUBLIC_BASE_URL;
    delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
  });

  afterEach(() => {
    if (originalPublicBaseUrl === undefined)
      delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = originalPublicBaseUrl;
    if (originalExtraOrigins === undefined)
      delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
    else process.env.R2_TRUSTED_EXTRA_ORIGINS = originalExtraOrigins;
  });

  it('GET /catalog/shops > given a published Brand with admin-only fields > then the serialised list carries none of them', async () => {
    const brand = storedBrand();
    const service = serviceWith([brand]);

    const json = JSON.parse(JSON.stringify(await service.listPublishedShops()));

    expect(adminOnlyBrandFieldsIn(json)).toEqual([]);
    expect(JSON.stringify(json)).not.toContain(STORED_MAIN_LINK_SETTER);
    expect(JSON.stringify(json)).not.toContain('@gogocash.co');
    expect(json).toEqual([
      expect.objectContaining(shopFieldsTheAppReads(brand)),
    ]);
  });

  it('GET /catalog/home > given a published Brand with admin-only fields > then the serialised shops carry none of them', async () => {
    const brand = storedBrand();
    const service = serviceWith([brand]);

    const json = JSON.parse(JSON.stringify(await service.getHome({})));

    expect(adminOnlyBrandFieldsIn(json.shops)).toEqual([]);
    expect(JSON.stringify(json.shops)).not.toContain(STORED_MAIN_LINK_SETTER);
    expect(json.shops).toEqual([
      expect.objectContaining(shopFieldsTheAppReads(brand)),
    ]);
  });

  it('GET /admin/catalog/shops > given the same Brand > then admin keeps main_links behind admin auth', async () => {
    const brand = storedBrand();
    const service = serviceWith([brand]);

    const json = JSON.parse(JSON.stringify(await service.listAdminShops()));

    expect(json[0].main_links).toEqual([
      expect.objectContaining({ set_by: STORED_MAIN_LINK_SETTER }),
    ]);
  });
});
