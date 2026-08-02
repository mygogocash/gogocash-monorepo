import { ConsoleLogger } from '@nestjs/common';
import {
  PostHogNestLogger,
  resolveNestLoggerForPostHog,
} from './logging.nest-logger';
import {
  _resetPostHogLoggingForTests,
  emitPostHogLog,
  startPostHogLogging,
} from './logging';

jest.mock('./logging', () => {
  const actual = jest.requireActual('./logging') as typeof import('./logging');
  return {
    ...actual,
    emitPostHogLog: jest.fn(),
  };
});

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

describe('logging.nest-logger', () => {
  const ORIGINAL = process.env;

  beforeEach(() => {
    process.env = { ...ORIGINAL };
    delete process.env.POSTHOG_LOGS_ENABLED;
    delete process.env.POSTHOG_KEY;
    delete process.env.POSTHOG_LOGS_INCLUDE_DEBUG;
    delete process.env.OTEL_SERVICE_NAME;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    _resetPostHogLoggingForTests();
    (emitPostHogLog as jest.Mock).mockClear();
  });

  afterAll(() => {
    process.env = ORIGINAL;
  });

  it('resolveNestLoggerForPostHog > given logging disabled > then returns undefined', () => {
    expect(resolveNestLoggerForPostHog()).toBeUndefined();
  });

  it('resolveNestLoggerForPostHog > given logging enabled > then returns PostHogNestLogger', () => {
    process.env.POSTHOG_LOGS_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_live';
    startPostHogLogging();

    const logger = resolveNestLoggerForPostHog();
    expect(logger).toBeInstanceOf(PostHogNestLogger);
  });

  it('PostHogNestLogger > given log call > then dual-writes to emitPostHogLog', () => {
    process.env.POSTHOG_LOGS_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_live';
    startPostHogLogging();

    const dual = new PostHogNestLogger();
    const superLog = jest
      .spyOn(ConsoleLogger.prototype, 'log')
      .mockImplementation(() => undefined);

    dual.log('hello nest', 'TestContext');

    expect(superLog).toHaveBeenCalled();
    expect(emitPostHogLog).toHaveBeenCalledWith({
      level: 'log',
      message: 'hello nest',
      context: 'TestContext',
    });

    superLog.mockRestore();
  });
});
