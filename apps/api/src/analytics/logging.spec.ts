import {
  LoggerProvider,
  BatchLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { logs } from '@opentelemetry/api-logs';
import {
  _resetPostHogLoggingForTests,
  emitPostHogLog,
  isPostHogLoggingEnabled,
  shutdownPostHogLogging,
  startPostHogLogging,
} from './logging';

jest.mock('@opentelemetry/api-logs', () => ({
  logs: {
    setGlobalLoggerProvider: jest.fn(),
    getLogger: jest.fn(() => ({ emit: jest.fn() })),
  },
  SeverityNumber: {
    TRACE: 1,
    DEBUG: 5,
    INFO: 9,
    WARN: 13,
    ERROR: 17,
  },
}));

jest.mock('@opentelemetry/exporter-logs-otlp-http', () => ({
  OTLPLogExporter: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('@opentelemetry/sdk-logs', () => ({
  BatchLogRecordProcessor: jest.fn().mockImplementation(() => ({})),
  LoggerProvider: jest.fn().mockImplementation(() => ({
    shutdown: jest.fn().mockResolvedValue(undefined),
  })),
}));

describe('logging', () => {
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
    delete process.env.DEPLOY_REVISION;
    delete process.env.RAILWAY_GIT_COMMIT_SHA;
    jest.clearAllMocks();
    (logs.getLogger as jest.Mock).mockReturnValue({ emit: jest.fn() });
    _resetPostHogLoggingForTests();
  });

  afterAll(() => {
    process.env = ORIGINAL;
  });

  it('startPostHogLogging > given kill switch off > then does not register a provider', () => {
    process.env.POSTHOG_KEY = 'phc_test';
    expect(startPostHogLogging()).toBe(false);
    expect(isPostHogLoggingEnabled()).toBe(false);
    expect(logs.setGlobalLoggerProvider).not.toHaveBeenCalled();
  });

  it('startPostHogLogging > given kill switch on + key > then registers OTLP logger provider', () => {
    process.env.POSTHOG_LOGS_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_live';
    process.env.POSTHOG_HOST = 'https://us.i.posthog.com';

    expect(startPostHogLogging()).toBe(true);
    expect(isPostHogLoggingEnabled()).toBe(true);
    expect(logs.setGlobalLoggerProvider).toHaveBeenCalledTimes(1);
    expect(LoggerProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        processors: expect.any(Array),
      }),
    );
    expect(BatchLogRecordProcessor).toHaveBeenCalledWith({
      exporter: expect.any(Object),
    });
    expect(OTLPLogExporter).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://us.i.posthog.com/i/v1/logs',
        headers: { Authorization: 'Bearer phc_live' },
      }),
    );
    expect(logs.getLogger).toHaveBeenCalledWith('gogocash-api');
  });

  it('emitPostHogLog > given enabled > then emits info for Nest log level', () => {
    const emit = jest.fn();
    (logs.getLogger as jest.Mock).mockReturnValue({ emit });

    process.env.POSTHOG_LOGS_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_live';
    startPostHogLogging();

    emitPostHogLog({
      level: 'log',
      message: 'scheduler ownership ok',
      context: 'Bootstrap',
      attributes: { duration_ms: 12, authorization: 'secret' },
    });

    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        severityText: 'info',
        body: 'scheduler ownership ok',
        attributes: expect.objectContaining({
          'nest.context': 'Bootstrap',
          duration_ms: 12,
        }),
      }),
    );
    const attrs = emit.mock.calls[0][0].attributes as Record<string, unknown>;
    expect(attrs.authorization).toBeUndefined();
  });

  it('emitPostHogLog > given debug without includeDebug > then drops the record', () => {
    const emit = jest.fn();
    (logs.getLogger as jest.Mock).mockReturnValue({ emit });

    process.env.POSTHOG_LOGS_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_live';
    startPostHogLogging();

    emitPostHogLog({ level: 'debug', message: 'noisy' });
    expect(emit).not.toHaveBeenCalled();
  });

  it('shutdownPostHogLogging > given started > then shuts the provider down', async () => {
    process.env.POSTHOG_LOGS_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_live';
    startPostHogLogging();

    const provider = (logs.setGlobalLoggerProvider as jest.Mock).mock
      .calls[0][0] as { shutdown: jest.Mock };
    await shutdownPostHogLogging();
    expect(provider.shutdown).toHaveBeenCalledTimes(1);
    expect(isPostHogLoggingEnabled()).toBe(false);
  });

  describe('service.version (DEPLOY_REVISION, else RAILWAY_GIT_COMMIT_SHA)', () => {
    const SHA = '0123456789abcdef0123456789abcdef01234567';
    const OTHER_SHA = 'fedcba9876543210fedcba9876543210fedcba98';

    const serviceVersion = (): unknown => {
      const options = (LoggerProvider as unknown as jest.Mock).mock
        .calls[0][0] as { resource: { attributes: Record<string, unknown> } };
      return options.resource.attributes['service.version'];
    };

    it('given only DEPLOY_REVISION > then service.version is that revision', () => {
      process.env.POSTHOG_LOGS_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live';
      process.env.DEPLOY_REVISION = SHA;

      expect(startPostHogLogging()).toBe(true);
      expect(serviceVersion()).toBe(SHA);
    });

    it('given DEPLOY_REVISION and RAILWAY_GIT_COMMIT_SHA that differ > then service.version keeps the Railway value', () => {
      process.env.POSTHOG_LOGS_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_live';
      process.env.DEPLOY_REVISION = SHA;
      process.env.RAILWAY_GIT_COMMIT_SHA = OTHER_SHA;

      expect(startPostHogLogging()).toBe(true);
      expect(serviceVersion()).toBe(OTHER_SHA);
    });
  });
});
