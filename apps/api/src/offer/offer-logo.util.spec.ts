import { resolvePublicOfferLogo } from './offer-logo.util';

describe('resolvePublicOfferLogo', () => {
  it('resolvePublicOfferLogo > given https desktop square upload + distinct legacy circle > then prefers the desktop square logo for cards', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: 'https://media/square-desktop.png',
        logo_circle: 'https://media/circle.png',
        logo: 'https://involve/legacy.png',
      }),
    ).toBe('https://media/square-desktop.png');
  });

  it('resolvePublicOfferLogo > given only legacy involve logo > then falls back to logo', () => {
    expect(
      resolvePublicOfferLogo({
        logo: 'https://involve/legacy.png',
      }),
    ).toBe('https://involve/legacy.png');
  });

  it('resolvePublicOfferLogo > given https mobile only > then uses mobile before legacy', () => {
    expect(
      resolvePublicOfferLogo({
        logo_mobile: 'https://media/mobile.png',
        logo: 'https://involve/legacy.png',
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

  it('resolvePublicOfferLogo > given desktop and mobile mirrored from the cover > then falls back to a distinct legacy logo', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: 'https://media.gogocash.co/brand-banners/wide.webp',
        logo_mobile:
          'https://media.gogocash.co/brand-banners/wide.webp?width=512',
        logo_circle: 'https://media.gogocash.co/brand-banners/wide.webp',
        logo: 'https://media.gogocash.co/brands/square.webp',
        banner: 'https://media.gogocash.co/brand-banners/wide.webp',
      }),
    ).toBe('https://media.gogocash.co/brands/square.webp');
  });

  it('resolvePublicOfferLogo > given every logo alias mirrored from the cover > then returns no card logo', () => {
    const cover = 'https://media.gogocash.co/brand-banners/wide.webp';
    expect(
      resolvePublicOfferLogo({
        logo_desktop: cover,
        logo_mobile: cover,
        logo_circle: cover,
        logo: cover,
        banner: cover,
      }),
    ).toBe('');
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

  it('resolvePublicOfferLogo > given distinct Drive thumbnail ids on the same path > then preserves the square circle', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: '1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu',
        logo_circle:
          'https://drive.google.com/thumbnail?id=square-file-id&sz=w640',
        banner: 'https://drive.google.com/thumbnail?id=wide-file-id&sz=w1200',
      }),
    ).toBe('https://drive.google.com/thumbnail?id=square-file-id&sz=w640');
  });

  it('resolvePublicOfferLogo > given the same Drive thumbnail id with different resize hints > then treats it as a duplicate', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: '1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu',
        logo_circle:
          'https://drive.google.com/thumbnail?id=wide-file-id&sz=w640',
        banner: 'https://drive.google.com/thumbnail?id=wide-file-id&sz=w1200',
      }),
    ).toBe('1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu');
  });
});
