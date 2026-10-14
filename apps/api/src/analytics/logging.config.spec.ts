import {
  resolvePostHogLogsEndpoint,
  resolveLoggingConfig,
  scrubLogAttributeKey,
  shouldExportNestLogLevel,
} from './logging.config';

describe('logging.config', () => {
  const ORIGINAL = process.env;

  beforeEach(() => {
    process.env = { ...ORIGINAL };
    delete process.env.POSTHOG_LOGS_ENABLED;
    delete process.env.POSTHOG_KEY;
    delete process.env.POSTHOG_HOST;
    delete process.env.POSTHOG_LOGS_INCLUDE_DEBUG;
    delete process.env.OTEL_SERVICE_NAME;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    delete process.env.DEPLOY_ENV;
  });

  afterAll(() => {
    process.env = ORIGINAL;
  });

  describe('resolveLoggingConfig > given kill switch off', () => {
    it('then returns disabled even with POSTHOG_KEY', () => {
      process.env.POSTHOG_KEY = 'phc_test';
      delete process.env.POSTHOG_LOGS_ENABLED;

      expect(resolveLoggingConfig()).toEqual({ enabled: false });
    });

    it('then returns disabled when POSTHOG_LOGS_ENABLED is not the literal true', () => {
      process.env.POSTHOG_KEY = 'phc_test';
      process.env.POSTHOG_LOGS_ENABLED = '1';

      expect(resolveLoggingConfig()).toEqual({ enabled: false });
    });
  });

  describe('resolveLoggingConfig > given kill switch on', () => {
    it('then returns disabled when POSTHOG_KEY is missing', () => {
      process.env.POSTHOG_LOGS_ENABLED = 'true';
      delete process.env.POSTHOG_KEY;

      expect(resolveLoggingConfig()).toEqual({ enabled: false });
    });

    it('then returns a PostHog OTLP logs config with defaults', () => {
      process.env.POSTHOG_LOGS_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live_token';
      process.env.POSTHOG_HOST = 'https://us.i.posthog.com';
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';

      expect(resolveLoggingConfig()).toEqual({
        enabled: true,
        serviceName: 'gogocash-api',
        environment: 'production',
        includeDebug: false,
        logsEndpoint: 'https://us.i.posthog.com/i/v1/logs',
        authorizationHeader: 'Bearer phc_live_token',
      });
    });

    it('then sets includeDebug when POSTHOG_LOGS_INCLUDE_DEBUG is true', () => {
      process.env.POSTHOG_LOGS_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live_token';
      process.env.POSTHOG_LOGS_INCLUDE_DEBUG = 'true';

      const config = resolveLoggingConfig();
      expect(config.enabled).toBe(true);
      if (config.enabled) {
        expect(config.includeDebug).toBe(true);
      }
    });
  });

  describe('resolveLoggingConfig > environment label (DEPLOY_ENV, else RAILWAY_ENVIRONMENT_NAME, else NODE_ENV)', () => {
    beforeEach(() => {
      process.env.POSTHOG_LOGS_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live_token';
    });

    it('given only DEPLOY_ENV > then environment comes from it', () => {
      process.env.DEPLOY_ENV = 'preview';

      expect(resolveLoggingConfig()).toMatchObject({
        enabled: true,
        environment: 'preview',
      });
    });

    it('given DEPLOY_ENV and RAILWAY_ENVIRONMENT_NAME that differ > then environment keeps the Railway value', () => {
      process.env.DEPLOY_ENV = 'preview';
      process.env.RAILWAY_ENVIRONMENT_NAME = 'production';

      expect(resolveLoggingConfig()).toMatchObject({
        enabled: true,
        environment: 'production',
      });
    });

    it('given neither name > then environment falls back to NODE_ENV', () => {
      process.env.NODE_ENV = 'production';

      expect(resolveLoggingConfig()).toMatchObject({
        enabled: true,
        environment: 'production',
      });
    });
  });

  describe('resolvePostHogLogsEndpoint', () => {
    it('given host without trailing slash > then appends /i/v1/logs', () => {
      expect(resolvePostHogLogsEndpoint('https://eu.i.posthog.com')).toBe(
        'https://eu.i.posthog.com/i/v1/logs',
      );
    });

    it('given host with trailing slash > then does not double-slash', () => {
      expect(resolvePostHogLogsEndpoint('https://us.i.posthog.com/')).toBe(
        'https://us.i.posthog.com/i/v1/logs',
      );
    });
  });

  describe('shouldExportNestLogLevel', () => {
    it('given includeDebug false > then drops debug and verbose', () => {
      expect(shouldExportNestLogLevel('log', false)).toBe(true);
      expect(shouldExportNestLogLevel('warn', false)).toBe(true);
      expect(shouldExportNestLogLevel('error', false)).toBe(true);
      expect(shouldExportNestLogLevel('debug', false)).toBe(false);
      expect(shouldExportNestLogLevel('verbose', false)).toBe(false);
    });

    it('given includeDebug true > then exports debug and verbose', () => {
      expect(shouldExportNestLogLevel('debug', true)).toBe(true);
      expect(shouldExportNestLogLevel('verbose', true)).toBe(true);
    });
  });

  describe('scrubLogAttributeKey', () => {
    it('given sensitive keys > then rejects them', () => {
      expect(scrubLogAttributeKey('authorization')).toBe(false);
      expect(scrubLogAttributeKey('user_email')).toBe(false);
      expect(scrubLogAttributeKey('access_token')).toBe(false);
    });

    it('given safe keys > then allows them', () => {
      expect(scrubLogAttributeKey('route')).toBe(true);
      expect(scrubLogAttributeKey('status_code')).toBe(true);
      expect(scrubLogAttributeKey('duration_ms')).toBe(true);
    });
  });
});
