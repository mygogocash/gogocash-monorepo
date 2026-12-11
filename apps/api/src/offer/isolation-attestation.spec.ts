import {
  PREVIEW_ISOLATION_ATTESTATION_SCHEMA,
  classifyFirebase,
  classifyMongoDb,
  classifyMongoHost,
  classifyR2Bucket,
  classifyR2Host,
  classifyStripe,
  resolveIsolationAttestation,
  type PreviewIsolationAttestation,
} from './isolation-attestation';

const FULL_SHA = 'a'.repeat(40);

/** Minimal Railway-preview environment that yields an isolated attestation. */
const PREVIEW_ISOLATED_ENV: NodeJS.ProcessEnv = {
  RAILWAY_ENVIRONMENT_NAME: 'preview',
  RAILWAY_GIT_COMMIT_SHA: FULL_SHA,
  MONGO_URI: 'mongodb://mongo-staging.railway.internal/gogocash',
  R2_BUCKET: 'gogocash-catalog-staging',
  R2_PUBLIC_BASE_URL: 'https://media-staging.gogocash.co',
  FIREBASE_PROJECT_ID: 'gogocash-staging',
  STRIPE_SECRET_KEY: 'sk_test_abc123',
};

describe('resolveIsolationAttestation — schema contract', () => {
  it('uses the correct stable schema identifier', () => {
    expect(PREVIEW_ISOLATION_ATTESTATION_SCHEMA).toBe(
      'gogocash.preview-isolation-attestation.v1',
    );
  });
});

describe('resolveIsolationAttestation — 503 fail-closed', () => {
  it.each([
    [
      'production environment',
      {
        RAILWAY_ENVIRONMENT_NAME: 'production',
        RAILWAY_GIT_COMMIT_SHA: FULL_SHA,
      },
    ],
    [
      'staging environment',
      { RAILWAY_ENVIRONMENT_NAME: 'staging', RAILWAY_GIT_COMMIT_SHA: FULL_SHA },
    ],
    [
      'dev environment',
      { RAILWAY_ENVIRONMENT_NAME: 'dev', RAILWAY_GIT_COMMIT_SHA: FULL_SHA },
    ],
    ['missing environment', { RAILWAY_GIT_COMMIT_SHA: FULL_SHA }],
    [
      'blank environment',
      { RAILWAY_ENVIRONMENT_NAME: ' ', RAILWAY_GIT_COMMIT_SHA: FULL_SHA },
    ],
    ['missing SHA', { RAILWAY_ENVIRONMENT_NAME: 'preview' }],
    [
      'short SHA',
      { RAILWAY_ENVIRONMENT_NAME: 'preview', RAILWAY_GIT_COMMIT_SHA: 'abc123' },
    ],
    [
      'blank SHA',
      { RAILWAY_ENVIRONMENT_NAME: 'preview', RAILWAY_GIT_COMMIT_SHA: '' },
    ],
    [
      'generic fallbacks only (not Railway)',
      { APP_ENV: 'preview', COMMIT_SHA: FULL_SHA },
    ],
    [
      'Cloudflare preview pair without runtime CLOUDFLARE_APPLICATION_ID',
      {
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
        CLOUDFLARE_GIT_COMMIT_SHA: FULL_SHA,
      },
    ],
    [
      'Cloudflare production environment',
      {
        CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'production',
        CLOUDFLARE_GIT_COMMIT_SHA: FULL_SHA,
      },
    ],
  ])('throws 503 for %s', (_label, env) => {
    let thrown: unknown;
    try {
      resolveIsolationAttestation(env);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      message: 'Preview isolation attestation is unavailable',
    });
    expect((thrown as { getStatus: () => number }).getStatus()).toBe(503);
  });
});

describe('resolveIsolationAttestation — happy path (isolated)', () => {
  let result: PreviewIsolationAttestation;

  beforeAll(() => {
    result = resolveIsolationAttestation(PREVIEW_ISOLATED_ENV);
  });

  it('emits schema and preview environment metadata', () => {
    expect(result.schema).toBe(PREVIEW_ISOLATION_ATTESTATION_SCHEMA);
    expect(result.environment).toBe('preview');
    expect(result.revision).toBe(FULL_SHA);
  });

  it('emits schema and preview metadata on Cloudflare Containers when CLOUDFLARE_APPLICATION_ID is present', () => {
    const cfResult = resolveIsolationAttestation({
      CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
      CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
      CLOUDFLARE_GIT_COMMIT_SHA: FULL_SHA,
      MONGO_URI: 'mongodb://mongo-staging.railway.internal/gogocash',
      R2_BUCKET: 'gogocash-catalog-staging',
      R2_PUBLIC_BASE_URL: 'https://media-staging.gogocash.co',
      FIREBASE_PROJECT_ID: 'gogocash-staging',
      STRIPE_SECRET_KEY: 'sk_test_abc123',
    });
    expect(cfResult.schema).toBe(PREVIEW_ISOLATION_ATTESTATION_SCHEMA);
    expect(cfResult.environment).toBe('preview');
    expect(cfResult.revision).toBe(FULL_SHA);
  });

  it('classifies staging mongo correctly', () => {
    expect(result.mongo.host_class).toBe('staging');
    expect(result.mongo.db_class).toBe('other');
  });

  it('classifies staging R2 correctly', () => {
    expect(result.r2.bucket_class).toBe('staging');
    expect(result.r2.host_class).toBe('staging');
  });

  it('classifies staging firebase correctly', () => {
    expect(result.providers.firebase).toBe('staging');
  });

  it('classifies test stripe correctly', () => {
    expect(result.providers.stripe).toBe('test');
  });

  it('resolves absent providers as absent', () => {
    expect(result.providers.involve).toBe('absent');
    expect(result.providers.optimise).toBe('absent');
    expect(result.providers.accesstrade).toBe('absent');
    expect(result.providers.email).toBe('absent');
    expect(result.providers.analytics).toBe('absent');
  });

  it('reports all chains absent when chain IDs are not set', () => {
    expect(result.chain.polygon_present).toBe(false);
    expect(result.chain.bnb_present).toBe(false);
    expect(result.chain.sonic_present).toBe(false);
    expect(result.chain.celo_present).toBe(false);
  });

  it('reports cron and outbox defaults (cron default-on, outbox default-off)', () => {
    expect(result.cron.enabled).toBe(true);
    expect(result.queue.analytics_outbox_enabled).toBe(false);
  });

  it('reports payout enabled by default', () => {
    expect(result.payout.withdrawals_on).toBe(true);
  });

  it('reports all opt-in feature flags as disabled when not set', () => {
    expect(result.feature_flags.minipay_enabled).toBe(false);
    expect(result.feature_flags.gogotrack_enabled).toBe(true); // default-on like WITHDRAWALS_ENABLED
    expect(result.feature_flags.person_profile_sync_enabled).toBe(false);
  });

  it('no longer reports the retired REFERRAL_BONUS_ENABLED, whatever it is set to (#3101)', () => {
    const attested = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      REFERRAL_BONUS_ENABLED: 'true',
    });
    expect(Object.keys(attested.feature_flags).sort()).toEqual([
      'gogotrack_enabled',
      'minipay_enabled',
      'person_profile_sync_enabled',
    ]);
  });

  it('reports isolation_gate.status = isolated', () => {
    expect(result.isolation_gate.status).toBe('isolated');
    expect(result.isolation_gate.blocking_fields).toEqual([]);
  });
});

describe('resolveIsolationAttestation — secret scrub (no free-text values)', () => {
  it('never emits URIs, secrets, bucket names, project IDs or keys as free text', () => {
    const env: NodeJS.ProcessEnv = {
      ...PREVIEW_ISOLATED_ENV,
      MONGO_URI:
        'mongodb+srv://operator:s3cr3t@cluster.mongodb.net/gogocash-staging',
      R2_BUCKET: 'gogocash-catalog-staging',
      R2_PUBLIC_BASE_URL: 'https://media-staging.gogocash.co',
      FIREBASE_PROJECT_ID: 'gogocash-staging',
      STRIPE_SECRET_KEY: 'sk_test_dummy',
      INVOLVE_SECRET: 'involve-secret-value',
      RESEND_API_KEY: 're_abc_secret',
      POSTHOG_KEY: 'phc_mysecretkey',
    };
    const json = JSON.stringify(resolveIsolationAttestation(env));

    // Must never emit raw secrets, URIs, or identifying project/key values
    expect(json).not.toMatch(/mongodb(\+srv)?:\/\//i);
    expect(json).not.toMatch(/sk_test_/i);
    expect(json).not.toMatch(/involve-secret/i);
    expect(json).not.toMatch(/re_abc_secret/i);
    expect(json).not.toMatch(/phc_mysecretkey/i);
    expect(json).not.toMatch(/gogocash-staging/i);
    expect(json).not.toMatch(/mongodb\.net/i);
    // Must emit only classes and booleans
    expect(json).toMatch(/"host_class"\s*:\s*"staging"/);
    expect(json).toMatch(/"bucket_class"\s*:\s*"staging"/);
  });
});

describe('classifyMongoHost', () => {
  it.each([
    ['absent if empty', undefined, 'absent'],
    ['absent if blank', '   ', 'absent'],
    ['local for localhost', 'mongodb://localhost:27017/gogocash', 'local'],
    ['local for 127.0.0.1', 'mongodb://127.0.0.1:27017/gogocash', 'local'],
    [
      'staging for railway staging internal',
      'mongodb://mongo-staging.railway.internal/gogocash',
      'staging',
    ],
    [
      'staging for Atlas staging cluster',
      'mongodb+srv://user:pass@gogocash-staging.abcd1.mongodb.net/gogocash',
      'staging',
    ],
    [
      'preview for railway preview internal',
      'mongodb://mongo-preview.railway.internal/gogocash',
      'preview',
    ],
    [
      'non-staging for Atlas production cluster',
      'mongodb+srv://user:pass@gogocash.4prpd9j.mongodb.net/gogocash',
      'non-staging',
    ],
    [
      'non-staging for bare internal non-staging host',
      'mongodb://mongo.railway.internal/gogocash',
      'non-staging',
    ],
  ])('classifies %s', (_label, uri, expected) => {
    expect(classifyMongoHost(uri)).toBe(expected);
  });
});

describe('classifyMongoDb', () => {
  it.each([
    ['absent if empty', undefined, 'absent'],
    ['other for plain gogocash db', 'mongodb://host/gogocash', 'other'],
    [
      'staging for gogocash-staging db',
      'mongodb://host/gogocash-staging',
      'staging',
    ],
    [
      'staging for Atlas staging URI',
      'mongodb+srv://u:p@host/gogocash-staging?retryWrites=true',
      'staging',
    ],
    ['qa for qa db', 'mongodb://host/gogocash-qa', 'qa'],
    ['dev for dev db', 'mongodb://host/gogocash-dev', 'dev'],
  ])('classifies %s', (_label, uri, expected) => {
    expect(classifyMongoDb(uri)).toBe(expected);
  });
});

describe('classifyR2Bucket', () => {
  it.each([
    ['absent if empty', undefined, 'absent'],
    ['staging for known staging bucket', 'gogocash-catalog-staging', 'staging'],
    [
      'production for known production bucket',
      'gogocash-catalog-production',
      'production',
    ],
    ['custom for any other bucket', 'gogocash-catalog-staging-abc', 'custom'],
    ['custom for an unknown name', 'my-custom-bucket', 'custom'],
  ])('classifies %s', (_label, bucket, expected) => {
    expect(classifyR2Bucket(bucket)).toBe(expected);
  });
});

describe('classifyR2Host', () => {
  it.each([
    ['absent if empty', undefined, 'absent'],
    [
      'staging for media-staging domain',
      'https://media-staging.gogocash.co',
      'staging',
    ],
    [
      'production for production media domain',
      'https://media.gogocash.co',
      'production',
    ],
    ['custom for unknown CDN', 'https://cdn.example.com', 'custom'],
  ])('classifies %s', (_label, url, expected) => {
    expect(classifyR2Host(url)).toBe(expected);
  });
});

describe('classifyFirebase', () => {
  it.each([
    ['absent if empty', undefined, 'absent'],
    ['production for gogocash-7518f', 'gogocash-7518f', 'production'],
    ['staging for gogocash-staging', 'gogocash-staging', 'staging'],
    ['staging for gogocash-staging-637d5', 'gogocash-staging-637d5', 'staging'],
    ['other for unknown project', 'my-firebase-preview', 'other'],
  ])('classifies %s', (_label, projectId, expected) => {
    expect(classifyFirebase(projectId)).toBe(expected);
  });
});

describe('classifyStripe', () => {
  it.each([
    ['absent if empty', undefined, 'absent'],
    ['live for sk_live_ prefix', 'sk_live_abc123', 'live'],
    ['test for sk_test_ prefix', 'sk_test_abc123', 'test'],
    ['other for unrecognised key format', 'rk_live_something', 'other'],
  ])('classifies %s', (_label, key, expected) => {
    expect(classifyStripe(key)).toBe(expected);
  });
});

describe('resolveIsolationAttestation — isolation gate breach', () => {
  it('breaches on production firebase', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      FIREBASE_PROJECT_ID: 'gogocash-7518f',
    });
    expect(result.isolation_gate.status).toBe('breached');
    expect(result.isolation_gate.blocking_fields).toContain(
      'providers.firebase',
    );
  });

  it('breaches on live stripe key', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      STRIPE_SECRET_KEY: 'sk_live_dummy',
    });
    expect(result.isolation_gate.status).toBe('breached');
    expect(result.isolation_gate.blocking_fields).toContain('providers.stripe');
  });

  it('breaches on production R2 bucket', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      R2_BUCKET: 'gogocash-catalog-production',
    });
    expect(result.isolation_gate.status).toBe('breached');
    expect(result.isolation_gate.blocking_fields).toContain('r2.bucket');
  });

  it('breaches on production R2 host', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      R2_PUBLIC_BASE_URL: 'https://media.gogocash.co',
    });
    expect(result.isolation_gate.status).toBe('breached');
    expect(result.isolation_gate.blocking_fields).toContain('r2.host');
  });

  it('breaches on non-staging mongo host', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      MONGO_URI: 'mongodb+srv://u:p@gogocash.4prpd9j.mongodb.net/gogocash',
    });
    expect(result.isolation_gate.status).toBe('breached');
    expect(result.isolation_gate.blocking_fields).toContain('mongo.host');
  });

  it('accumulates all blocking fields when multiple production markers are present', () => {
    const result = resolveIsolationAttestation({
      RAILWAY_ENVIRONMENT_NAME: 'preview',
      RAILWAY_GIT_COMMIT_SHA: FULL_SHA,
      MONGO_URI: 'mongodb+srv://u:p@gogocash.4prpd9j.mongodb.net/gogocash',
      R2_BUCKET: 'gogocash-catalog-production',
      R2_PUBLIC_BASE_URL: 'https://media.gogocash.co',
      FIREBASE_PROJECT_ID: 'gogocash-7518f',
      STRIPE_SECRET_KEY: 'sk_live_abc',
    });
    expect(result.isolation_gate.status).toBe('breached');
    expect(result.isolation_gate.blocking_fields).toEqual(
      expect.arrayContaining([
        'providers.firebase',
        'providers.stripe',
        'r2.bucket',
        'r2.host',
        'mongo.host',
      ]),
    );
  });

  it('does not breach on a staging firebase project with production R2 absent', () => {
    const result = resolveIsolationAttestation({
      RAILWAY_ENVIRONMENT_NAME: 'preview',
      RAILWAY_GIT_COMMIT_SHA: FULL_SHA,
      FIREBASE_PROJECT_ID: 'gogocash-staging',
      MONGO_URI: 'mongodb://mongo-staging.railway.internal/gogocash',
    });
    // R2 absent → no r2 blocking; Stripe absent → no stripe blocking
    expect(result.isolation_gate.blocking_fields).not.toContain(
      'providers.firebase',
    );
    expect(result.isolation_gate.blocking_fields).not.toContain(
      'providers.stripe',
    );
  });
});

describe('resolveIsolationAttestation — feature flags and provider flags', () => {
  it('detects chain IDs when set', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      CHAIN_ID_WITHDRAW_POLYGON: '137',
      CHAIN_ID_WITHDRAW_BNB: '56',
    });
    expect(result.chain.polygon_present).toBe(true);
    expect(result.chain.bnb_present).toBe(true);
    expect(result.chain.sonic_present).toBe(false);
    expect(result.chain.celo_present).toBe(false);
  });

  it('detects present providers when secrets are set', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      INVOLVE_SECRET: 'involve-secret',
      OPTIMISE_API_KEY: 'opt-key',
      ACCESSTRADE_POSTBACK_SECRET: 'at-secret',
      RESEND_API_KEY: 're_abc',
      POSTHOG_KEY: 'phc_key',
    });
    expect(result.providers.involve).toBe('present');
    expect(result.providers.optimise).toBe('present');
    expect(result.providers.accesstrade).toBe('present');
    expect(result.providers.email).toBe('present');
    expect(result.providers.analytics).toBe('present');
  });

  /*
   * #1707 — inverted deliberately. INVOLVE_SECRET_OLD was a presence fallback
   * for a legacy conversion cron that has been removed as dead code, so a stack
   * carrying only that variable now configures no Involve integration at all
   * and must not report itself as provisioned.
   */
  it('no longer treats INVOLVE_SECRET_OLD as involve presence', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      INVOLVE_SECRET: '',
      INVOLVE_SECRET_OLD: 'old-secret',
    });
    expect(result.providers.involve).toBe('absent');
  });

  it('disables cron only when CRON_ENABLED=false', () => {
    const withFalse = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      CRON_ENABLED: 'false',
    });
    expect(withFalse.cron.enabled).toBe(false);

    const withOther = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      CRON_ENABLED: '0',
    });
    expect(withOther.cron.enabled).toBe(true);
  });

  it('enables analytics outbox only when ANALYTICS_OUTBOX_ENABLED=true', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      ANALYTICS_OUTBOX_ENABLED: 'true',
    });
    expect(result.queue.analytics_outbox_enabled).toBe(true);
  });

  it('disables payout only when WITHDRAWALS_ENABLED=false', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      WITHDRAWALS_ENABLED: 'false',
    });
    expect(result.payout.withdrawals_on).toBe(false);
  });

  it('reads GOTOTRACK_ENABLED alias when primary GOGOTRACK_ENABLED is absent', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      GOTOTRACK_ENABLED: 'false',
    });
    expect(result.feature_flags.gogotrack_enabled).toBe(false);
  });

  it('prefers GOGOTRACK_ENABLED over GOTOTRACK_ENABLED alias', () => {
    const result = resolveIsolationAttestation({
      ...PREVIEW_ISOLATED_ENV,
      GOGOTRACK_ENABLED: 'true',
      GOTOTRACK_ENABLED: 'false',
    });
    expect(result.feature_flags.gogotrack_enabled).toBe(true);
  });
});
