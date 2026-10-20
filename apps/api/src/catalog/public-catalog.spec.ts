import {
  PUBLIC_CATALOG_BANNER_FIELDS,
  PUBLIC_CATALOG_PRODUCT_FIELDS,
  toPublicCatalogBanner,
  toPublicCatalogProduct,
} from './public-catalog';
import type { CatalogBanner } from './schemas/catalog-banner.schema';
import type { CatalogProduct } from './schemas/catalog-product.schema';
import {
  adminOnlyCatalogFieldsIn,
  storedCatalogBanner,
  storedCatalogProduct,
} from 'src/test-support/stored-catalog';

function bannerJson(overrides: Record<string, unknown> = {}) {
  const banner = storedCatalogBanner(overrides);
  return JSON.parse(
    JSON.stringify(toPublicCatalogBanner(banner as unknown as CatalogBanner)),
  );
}

function productJson(overrides: Record<string, unknown> = {}) {
  const product = storedCatalogProduct(overrides);
  return JSON.parse(
    JSON.stringify(
      toPublicCatalogProduct(product as unknown as CatalogProduct),
    ),
  );
}

describe('toPublicCatalogBanner', () => {
  it('toPublicCatalogBanner > given a stored banner with audit and scheduling fields > then the JSON carries only the allowlist', () => {
    const json = bannerJson();

    expect(Object.keys(json).sort()).toEqual(
      [...PUBLIC_CATALOG_BANNER_FIELDS].sort(),
    );
    expect(adminOnlyCatalogFieldsIn(json)).toEqual([]);
    expect(JSON.stringify(json)).not.toContain('@gogocash.co');
  });

  it('toPublicCatalogBanner > given a banner without its optional text > then those keys are omitted, not blank', () => {
    const json = bannerJson({
      subtitle: undefined,
      image_alt: '',
      cta_type: undefined,
      cta_value: '   ',
    });

    expect(json).not.toHaveProperty('subtitle');
    expect(json).not.toHaveProperty('image_alt');
    expect(json).not.toHaveProperty('cta_type');
    expect(json).not.toHaveProperty('cta_value');
    expect(json).toEqual(
      expect.objectContaining({ title: 'Flash sale', placement: 'home_hero' }),
    );
  });
});

describe('toPublicCatalogProduct', () => {
  it('toPublicCatalogProduct > given a stored product with audit and merchandising fields > then the JSON carries only the allowlist', () => {
    const json = productJson();

    expect(Object.keys(json).sort()).toEqual(
      [...PUBLIC_CATALOG_PRODUCT_FIELDS].sort(),
    );
    expect(adminOnlyCatalogFieldsIn(json)).toEqual([]);
    expect(JSON.stringify(json)).not.toContain('@gogocash.co');
  });

  it('toPublicCatalogProduct > given ObjectId ids and a mixed images array > then ids are strings and only image URLs remain', () => {
    const product = storedCatalogProduct({
      images: ['https://media.gogocash.co/a.webp', '', null, { url: 'x' }],
    });

    const json = JSON.parse(
      JSON.stringify(
        toPublicCatalogProduct(product as unknown as CatalogProduct),
      ),
    );

    expect(json._id).toBe(String(product._id));
    expect(json.brand_id).toBe(String(product.brand_id));
    expect(json.images).toEqual(['https://media.gogocash.co/a.webp']);
  });

  it('toPublicCatalogProduct > given a product without description or shop > then those keys are omitted and amounts keep their integer value', () => {
    const json = productJson({ description: '', shop_slug: undefined });

    expect(json).not.toHaveProperty('description');
    expect(json).not.toHaveProperty('shop_slug');
    expect(json.price_amount).toBe(49900);
    expect(json.inventory_quantity).toBe(12);
  });
});
