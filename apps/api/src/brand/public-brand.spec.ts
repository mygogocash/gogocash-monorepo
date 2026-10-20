import { PUBLIC_BRAND_FIELDS, toPublicBrand } from './public-brand';
import type { Brand } from './schemas/brand.schema';
import {
  STORED_MAIN_LINK_SETTER,
  adminOnlyBrandFieldsIn,
  storedBrand,
} from 'src/test-support/stored-brand';

describe('toPublicBrand', () => {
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

  it('toPublicBrand > given a stored Brand with admin, audit and storage fields > then the JSON carries only the allowlist', () => {
    const brand = storedBrand();

    const json = JSON.parse(
      JSON.stringify(toPublicBrand(brand as unknown as Brand)),
    );

    expect(Object.keys(json).sort()).toEqual([...PUBLIC_BRAND_FIELDS].sort());
    expect(adminOnlyBrandFieldsIn(json)).toEqual([]);
    expect(JSON.stringify(json)).not.toContain(STORED_MAIN_LINK_SETTER);
    expect(JSON.stringify(json)).not.toContain('@gogocash.co');
  });

  it('toPublicBrand > given a stored Brand > then every field the customer app reads keeps its value', () => {
    const brand = storedBrand();

    const json = JSON.parse(
      JSON.stringify(toPublicBrand(brand as unknown as Brand)),
    );

    expect(json).toEqual({
      _id: String(brand._id),
      brand_name: 'Agoda',
      brand_slug: 'agoda',
      logo: brand.logo,
      logo_circle: brand.logo_circle,
      banner: brand.banner,
      logo_asset: {
        url: brand.logo_asset.url,
        content_type: 'image/webp',
        uploaded_at: '2026-10-01T00:00:00.000Z',
      },
      logo_circle_asset: {
        url: brand.logo_circle_asset.url,
        content_type: 'image/webp',
        uploaded_at: '2026-10-01T00:00:00.000Z',
      },
      banner_asset: {
        url: brand.banner_asset.url,
        content_type: 'image/webp',
        uploaded_at: '2026-10-01T00:00:00.000Z',
      },
      shop_slug: 'agoda-shop',
      support_email: 'help@agoda.example',
      support_url: 'https://agoda.example/help',
    });
  });

  it('toPublicBrand > given third-party media and no shop profile > then media is blanked and the optional fields are omitted', () => {
    const brand = storedBrand({
      logo: 'https://partner.example/logo.png',
      logo_asset: undefined,
      logo_circle: 'https://partner.example/circle.png',
      logo_circle_asset: undefined,
      banner: 'https://partner.example/banner.png',
      banner_asset: undefined,
      shop_slug: undefined,
      support_email: '',
      support_url: undefined,
    });

    const json = JSON.parse(
      JSON.stringify(toPublicBrand(brand as unknown as Brand)),
    );

    expect(json).toEqual({
      _id: String(brand._id),
      brand_name: 'Agoda',
      brand_slug: 'agoda',
      logo: '',
      logo_circle: '',
      banner: '',
    });
  });
});
