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

describe('public catalogue media origin', () => {
  const originalPublicBaseUrl = process.env.R2_PUBLIC_BASE_URL;
  const originalExtraOrigins = process.env.R2_TRUSTED_EXTRA_ORIGINS;
  const originalRailway = process.env.RAILWAY_ENVIRONMENT_NAME;

  function restoreEnv(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  beforeEach(() => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media.gogocash.co';
    delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
  });

  afterEach(() => {
    restoreEnv('R2_PUBLIC_BASE_URL', originalPublicBaseUrl);
    restoreEnv('R2_TRUSTED_EXTRA_ORIGINS', originalExtraOrigins);
    restoreEnv('RAILWAY_ENVIRONMENT_NAME', originalRailway);
  });

  it('toPublicCatalogBanner > given an image on the GoGo media origin > then image_url is kept', () => {
    const json = bannerJson({
      image_url: 'https://media.gogocash.co/catalog/banners/hero.webp',
    });

    expect(json.image_url).toBe(
      'https://media.gogocash.co/catalog/banners/hero.webp',
    );
  });

  it.each([
    ['a third-party host', 'https://cdn.example.com/hero.webp'],
    ['plain http on the GoGo host', 'http://media.gogocash.co/hero.webp'],
    ['a look-alike host', 'https://media.gogocash.co.evil.example/hero.webp'],
    ['a non-URL value', 'javascript:alert(1)'],
  ])(
    'toPublicCatalogBanner > given an image on %s > then image_url is omitted so the app shows its placeholder',
    (_label, imageUrl) => {
      const json = bannerJson({ image_url: imageUrl });

      expect(json).not.toHaveProperty('image_url');
      expect(json).toEqual(
        expect.objectContaining({
          title: 'Flash sale',
          placement: 'home_hero',
        }),
      );
    },
  );

  it('toPublicCatalogBanner > given production and a staging-bucket image listed as an extra origin > then image_url is omitted', () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    process.env.R2_TRUSTED_EXTRA_ORIGINS = 'https://media-staging.gogocash.co';

    const json = bannerJson({
      image_url: 'https://media-staging.gogocash.co/catalog/hero.webp',
    });

    expect(json).not.toHaveProperty('image_url');
  });

  it('toPublicCatalogProduct > given a mix of trusted and untrusted images > then only GoGo media images remain, in order', () => {
    const json = productJson({
      images: [
        'https://cdn.example.com/a.webp',
        'https://media.gogocash.co/catalog/products/b.webp',
        'http://media.gogocash.co/c.webp',
        'https://media.gogocash.co/catalog/products/d.webp',
      ],
    });

    expect(json.images).toEqual([
      'https://media.gogocash.co/catalog/products/b.webp',
      'https://media.gogocash.co/catalog/products/d.webp',
    ]);
  });

  it('toPublicCatalogProduct > given only untrusted images > then images is an empty list', () => {
    const json = productJson({
      images: ['https://cdn.example.com/a.webp'],
    });

    expect(json.images).toEqual([]);
  });
});
