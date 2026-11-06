import { appOpenPopupPlatformFromUserAgent } from './app-open-popup-user-agent';

// #5117, founder decision 6 Nov 2026: app builds already installed send no
// `platform`, so the public feed reads React Native's default User-Agent to
// keep a web-only popup out of them. Browsers keep every popup, as before.
describe('appOpenPopupPlatformFromUserAgent (#5117)', () => {
  it.each([
    ['the iOS app', 'ios', 'GoGoCash/50 CFNetwork/1568 Darwin/25.0.0', 'ios'],
    [
      'the iOS app without CFNetwork',
      'ios',
      'GoGoCash/50 Darwin/25.0.0',
      'ios',
    ],
    // React Native 0.88 on Android sends `<app label>/<versionName>`.
    ['the Android app 1.0.12', 'android', 'GoGoCash/1.0.12', 'android'],
    ['the Android app 1.0.11', 'android', 'GoGoCash/1.0.11', 'android'],
    [
      'the Android app with build metadata',
      'android',
      'GoGoCash/1.0.14+52',
      'android',
    ],
    // Older React Native on Android sent OkHttp's own default.
    ['an older Android build', 'android', 'okhttp/4.12.0', 'android'],
    // Near-misses: only the whole string `GoGoCash/<version>` is the app.
    [
      'GoGoCash with a trailing token',
      'every popup',
      'GoGoCash/1.0.12 extra',
      undefined,
    ],
    [
      'another app named like ours',
      'every popup',
      'NotGoGoCash/1.0',
      undefined,
    ],
    ['GoGoCash with no version', 'every popup', 'GoGoCash/', undefined],
    [
      'Safari on iPhone',
      'every popup',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      undefined,
    ],
    [
      'Chrome on Android',
      'every popup',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
      undefined,
    ],
    [
      'the LINE in-app browser on iPhone',
      'every popup',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.17.0',
      undefined,
    ],
    [
      'the LINE in-app browser on Android',
      'every popup',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 Line/14.17.0',
      undefined,
    ],
    ['curl', 'every popup', 'curl/8.7.1', undefined],
    ['an empty User-Agent', 'every popup', '', undefined],
    ['no User-Agent', 'every popup', undefined, undefined],
  ])('given %s > then %s', (_label, expectedLabel, userAgent, expected) => {
    expect(appOpenPopupPlatformFromUserAgent(userAgent)).toBe(expected);
    expect(expectedLabel).toBe(expected ?? 'every popup');
  });

  it('a browser that also mentions Darwin or okhttp is still a browser', () => {
    expect(
      appOpenPopupPlatformFromUserAgent('Mozilla/5.0 Darwin/25.0.0 okhttp/4'),
    ).toBeUndefined();
  });

  it('a header value that is not a string reads as no User-Agent', () => {
    expect(
      appOpenPopupPlatformFromUserAgent(['okhttp/4.12.0']),
    ).toBeUndefined();
    expect(appOpenPopupPlatformFromUserAgent(null)).toBeUndefined();
  });
});
