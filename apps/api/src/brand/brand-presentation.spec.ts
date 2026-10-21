import {
  projectBrandPresentation,
  projectIntegrationWithBrandPresentation,
} from './brand-presentation';
import type { Brand } from './schemas/brand.schema';
import type { Offer } from '../offer/schemas/offer.schema';
import {
  internalMediaFieldsIn,
  storedMediaAsset,
} from '../test-support/stored-media-asset';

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

  it('given R2_TRUSTED_EXTRA_ORIGINS is unset > then only the bucket origin is trusted', () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
    delete process.env.R2_TRUSTED_EXTRA_ORIGINS;

    const projected = projectBrandPresentation({
      logo: 'https://media.gogocash.co/brands/shopee.png',
      banner: 'https://media-staging.gogocash.co/brand-banners/shopee.png',
    } as Brand);

    expect(projected.logo).toBe('');
    expect(projected.banner).toBe(
      'https://media-staging.gogocash.co/brand-banners/shopee.png',
    );
  });

  it('given a production deployment with extra origins set > then the extra list is ignored, so production trusts no new host', () => {
    const originalRailway = process.env.RAILWAY_ENVIRONMENT_NAME;
    process.env.R2_PUBLIC_BASE_URL = 'https://media.gogocash.co';
    process.env.R2_TRUSTED_EXTRA_ORIGINS =
      'https://media-staging.gogocash.co, https://cdn.partner.example';
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    try {
      const projected = projectBrandPresentation({
        logo: 'https://media-staging.gogocash.co/brands/shopee.png',
        logo_circle: 'https://cdn.partner.example/circle.png',
        banner: 'https://media.gogocash.co/brand-banners/shopee.png',
      } as Brand);

      expect(projected.logo).toBe('');
      expect(projected.logo_circle).toBe('');
      expect(projected.banner).toBe(
        'https://media.gogocash.co/brand-banners/shopee.png',
      );
    } finally {
      if (originalRailway === undefined) {
        delete process.env.RAILWAY_ENVIRONMENT_NAME;
      } else {
        process.env.RAILWAY_ENVIRONMENT_NAME = originalRailway;
      }
    }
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

  it('given Brand media assets as stored > then only url and content_type reach the projected Brand and integration', () => {
    delete process.env.R2_PUBLIC_BASE_URL;
    const logo = 'https://media.gogocash.co/brands/acme.webp';
    const circle = 'https://media.gogocash.co/brands/acme-circle.webp';
    const cover = 'https://media.gogocash.co/brand-banners/acme.webp';
    const brand = {
      brand_name: 'Acme',
      logo,
      logo_asset: storedMediaAsset(logo),
      logo_circle: circle,
      logo_circle_asset: storedMediaAsset(circle, 'image/png'),
      banner: cover,
      banner_asset: storedMediaAsset(cover),
    } as Brand;

    const projected = projectBrandPresentation(brand);
    const integration = projectIntegrationWithBrandPresentation(brand, {
      _id: 'offer-1',
      logo_asset: storedMediaAsset('https://media.gogocash.co/offers/a.webp'),
      banner_asset: storedMediaAsset('https://media.gogocash.co/offers/b.webp'),
    } as unknown as Offer);

    expect(projected.logo_asset).toEqual({
      url: logo,
      content_type: 'image/webp',
    });
    expect(projected.logo_circle_asset).toEqual({
      url: circle,
      content_type: 'image/png',
    });
    expect(projected.banner_asset).toEqual({
      url: cover,
      content_type: 'image/webp',
    });
    expect(integration.logo_asset).toEqual({
      url: logo,
      content_type: 'image/webp',
    });
    expect(integration.banner_asset).toEqual({
      url: cover,
      content_type: 'image/webp',
    });
    expect(projected).toMatchObject({
      logo,
      logo_circle: circle,
      banner: cover,
    });
    expect(integration).toMatchObject({
      logo,
      logo_desktop: logo,
      logo_mobile: logo,
      logo_circle: circle,
      banner: cover,
      banner_mobile: cover,
    });
    expect(internalMediaFieldsIn(projected)).toEqual([]);
    expect(internalMediaFieldsIn(integration)).toEqual([]);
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

  // #2838 — `npm run brand-media:sync` verifies each upload by reading
  // GET /offer and requiring logo_circle to equal the square logo
  // (assertMirroredMedia in scripts/figma-brand-logos/sync-live-brand-media.mjs).
  // These pin that public contract, and that the GoGo media-origin check
  // still blanks every untrusted host before the script ever sees it.
  describe('given an offer as an admin logo and cover upload stores it', () => {
    const square = 'https://media.gogocash.co/brands/acme/logo.webp';
    const cover = 'https://media.gogocash.co/brand-banners/acme/cover.webp';
    const uploaded = {
      _id: 'offer-1',
      logo: square,
      logo_desktop: square,
      logo_mobile: square,
      logo_circle: square,
      banner: cover,
      banner_mobile: cover,
    } as unknown as Offer;
    const media = (offer: Offer) => ({
      logo: offer.logo,
      logo_desktop: offer.logo_desktop,
      logo_mobile: offer.logo_mobile,
      logo_circle: offer.logo_circle,
      banner: offer.banner,
      banner_mobile: offer.banner_mobile,
    });

    it('> then the public offer mirrors the square logo into logo_circle, not the cover', () => {
      process.env.R2_PUBLIC_BASE_URL = 'https://media.gogocash.co';

      const result = projectIntegrationWithBrandPresentation(
        {} as Brand,
        uploaded,
      );

      expect(media(result)).toEqual({
        logo: square,
        logo_desktop: square,
        logo_mobile: square,
        logo_circle: square,
        banner: cover,
        banner_mobile: cover,
      });
    });

    it('> then a production deployment serves no untrusted host in any media field', () => {
      const originalRailway = process.env.RAILWAY_ENVIRONMENT_NAME;
      process.env.R2_PUBLIC_BASE_URL = 'https://media.gogocash.co';
      process.env.R2_TRUSTED_EXTRA_ORIGINS =
        'https://media-staging.gogocash.co, https://cdn.partner.example';
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
      try {
        for (const origin of [
          'https://media-staging.gogocash.co',
          'https://cdn.partner.example',
          'http://media.gogocash.co',
          'https://media.gogocash.co.evil.example',
        ]) {
          const logo = `${origin}/brands/acme/logo.webp`;
          const banner = `${origin}/brand-banners/acme/cover.webp`;
          const result = projectIntegrationWithBrandPresentation(
            {} as Brand,
            {
              _id: 'offer-1',
              logo,
              logo_desktop: logo,
              logo_mobile: logo,
              logo_circle: logo,
              banner,
              banner_mobile: banner,
            } as unknown as Offer,
          );

          expect(media(result)).toEqual({
            logo: '',
            logo_desktop: '',
            logo_mobile: '',
            logo_circle: '',
            banner: '',
            banner_mobile: '',
          });
        }

        const untrustedCircle = projectIntegrationWithBrandPresentation(
          {} as Brand,
          {
            ...uploaded,
            logo_circle: 'https://cdn.partner.example/acme/circle.webp',
          } as unknown as Offer,
        );
        expect(untrustedCircle.logo_circle).toBe(square);
      } finally {
        if (originalRailway === undefined) {
          delete process.env.RAILWAY_ENVIRONMENT_NAME;
        } else {
          process.env.RAILWAY_ENVIRONMENT_NAME = originalRailway;
        }
      }
    });
  });
});
