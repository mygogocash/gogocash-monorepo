import {
  TAP_CLIENT_HEADER,
  parseTapClientHeader,
  readTapClient,
  toTapClient,
} from './tap-client';

/**
 * #3096 — the one parser for the `X-GoGoCash-Client` build header. It keeps a
 * platform from a fixed list and a dotted numeric version, and nothing else:
 * anything malformed or oversized is dropped whole, never trimmed into shape.
 */
describe('parseTapClientHeader (#3096)', () => {
  it.each([
    ['android/1.0.10', 'android', '1.0.10'],
    ['ios/1.0.10', 'ios', '1.0.10'],
    ['web/2.3', 'web', '2.3'],
    ['miniapp/7', 'miniapp', '7'],
    ['android/1.2.3.4', 'android', '1.2.3.4'],
    ['  android/1.0.10  ', 'android', '1.0.10'],
  ])(
    'given %j > then keeps platform %s and version %s',
    (raw, platform, version) => {
      expect(parseTapClientHeader(raw)).toEqual({ platform, version });
    },
  );

  it.each([
    ['', 'empty'],
    ['android', 'no version'],
    ['android/', 'empty version'],
    ['/1.0.10', 'empty platform'],
    ['windows/1.0.10', 'unknown platform'],
    ['Android/1.0.10', 'platform not lower-case'],
    ['android/1.0.10-beta', 'version suffix'],
    ['android/v1.0.10', 'version prefix'],
    ['android/1.2.3.4.5', 'more than four version parts'],
    ['android/1..2', 'empty version part'],
    ['android/1.0.10/extra', 'extra segment'],
    ['android / 1.0.10', 'inner spaces'],
    ['android/1.0.10, ios/1.0.9', 'two values joined by a proxy'],
    ['GoGoCash/1.0.10 (Linux; Android 14)', 'a User-Agent string'],
  ])('given %j (%s) > then drops it', (raw) => {
    expect(parseTapClientHeader(raw)).toBeUndefined();
  });

  it('drops a version longer than 20 characters', () => {
    const version = '1.' + '0'.repeat(19); // 21 chars
    expect(version).toHaveLength(21);
    expect(parseTapClientHeader(`android/${version}`)).toBeUndefined();
  });

  it('keeps a version of exactly 20 characters', () => {
    const version = '1.' + '0'.repeat(18); // 20 chars
    expect(parseTapClientHeader(`android/${version}`)).toEqual({
      platform: 'android',
      version,
    });
  });

  it('drops an oversized header without parsing it', () => {
    expect(
      parseTapClientHeader(`android/${'1'.repeat(10_000)}`),
    ).toBeUndefined();
    expect(
      parseTapClientHeader(`${' '.repeat(10_000)}android/1.0.10`),
    ).toBeUndefined();
  });

  it.each([[undefined], [null], [42], [['android/1.0.10']], [{}]])(
    'given a non-string %j > then drops it',
    (raw) => {
      expect(parseTapClientHeader(raw)).toBeUndefined();
    },
  );
});

describe('toTapClient (#3096)', () => {
  it('accepts a listed platform and a valid version', () => {
    expect(toTapClient('ios', '1.0.10')).toEqual({
      platform: 'ios',
      version: '1.0.10',
    });
  });

  it('rejects anything else, so an unparsed value can never reach the row', () => {
    expect(toTapClient('windows', '1.0.10')).toBeUndefined();
    expect(toTapClient('ios', '1.0.10-beta')).toBeUndefined();
    expect(toTapClient('ios', 1)).toBeUndefined();
    expect(toTapClient(undefined, undefined)).toBeUndefined();
  });
});

describe('readTapClient (#3096)', () => {
  it('reads the build header (Node lower-cases header names)', () => {
    expect(TAP_CLIENT_HEADER).toBe('X-GoGoCash-Client');
    expect(
      readTapClient({ headers: { 'x-gogocash-client': 'android/1.0.10' } }),
    ).toEqual({ platform: 'android', version: '1.0.10' });
  });

  it('is undefined with no header, no headers object or no request', () => {
    expect(readTapClient({ headers: {} })).toBeUndefined();
    expect(readTapClient({})).toBeUndefined();
    expect(readTapClient(undefined)).toBeUndefined();
    expect(readTapClient(null)).toBeUndefined();
  });

  it('never falls back to the User-Agent', () => {
    expect(
      readTapClient({
        headers: { 'user-agent': 'GoGoCash/1.0.10 CFNetwork/1498 Darwin/24' },
      }),
    ).toBeUndefined();
  });

  it('drops a malformed header', () => {
    expect(
      readTapClient({ headers: { 'x-gogocash-client': 'android/latest' } }),
    ).toBeUndefined();
  });
});
