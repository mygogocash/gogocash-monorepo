import { resolvePublicOfferLogo } from './offer-logo.util';

describe('resolvePublicOfferLogo', () => {
  it('resolvePublicOfferLogo > given admin https desktop logo > then prefers it over circle and legacy', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: 'https://media/admin-logo.png',
        logo_circle: 'https://media/circle.png',
        logo: 'https://involve/legacy.png',
      }),
    ).toBe('https://media/admin-logo.png');
  });

  /**
   * Regression guard: the admin logo-upload path writes only logo_desktop/mobile/logo
   * and leaves logo_circle untouched (admin.service.ts `nextLogoDesktop` vs
   * `nextLogoCircle`). If `logo_circle` were resolved first, a freshly uploaded square
   * logo would never reach customers while admin kept previewing the new file.
   */
  it('resolvePublicOfferLogo > given a fresh https desktop upload and a stale distinct circle > then serves the new upload', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: 'https://media.gogocash.co/brands/new-square.webp',
        logo_mobile: 'https://media.gogocash.co/brands/new-square.webp',
        logo_circle: '1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt',
        logo: 'https://img.involve.asia/ia_logo/shopee.png',
      }),
    ).toBe('https://media.gogocash.co/brands/new-square.webp');
  });

  /**
   * Regression guard: `logo_circle` doubles as the shop "Brand cover" slot. A row with
   * only a cover and no banner must not surface that wide art as the circular logo
   * when a real square upload exists.
   */
  it('resolvePublicOfferLogo > given a wide brand cover on circle and no banner > then still prefers the square upload', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: 'https://media.gogocash.co/brands/klook-square.webp',
        logo_circle:
          'https://media.gogocash.co/brand-banners/klook-cover-1200x410.webp',
        banner: '',
        banner_mobile: '',
      }),
    ).toBe('https://media.gogocash.co/brands/klook-square.webp');
  });

  it('resolvePublicOfferLogo > given only legacy involve logo > then falls back to logo', () => {
    expect(
      resolvePublicOfferLogo({
        logo: 'https://involve/legacy.png',
      }),
    ).toBe('https://involve/legacy.png');
  });

  it('resolvePublicOfferLogo > given https mobile only > then uses mobile before circle', () => {
    expect(
      resolvePublicOfferLogo({
        logo_mobile: 'https://media/mobile.png',
        logo_circle: 'https://media/circle.png',
      }),
    ).toBe('https://media/mobile.png');
  });

  it('resolvePublicOfferLogo > given legacy Drive desktop + square circle > then prefers circle for cards', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: '1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu',
        logo_mobile: '18iIB4WEVP0PJT_CYx1gXPOpTVR9RHqr8',
        logo_circle: '1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt',
        banner: '1kt8YWX3F7lWXfNcdfFK4SeCqygFoikc_',
        logo: 'https://img.involve.asia/ia_logo/shopee.png',
      }),
    ).toBe('1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt');
  });

  it('resolvePublicOfferLogo > given logo_circle mirrored from banner > then uses https desktop square upload', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: 'https://media-staging.gogocash.co/brands/square.webp',
        logo_circle: 'https://media-staging.gogocash.co/brands/wide.webp',
        banner: 'https://media-staging.gogocash.co/brands/wide.webp',
      }),
    ).toBe('https://media-staging.gogocash.co/brands/square.webp');
  });

  // The banner-duplicate guard is only reached on legacy Drive rows (a bare Drive id
  // on desktop skips step 1), so these fixtures use one. Admin mirrors the banner into
  // logo_circle byte-for-byte today, but any row where the two drifted by a query
  // string (cache bust, signed URL, resize param) must still be rejected — otherwise
  // a wide banner renders inside a circular tile.
  it('resolvePublicOfferLogo > given Drive desktop and a circle that is the banner with a cache-busting query > then skips the circle', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: '1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu',
        logo_circle: 'https://media-staging.gogocash.co/brands/wide.webp?v=2',
        banner: 'https://media-staging.gogocash.co/brands/wide.webp',
      }),
    ).toBe('1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu');
  });

  it('resolvePublicOfferLogo > given Drive desktop and a circle mirrored from banner_mobile with a query > then skips the circle', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: '1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu',
        logo_circle:
          'https://media-staging.gogocash.co/brands/wide-mobile.webp?w=640',
        banner_mobile:
          'https://media-staging.gogocash.co/brands/wide-mobile.webp',
      }),
    ).toBe('1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu');
  });

  it('resolvePublicOfferLogo > given Drive desktop and a circle on a different path than the banner > then prefers the circle', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: '1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu',
        logo_circle: 'https://media-staging.gogocash.co/brands/circle.webp?v=2',
        banner: 'https://media-staging.gogocash.co/brands/wide.webp',
      }),
    ).toBe('https://media-staging.gogocash.co/brands/circle.webp?v=2');
  });
});
