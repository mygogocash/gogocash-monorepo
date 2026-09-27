import {
  projectBrandPresentation,
  projectIntegrationWithBrandPresentation,
} from './brand-presentation';
import type { Brand } from './schemas/brand.schema';
import type { Offer } from '../offer/schemas/offer.schema';

describe('Brand presentation projection', () => {
  const originalPublicBaseUrl = process.env.R2_PUBLIC_BASE_URL;
  const originalExtraOrigins = process.env.R2_TRUSTED_EXTRA_ORIGINS;

  afterEach(() => {
    if (originalPublicBaseUrl === undefined) {
      delete process.env.R2_PUBLIC_BASE_URL;
    } else {
      process.env.R2_PUBLIC_BASE_URL = originalPublicBaseUrl;
    }
    if (originalExtraOrigins === undefined) {
      delete process.env.R2_TRUSTED_EXTRA_ORIGINS;
    } else {
      process.env.R2_TRUSTED_EXTRA_ORIGINS = originalExtraOrigins;
    }
  });

  it('given a staging bucket and the production origin listed as extra > then production images still show', () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
    process.env.R2_TRUSTED_EXTRA_ORIGINS = 'https://media.gogocash.co';

    const projected = projectBrandPresentation({
      logo: 'https://media.gogocash.co/brands/shopee.png',
      banner: 'https://media-staging.gogocash.co/brand-banners/shopee.png',
    } as Brand);

    expect(projected.logo).toBe('https://media.gogocash.co/brands/shopee.png');
    expect(projected.banner).toBe(
      'https://media-staging.gogocash.co/brand-banners/shopee.png',
    );
  });

  it('given extra origins that are not https or not listed > then those images are still dropped', () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
    process.env.R2_TRUSTED_EXTRA_ORIGINS =
      'http://media.gogocash.co, not a url';

    const projected = projectBrandPresentation({
      logo: 'http://media.gogocash.co/brands/shopee.png',
      banner: 'https://partner.example/banner.png',
    } as Brand);

    expect(projected.logo).toBe('');
    expect(projected.banner).toBe('');
  });

  it('keeps only the configured staging R2 origin and rejects partner media', () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';

    const projected = projectBrandPresentation({
      logo: 'https://partner.example/logo.png',
      logo_asset: { url: 'https://media-staging.gogocash.co/brands/logo.png' },
      logo_circle: 'https://partner.example/circle.png',
      banner: 'https://partner.example/banner.png',
    } as Brand);

    expect(projected.logo).toBe(
      'https://media-staging.gogocash.co/brands/logo.png',
    );
    expect(projected.logo_circle).toBe('');
    expect(projected.banner).toBe('');
  });

  it('returns only public fields for trusted Brand media assets', () => {
    delete process.env.R2_PUBLIC_BASE_URL;
    const storedAsset = (url: string) => ({
      provider: 'r2' as const,
      ownership: 'command-owned' as const,
      owner_key: 'owner-key',
      owner_attempt_token: 'attempt-token',
      url,
      bucket: 'gogocash-catalog-production',
      object_key: 'brands/acme.webp',
      sha256: 'abc123',
      original_name: 'acme.png',
      content_type: 'image/webp',
    });
    const brand = {
      brand_name: 'Acme',
      logo_asset: storedAsset('https://media.gogocash.co/brands/acme.webp'),
      banner_asset: storedAsset(
        'https://media.gogocash.co/brand-banners/acme.webp',
      ),
    } as Brand;

    const projected = projectBrandPresentation(brand);
    const integration = projectIntegrationWithBrandPresentation(brand, {
      _id: 'offer-1',
    } as unknown as Offer);

    expect(projected.logo_asset).toEqual({
      url: 'https://media.gogocash.co/brands/acme.webp',
      content_type: 'image/webp',
    });
    expect(projected.banner_asset).toEqual({
      url: 'https://media.gogocash.co/brand-banners/acme.webp',
      content_type: 'image/webp',
    });
    for (const body of [
      JSON.stringify(projected),
      JSON.stringify(integration),
    ]) {
      expect(body).not.toContain('owner_attempt_token');
      expect(body).not.toContain('owner_key');
      expect(body).not.toContain('object_key');
      expect(body).not.toContain('"bucket"');
      expect(body).not.toContain('sha256');
    }
  });

  it('drops provider copy and raw assets while preserving canonical Brand media', () => {
    delete process.env.R2_PUBLIC_BASE_URL;
    const result = projectIntegrationWithBrandPresentation(
      {
        brand_name: 'GoGo-owned Acme',
        logo: 'https://media.gogocash.co/brands/acme.png',
        logo_asset: { url: 'https://media.gogocash.co/brands/acme.png' },
      } as Brand,
      {
        _id: 'offer-1',
        tracking_link: 'https://partner.example/track',
        partner_display_name: 'Provider Acme',
        partner_description: 'Private provider copy',
        logo: 'https://partner.example/logo.png',
        logo_asset: { url: 'https://partner.example/logo.png' },
        banner_asset: { url: 'https://partner.example/banner.png' },
      } as unknown as Offer,
    ) as unknown as Record<string, unknown>;

    expect(result.logo).toBe('https://media.gogocash.co/brands/acme.png');
    expect(result.tracking_link).toBe('https://partner.example/track');
    expect(result.partner_display_name).toBeUndefined();
    expect(result.partner_description).toBeUndefined();
    expect(result.logo_asset).toEqual({
      url: 'https://media.gogocash.co/brands/acme.png',
    });
    expect(result.banner_asset).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('partner.example/logo.png');
    expect(JSON.stringify(result)).not.toContain('Private provider copy');
  });

  it('rejects a Brand cover stored in logo fields and falls back to the integration square logo', () => {
    delete process.env.R2_PUBLIC_BASE_URL;
    const cover = 'https://media.gogocash.co/brand-banners/acme.webp';
    const square = 'https://media.gogocash.co/brands/acme.webp';
    const result = projectIntegrationWithBrandPresentation(
      {
        brand_name: 'Acme',
        logo: cover,
        logo_asset: { url: cover },
        logo_circle: cover,
        banner: cover,
        banner_asset: { url: cover },
      } as Brand,
      {
        _id: 'offer-1',
        logo_desktop: square,
        banner: cover,
      } as unknown as Offer,
    );

    expect(result.logo).toBe(square);
    expect(result.logo_desktop).toBe(square);
    expect(result.logo_mobile).toBe(square);
    expect(result.logo_circle).toBe(square);
    expect(result.banner).toBe(cover);
    expect(result.logo_asset).toBeUndefined();
  });

  it('returns no logo when Brand and integration logo aliases all equal the cover', () => {
    delete process.env.R2_PUBLIC_BASE_URL;
    const cover = 'https://media.gogocash.co/brand-banners/acme.webp';
    const result = projectIntegrationWithBrandPresentation(
      {
        brand_name: 'Acme',
        logo: cover,
        banner: cover,
      } as Brand,
      {
        _id: 'offer-1',
        logo: cover,
        logo_desktop: cover,
        logo_mobile: cover,
        logo_circle: cover,
        banner: cover,
      } as unknown as Offer,
    );

    expect(result.logo).toBe('');
    expect(result.logo_desktop).toBe('');
    expect(result.logo_mobile).toBe('');
    expect(result.logo_circle).toBe('');
    expect(result.banner).toBe(cover);
  });
});
