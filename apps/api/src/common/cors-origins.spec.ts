import {
  API_CORS_ALLOWED_HEADERS,
  API_PREVIEW_CORS_ORIGINS,
  parseExtraOrigins,
  buildCorsAllowSet,
  isCorsOriginAllowed,
} from './cors-origins';

it('allows the bank-withdraw idempotency header through browser preflight', () => {
  expect(API_CORS_ALLOWED_HEADERS).toContain('Idempotency-Key');
});

it('allows the customer PDPA consent id through browser preflight', () => {
  expect(API_CORS_ALLOWED_HEADERS).toContain('X-PDPA-Consent-ID');
});

it('allows the app build header through browser preflight (#3096)', () => {
  // The API must accept it before any web build sends it, or preflight blocks
  // the Shop Now mint the header rides on.
  expect(API_CORS_ALLOWED_HEADERS).toContain('X-GoGoCash-Client');
});

it('keeps the server-only Learn session credential out of browser CORS', () => {
  expect(API_CORS_ALLOWED_HEADERS).not.toContain('X-Learn-Session');
});

it('keeps the native-only Play Integrity headers out of browser CORS', () => {
  // Only the Android app attaches them. Allowing them here would invite a web
  // build to send them, and a browser has no Play Integrity token to send.
  for (const header of API_CORS_ALLOWED_HEADERS) {
    expect(header.toLowerCase()).not.toMatch(/^x-play-integrity-/);
  }
});

it('allows the stable preview customer and admin origins without deploy-time configuration', () => {
  const allowSet = buildCorsAllowSet(API_PREVIEW_CORS_ORIGINS, '');

  expect(isCorsOriginAllowed(allowSet, 'https://preview.gogocash.co')).toBe(
    true,
  );
  expect(
    isCorsOriginAllowed(allowSet, 'https://admin-preview.gogocash.co'),
  ).toBe(true);
});

describe('cors-origins', () => {
  describe('parseExtraOrigins', () => {
    it('returns [] for undefined, null, or blank input', () => {
      expect(parseExtraOrigins(undefined)).toEqual([]);
      expect(parseExtraOrigins(null)).toEqual([]);
      expect(parseExtraOrigins('')).toEqual([]);
      expect(parseExtraOrigins('   ,  , ')).toEqual([]);
    });

    it('splits on commas, trims whitespace, and drops blanks', () => {
      expect(
        parseExtraOrigins('https://a.co, https://b.co ,, https://c.co'),
      ).toEqual(['https://a.co', 'https://b.co', 'https://c.co']);
    });
  });

  describe('buildCorsAllowSet', () => {
    it('with empty env equals the base list (no behavior change)', () => {
      const base = ['https://app.gogocash.co', 'http://localhost:3000'];
      expect([...buildCorsAllowSet(base, '')]).toEqual(base);
      expect([...buildCorsAllowSet(base, undefined)]).toEqual(base);
    });

    it('merges base + extra origins, de-duplicated', () => {
      const set = buildCorsAllowSet(
        ['https://a.co'],
        'https://b.co,https://a.co',
      );
      expect(set.has('https://a.co')).toBe(true);
      expect(set.has('https://b.co')).toBe(true);
      expect(set.size).toBe(2);
    });
  });

  describe('isCorsOriginAllowed', () => {
    const allowSet = buildCorsAllowSet(
      ['https://app.gogocash.co'],
      'https://gogocash-admin-production.up.railway.app',
    );

    it('allows a missing origin (server-to-server, curl, same-origin)', () => {
      expect(isCorsOriginAllowed(allowSet, undefined)).toBe(true);
    });

    it('allows an exact base origin', () => {
      expect(isCorsOriginAllowed(allowSet, 'https://app.gogocash.co')).toBe(
        true,
      );
    });

    it('allows staging app custom domain', () => {
      const set = buildCorsAllowSet(
        ['https://app.gogocash.co', 'https://app-staging.gogocash.co'],
        'https://gogocash-admin-production.up.railway.app',
      );
      expect(isCorsOriginAllowed(set, 'https://app-staging.gogocash.co')).toBe(
        true,
      );
    });

    it('allows Railway app-web preview host when listed in CORS_EXTRA_ORIGINS', () => {
      const set = buildCorsAllowSet(
        ['https://app.gogocash.co'],
        'https://gogocash-mobile-production.up.railway.app',
      );
      expect(
        isCorsOriginAllowed(
          set,
          'https://gogocash-mobile-production.up.railway.app',
        ),
      ).toBe(true);
    });

    it('rejects an unknown origin', () => {
      expect(isCorsOriginAllowed(allowSet, 'https://evil.example.com')).toBe(
        false,
      );
    });

    it('rejects non-exact matches — no wildcard/suffix/substring bypass', () => {
      expect(
        isCorsOriginAllowed(allowSet, 'https://app.gogocash.co.attacker.com'),
      ).toBe(false);
      expect(isCorsOriginAllowed(allowSet, 'app.gogocash.co')).toBe(false);
      expect(isCorsOriginAllowed(allowSet, 'https://app.gogocash.co/')).toBe(
        false,
      );
    });
  });
});
