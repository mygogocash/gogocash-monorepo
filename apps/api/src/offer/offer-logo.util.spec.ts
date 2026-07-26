import { resolvePublicOfferLogo } from './offer-logo.util';

describe('resolvePublicOfferLogo', () => {
  it('resolvePublicOfferLogo > given distinct https circle + desktop > then prefers circle for cards', () => {
    expect(
      resolvePublicOfferLogo({
        logo_desktop: 'https://media/wide-desktop.png',
        logo_circle: 'https://media/circle.png',
        logo: 'https://involve/legacy.png',
      }),
    ).toBe('https://media/circle.png');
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
});
