import { trustedMediaUrl } from '../brand/brand-presentation';
import {
  auditShopMedia,
  classifyShopMediaRef,
  describeShopMediaTrust,
  summarizeShopMediaAudit,
} from './shop-media-audit';

const ADMIN = 'https://admin.gogocash.co';

/*
 * #2838: the read-only report behind `npm run audit:shop-media`. "Trusted"
 * must mean exactly what the customer API serves (`trustedMediaUrl`, #3741 /
 * #3755), including its rule that a production deployment ignores
 * R2_TRUSTED_EXTRA_ORIGINS, so the report can never disagree with the app.
 */

const ENV_KEYS = [
  'R2_PUBLIC_BASE_URL',
  'R2_TRUSTED_EXTRA_ORIGINS',
  'NODE_ENV',
  'RAILWAY_ENVIRONMENT_NAME',
] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('classifyShopMediaRef (#2838)', () => {
  it.each([
    [undefined, 'empty'],
    ['', 'empty'],
    ['   ', 'empty'],
    ['https://media.gogocash.co/brands/a.webp', 'trusted'],
    ['https://img.involve.asia/offers/a.png', 'involve_cdn'],
    ['https://media-staging.gogocash.co/brands/a.webp', 'media_staging'],
    ['https://storage.googleapis.com/bucket/a.png', 'gcs'],
    ['1AbCdEfGhIjKlMnOpQrStUvWxYz0123456', 'drive_id'],
    ['https://cdn.example.com/a.png', 'untrusted_url'],
    ['http://media.gogocash.co/a.png', 'untrusted_url'],
    ['not a url', 'untrusted_url'],
  ])('%s -> %s', (value, kind) => {
    expect(classifyShopMediaRef(value)).toBe(kind);
  });

  it('calls a reference trusted exactly when the customer API would serve it', () => {
    const values = [
      'https://media.gogocash.co/a.webp',
      'https://media-staging.gogocash.co/a.webp',
      'https://img.involve.asia/a.png',
      'http://media.gogocash.co/a.webp',
    ];
    const setups: Array<Record<string, string>> = [
      {},
      { R2_PUBLIC_BASE_URL: 'https://media-staging.gogocash.co' },
      {
        R2_PUBLIC_BASE_URL: 'https://media-staging.gogocash.co',
        R2_TRUSTED_EXTRA_ORIGINS: 'https://media.gogocash.co',
      },
      {
        NODE_ENV: 'production',
        R2_PUBLIC_BASE_URL: 'https://media.gogocash.co',
        R2_TRUSTED_EXTRA_ORIGINS: 'https://media-staging.gogocash.co',
      },
    ];
    for (const setup of setups) {
      for (const key of ENV_KEYS) delete process.env[key];
      Object.assign(process.env, setup);
      for (const value of values) {
        expect([
          setup,
          value,
          classifyShopMediaRef(value) === 'trusted',
        ]).toEqual([setup, value, trustedMediaUrl(value) !== undefined]);
      }
    }
  });

  it('keeps a staging link untrusted in a production deployment, even when listed as an extra origin', () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = 'production';
    process.env.R2_PUBLIC_BASE_URL = 'https://media.gogocash.co';
    process.env.R2_TRUSTED_EXTRA_ORIGINS = 'https://media-staging.gogocash.co';
    expect(
      classifyShopMediaRef('https://media-staging.gogocash.co/brands/a.webp'),
    ).toBe('media_staging');
  });
});

describe('auditShopMedia (#2838)', () => {
  it('reports nothing for a shop whose Brand has trusted media', () => {
    expect(
      auditShopMedia(
        {
          _id: 'o1',
          offer_id: 1,
          offer_name: 'Acme',
          brand_id: 'b1',
        },
        {
          _id: 'b1',
          brand_name: 'Acme',
          logo: 'https://media.gogocash.co/brands/acme.webp',
          banner: 'https://media.gogocash.co/brands/acme-cover.webp',
        },
        { adminOrigin: ADMIN },
      ),
    ).toBeNull();
  });

  it('reports a shop with no trusted logo and no cover, with admin links and raw kinds', () => {
    const row = auditShopMedia(
      {
        _id: 'offer-4942',
        offer_id: 4942,
        source: 'involve',
        offer_name: 'Gother (TH) - CPS',
        offer_name_display: '',
        countries: 'Thailand',
        logo: 'https://img.involve.asia/g.png',
        banner: 'https://media-staging.gogocash.co/g.webp',
      },
      undefined,
      { adminOrigin: ADMIN },
    );
    expect(row).toEqual({
      offer_object_id: 'offer-4942',
      offer_id: 4942,
      source: 'involve',
      name: 'Gother',
      partner_name: 'Gother (TH) - CPS',
      countries: 'Thailand',
      missing: ['logo', 'cover'],
      brand_id: null,
      raw_kinds: expect.objectContaining({
        'offer.logo': 'involve_cdn',
        'offer.banner': 'media_staging',
        'offer.logo_desktop': 'empty',
      }),
      admin_offer_url: 'https://admin.gogocash.co/brands/offer-4942',
      next_step: 'upload',
    });
  });

  it('reports cover-only gaps and points at the linked Brand', () => {
    const row = auditShopMedia(
      { _id: 'o2', offer_id: 2, offer_name: 'Beta', brand_id: 'b2' },
      {
        _id: 'b2',
        brand_name: 'Beta',
        logo: 'https://media.gogocash.co/brands/beta.webp',
      },
      { adminOrigin: ADMIN },
    );
    expect(row).toEqual(
      expect.objectContaining({
        name: 'Beta',
        missing: ['cover'],
        brand_id: 'b2',
        raw_kinds: expect.objectContaining({
          'brand.logo': 'trusted',
          'brand.banner': 'empty',
        }),
      }),
    );
  });

  it('suggests a re-host when a stored staging copy exists, and flags a no-name shop', () => {
    expect(
      auditShopMedia(
        {
          _id: 'o3',
          offer_id: 3,
          offer_name: 'Gamma',
          logo: 'https://media-staging.gogocash.co/gamma.webp',
          banner: 'https://media-staging.gogocash.co/gamma-cover.webp',
        },
        undefined,
        { adminOrigin: ADMIN },
      )?.next_step,
    ).toBe('rehost_from_staging');
    expect(
      auditShopMedia(
        { _id: 'o520', offer_id: 520, source: 'accesstrade', offer_name: '' },
        undefined,
        { adminOrigin: ADMIN },
      ),
    ).toEqual(
      expect.objectContaining({ name: '', next_step: 'name_and_upload' }),
    );
  });

  it('suggests a re-host when the only refused reference is on staging, even if the logo is served', () => {
    const row = auditShopMedia(
      {
        _id: 'o5',
        offer_id: 5,
        offer_name: 'Epsilon',
        logo: 'https://media.gogocash.co/brands/epsilon.webp',
        banner: 'https://media-staging.gogocash.co/epsilon-cover.webp',
      },
      undefined,
      { adminOrigin: ADMIN },
    );
    expect(row).toEqual(
      expect.objectContaining({
        missing: ['cover'],
        next_step: 'rehost_from_staging',
      }),
    );
  });

  it('in a production deployment reports a staging-only shop as missing and to re-host', () => {
    process.env.NODE_ENV = 'production';
    process.env.R2_PUBLIC_BASE_URL = 'https://media.gogocash.co';
    process.env.R2_TRUSTED_EXTRA_ORIGINS = 'https://media-staging.gogocash.co';
    const row = auditShopMedia(
      {
        _id: 'o6',
        offer_id: 6,
        offer_name: 'Zeta',
        logo: 'https://media-staging.gogocash.co/zeta.webp',
        banner: 'https://media-staging.gogocash.co/zeta-cover.webp',
      },
      undefined,
      { adminOrigin: ADMIN },
    );
    expect(row).toEqual(
      expect.objectContaining({
        missing: ['logo', 'cover'],
        raw_kinds: expect.objectContaining({
          'offer.logo': 'media_staging',
          'offer.banner': 'media_staging',
        }),
        next_step: 'rehost_from_staging',
      }),
    );
  });

  it('honours R2_PUBLIC_BASE_URL as the trusted origin, like the API', () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
    expect(
      classifyShopMediaRef('https://media-staging.gogocash.co/a.webp'),
    ).toBe('trusted');
    expect(
      auditShopMedia(
        {
          _id: 'o4',
          offer_id: 4,
          offer_name: 'Delta',
          logo: 'https://media-staging.gogocash.co/d.webp',
          banner: 'https://media-staging.gogocash.co/d-cover.webp',
        },
        undefined,
        { adminOrigin: ADMIN },
      ),
    ).toBeNull();
  });
});

describe('describeShopMediaTrust (#2838)', () => {
  it('matches production by default', () => {
    expect(describeShopMediaTrust()).toEqual({
      production_media_origin_trusted: true,
      staging_bucket_trusted: false,
    });
  });

  it('shows when this environment would not judge media like production', () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media-staging.gogocash.co';
    expect(describeShopMediaTrust()).toEqual({
      production_media_origin_trusted: false,
      staging_bucket_trusted: true,
    });
  });
});

describe('summarizeShopMediaAudit (#2838)', () => {
  it('counts shops by gap and next step', () => {
    expect(
      summarizeShopMediaAudit(120, [
        { missing: ['logo', 'cover'], next_step: 'upload' },
        { missing: ['cover'], next_step: 'upload' },
        { missing: ['logo', 'cover'], next_step: 'rehost_from_staging' },
      ]),
    ).toEqual({
      live_shops_checked: 120,
      shops_with_gaps: 3,
      no_logo_and_no_cover: 2,
      no_logo_only: 0,
      no_cover_only: 1,
      by_next_step: { upload: 2, rehost_from_staging: 1 },
    });
  });
});
