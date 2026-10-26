import {
  API_CORS_ALLOWED_HEADERS,
  API_LOCAL_DEV_CORS_ORIGINS,
  API_PREVIEW_CORS_ORIGINS,
  apiBaseCorsOrigins,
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

describe('apiBaseCorsOrigins', () => {
  const PRODUCTION_ENV = { RAILWAY_ENVIRONMENT_NAME: 'production' };
  const PREVIEW_ENV = { RAILWAY_ENVIRONMENT_NAME: 'preview' };

  const AI_TEST_ORIGINS = [
    'https://app-ai-test.gogocash.co',
    'https://admin-ai-test.gogocash.co',
    'https://gogocash-admin-ai-test.web.app',
    'https://gogocash-web-ai-test--gogocash-app-staging.us-central1.hosted.app',
  ];

  // Literal copy of CORS_ALLOWLIST in apps/api/src/main.ts at origin/main
  // (f676d4eca). A reorder or an accidental drop fails T5.
  const ORIGIN_MAIN_CORS_ALLOWLIST = [
    'https://app.staging.gogocash.co',
    'https://admin.staging.gogocash.co',
    'https://app-staging.gogocash.co',
    'https://admin-staging.gogocash.co',
    'https://staging.gogocash.co',
    'https://gogocash-staging-637d5.web.app',
    'https://gogocash-web--gogocash-app-staging.us-central1.hosted.app',
    'https://app-ai-test.gogocash.co',
    'https://admin-ai-test.gogocash.co',
    'https://gogocash-admin-ai-test.web.app',
    'https://gogocash-web-ai-test--gogocash-app-staging.us-central1.hosted.app',
    'https://preview.gogocash.co',
    'https://admin-preview.gogocash.co',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:3002',
    'http://localhost:8081',
    'http://localhost:19006',
    'https://app.gogocash.co',
    'https://admin.gogocash.co',
    'https://gogocash.co',
    'https://www.gogocash.co',
  ];

  it('T1 production keeps the customer, admin, apex and preview origins', () => {
    expect(apiBaseCorsOrigins(PRODUCTION_ENV)).toEqual(
      expect.arrayContaining([
        'https://app.gogocash.co',
        'https://admin.gogocash.co',
        'https://gogocash.co',
        'https://www.gogocash.co',
        'https://preview.gogocash.co',
        'https://admin-preview.gogocash.co',
      ]),
    );
  });

  it('T1 production excludes every localhost and AI-test origin', () => {
    const origins = apiBaseCorsOrigins(PRODUCTION_ENV);
    for (const origin of [...API_LOCAL_DEV_CORS_ORIGINS, ...AI_TEST_ORIGINS]) {
      expect(origins).not.toContain(origin);
    }
  });

  it('T2 preview includes the localhost origins and excludes the AI-test origins', () => {
    const origins = apiBaseCorsOrigins(PREVIEW_ENV);
    expect(origins).toEqual(
      expect.arrayContaining([...API_LOCAL_DEV_CORS_ORIGINS]),
    );
    for (const origin of AI_TEST_ORIGINS) {
      expect(origins).not.toContain(origin);
    }
  });

  it('T3 off Railway: NODE_ENV=production excludes localhost, NODE_ENV=development includes it', () => {
    const production = apiBaseCorsOrigins({ NODE_ENV: 'production' });
    const development = apiBaseCorsOrigins({ NODE_ENV: 'development' });
    for (const origin of API_LOCAL_DEV_CORS_ORIGINS) {
      expect(production).not.toContain(origin);
      expect(development).toContain(origin);
    }
  });

  it('T4 production allow-set refuses localhost and the retired web.app origin, allows admin and a missing origin', () => {
    const allowSet = buildCorsAllowSet(apiBaseCorsOrigins(PRODUCTION_ENV), '');
    expect(isCorsOriginAllowed(allowSet, 'http://localhost:3000')).toBe(false);
    expect(
      isCorsOriginAllowed(allowSet, 'https://gogocash-admin-ai-test.web.app'),
    ).toBe(false);
    expect(isCorsOriginAllowed(allowSet, 'https://admin.gogocash.co')).toBe(
      true,
    );
    expect(isCorsOriginAllowed(allowSet, undefined)).toBe(true);
  });

  it('T5 parity: outside production it equals origin/main minus the four AI-test origins, in order', () => {
    const expected = ORIGIN_MAIN_CORS_ALLOWLIST.filter(
      (origin) => !AI_TEST_ORIGINS.includes(origin),
    );
    expect(apiBaseCorsOrigins({ NODE_ENV: 'development' })).toEqual(expected);
    expect(apiBaseCorsOrigins(PREVIEW_ENV)).toEqual(expected);
  });
});
