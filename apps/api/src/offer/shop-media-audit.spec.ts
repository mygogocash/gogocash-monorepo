import {
  auditShopMedia,
  classifyShopMediaRef,
  summarizeShopMediaAudit,
} from './shop-media-audit';

const ADMIN = 'https://admin.gogocash.co';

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
    expect(classifyShopMediaRef(value, {})).toBe(kind);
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

  it('honours R2_PUBLIC_BASE_URL as the trusted origin', () => {
    const env = { R2_PUBLIC_BASE_URL: 'https://media-staging.gogocash.co' };
    expect(
      classifyShopMediaRef('https://media-staging.gogocash.co/a.webp', env),
    ).toBe('trusted');
    // The customer projection reads process.env, exactly like the API.
    const previous = process.env.R2_PUBLIC_BASE_URL;
    process.env.R2_PUBLIC_BASE_URL = env.R2_PUBLIC_BASE_URL;
    try {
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
    } finally {
      if (previous === undefined) delete process.env.R2_PUBLIC_BASE_URL;
      else process.env.R2_PUBLIC_BASE_URL = previous;
    }
  });
});

describe('summarizeShopMediaAudit (#2838)', () => {
  it('counts shops by gap and next step', () => {
    expect(
      summarizeShopMediaAudit(120, [
        { missing: ['logo', 'cover'], next_step: 'upload' },
        { missing: ['cover'], next_step: 'upload' },
        { missing: ['logo', 'cover'], next_step: 'rehost_from_staging' },
      ] as never),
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
