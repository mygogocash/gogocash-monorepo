import {
  resolvePostHogTracesEndpoint,
  resolveTracingConfig,
  scrubSpanAttributeKey,
} from './tracing.config';

describe('tracing.config', () => {
  const ORIGINAL = process.env;

  beforeEach(() => {
    process.env = { ...ORIGINAL };
    delete process.env.POSTHOG_TRACING_ENABLED;
    delete process.env.POSTHOG_KEY;
    delete process.env.POSTHOG_HOST;
    delete process.env.POSTHOG_TRACING_SAMPLE_RATE;
    delete process.env.OTEL_SERVICE_NAME;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    delete process.env.DEPLOY_ENV;
  });

  afterAll(() => {
    process.env = ORIGINAL;
  });

  describe('resolveTracingConfig > given kill switch off', () => {
    it('then returns disabled even with POSTHOG_KEY', () => {
      process.env.POSTHOG_KEY = 'phc_test';
      delete process.env.POSTHOG_TRACING_ENABLED;

      expect(resolveTracingConfig()).toEqual({ enabled: false });
    });

    it('then returns disabled when POSTHOG_TRACING_ENABLED is not the literal true', () => {
      process.env.POSTHOG_KEY = 'phc_test';
      process.env.POSTHOG_TRACING_ENABLED = '1';

      expect(resolveTracingConfig()).toEqual({ enabled: false });
    });
  });

  describe('resolveTracingConfig > given kill switch on', () => {
    it('then returns disabled when POSTHOG_KEY is missing', () => {
      process.env.POSTHOG_TRACING_ENABLED = 'true';
      delete process.env.POSTHOG_KEY;

      expect(resolveTracingConfig()).toEqual({ enabled: false });
    });

    it('then returns a PostHog OTLP config with defaults', () => {
      process.env.POSTHOG_TRACING_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live_token';
      process.env.POSTHOG_HOST = 'https://us.i.posthog.com';
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';

      expect(resolveTracingConfig()).toEqual({
        enabled: true,
        serviceName: 'gogocash-api',
        environment: 'production',
        sampleRate: 0.1,
        tracesEndpoint: 'https://us.i.posthog.com/i/v1/traces',
        authorizationHeader: 'Bearer phc_live_token',
      });
    });

    it('then clamps sample rate into (0, 1]', () => {
      process.env.POSTHOG_TRACING_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live_token';
      process.env.POSTHOG_TRACING_SAMPLE_RATE = '2';

      const config = resolveTracingConfig();
      expect(config.enabled).toBe(true);
      if (config.enabled) {
        expect(config.sampleRate).toBe(1);
      }
    });

    it('then treats sample rate 0 as disabled export (still enabled:false)', () => {
      process.env.POSTHOG_TRACING_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live_token';
      process.env.POSTHOG_TRACING_SAMPLE_RATE = '0';

      expect(resolveTracingConfig()).toEqual({ enabled: false });
    });
  });

  describe('resolveTracingConfig > environment label (DEPLOY_ENV, else RAILWAY_ENVIRONMENT_NAME, else NODE_ENV)', () => {
    beforeEach(() => {
      process.env.POSTHOG_TRACING_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live_token';
    });

    it('given only DEPLOY_ENV > then environment comes from it', () => {
      process.env.DEPLOY_ENV = 'preview';

      expect(resolveTracingConfig()).toMatchObject({
        enabled: true,
        environment: 'preview',
      });
    });

    it('given DEPLOY_ENV and RAILWAY_ENVIRONMENT_NAME that differ > then environment keeps the Railway value', () => {
      process.env.DEPLOY_ENV = 'preview';
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';

      expect(resolveTracingConfig()).toMatchObject({
        enabled: true,
        environment: 'production',
      });
    });

    it('given neither name > then environment falls back to NODE_ENV', () => {
      process.env.NODE_ENV = 'production';

      expect(resolveTracingConfig()).toMatchObject({
        enabled: true,
        environment: 'production',
      });
    });
  });

  describe('resolvePostHogTracesEndpoint', () => {
    it('given host without trailing slash > then appends /i/v1/traces', () => {
      expect(resolvePostHogTracesEndpoint('https://eu.i.posthog.com')).toBe(
        'https://eu.i.posthog.com/i/v1/traces',
      );
    });

    it('given host with trailing slash > then does not double-slash', () => {
      expect(resolvePostHogTracesEndpoint('https://us.i.posthog.com/')).toBe(
        'https://us.i.posthog.com/i/v1/traces',
      );
    });
  });

  describe('scrubSpanAttributeKey', () => {
    it('given sensitive header keys > then rejects them', () => {
      expect(scrubSpanAttributeKey('http.request.header.authorization')).toBe(
        false,
      );
      expect(scrubSpanAttributeKey('http.request.header.cookie')).toBe(false);
      expect(scrubSpanAttributeKey('http.request.header.x-api-key')).toBe(
        false,
      );
    });

    it('given safe route attributes > then allows them', () => {
      expect(scrubSpanAttributeKey('http.route')).toBe(true);
      expect(scrubSpanAttributeKey('http.status_code')).toBe(true);
      expect(scrubSpanAttributeKey('service.name')).toBe(true);
    });
  });
});
