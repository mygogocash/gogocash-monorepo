import { ConsoleLogger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { assignRequestId, requestIdOf } from '../common/request-id';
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

  it('PostHogNestLogger > given a log line during a request > then carries its request_id attribute (#5710 E2)', () => {
    process.env.POSTHOG_LOGS_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_live';
    startPostHogLogging();

    const dual = new PostHogNestLogger();
    const superError = jest
      .spyOn(ConsoleLogger.prototype, 'error')
      .mockImplementation(() => undefined);
    // #5862 A-1: the id the API gave the request (a caller's is not reused
    // without the admin forwarder credential).
    const req = {
      headers: { 'x-request-id': '3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c' },
    } as unknown as Request;
    const res = { setHeader: () => undefined } as unknown as Response;

    assignRequestId(req, res, () => dual.error('failed', 'TestContext'));
    dual.error('after the request', 'TestContext');
    const id = requestIdOf(req);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    expect(emitPostHogLog).toHaveBeenNthCalledWith(1, {
      level: 'error',
      message: 'failed',
      context: 'TestContext',
      attributes: { request_id: id },
    });
    // Outside a request: no attribute at all.
    expect(emitPostHogLog).toHaveBeenNthCalledWith(2, {
      level: 'error',
      message: 'after the request',
      context: 'TestContext',
    });

    superError.mockRestore();
  });
});
