import { trace } from '@opentelemetry/api';
import { TracerProvider } from '@opentelemetry/sdk-trace';
import {
  _resetPostHogTracingForTests,
  startPostHogTracing,
  shutdownPostHogTracing,
} from './tracing';
import { QueryRedactingSpanProcessor } from './tracing-query-redaction';

const mockShutdown = jest.fn().mockResolvedValue(undefined);
const mockEnable = jest.fn();
const setGlobalTracerProvider = jest.spyOn(trace, 'setGlobalTracerProvider');

jest.mock('@opentelemetry/sdk-trace', () => ({
  TracerProvider: jest.fn().mockImplementation(() => ({
    shutdown: mockShutdown,
  })),
  BatchSpanProcessor: jest.fn().mockImplementation(() => ({})),
  ParentBasedSampler: jest.fn().mockImplementation(() => ({})),
  TraceIdRatioBasedSampler: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('@opentelemetry/exporter-trace-otlp-proto', () => ({
  OTLPTraceExporter: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('@opentelemetry/auto-instrumentations-node', () => ({
  getNodeAutoInstrumentations: jest.fn(() => [{ enable: mockEnable }]),
}));

jest.mock('@opentelemetry/resources', () => ({
  resourceFromAttributes: jest.fn((attrs) => attrs),
}));

jest.mock('@opentelemetry/context-async-hooks', () => ({
  AsyncLocalStorageContextManager: jest.fn().mockImplementation(() => ({
    enable: jest.fn().mockReturnThis(),
  })),
}));

jest.mock('@opentelemetry/core', () => ({
  CompositePropagator: jest.fn(),
  W3CTraceContextPropagator: jest.fn(),
  W3CBaggagePropagator: jest.fn(),
}));

describe('startPostHogTracing', () => {
  const ORIGINAL = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    _resetPostHogTracingForTests();
    process.env = { ...ORIGINAL };
    delete process.env.POSTHOG_TRACING_ENABLED;
    delete process.env.POSTHOG_KEY;
  });

  afterAll(() => {
    process.env = ORIGINAL;
  });

  it('given kill switch off > then does not register a provider', () => {
    process.env.POSTHOG_KEY = 'phc_test';

    expect(startPostHogTracing()).toBe(false);
    expect(setGlobalTracerProvider).not.toHaveBeenCalled();
  });

  it('given kill switch on + key > then registers provider and enables instrumentations', () => {
    process.env.POSTHOG_TRACING_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_test';

    expect(startPostHogTracing()).toBe(true);
    expect(setGlobalTracerProvider).toHaveBeenCalledTimes(1);
    expect(mockEnable).toHaveBeenCalled();
  });

  it('given kill switch on + key > then query values are redacted before the exporting processor', () => {
    process.env.POSTHOG_TRACING_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_test';

    startPostHogTracing();

    const [options] = (TracerProvider as unknown as jest.Mock).mock
      .calls[0] as [{ spanProcessors: unknown[] }];
    expect(options.spanProcessors).toHaveLength(2);
    expect(options.spanProcessors[0]).toBeInstanceOf(
      QueryRedactingSpanProcessor,
    );
  });

  it('given already started > then is idempotent', () => {
    process.env.POSTHOG_TRACING_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_test';

    expect(startPostHogTracing()).toBe(true);
    expect(startPostHogTracing()).toBe(true);
    expect(setGlobalTracerProvider).toHaveBeenCalledTimes(1);
  });

  it('shutdown > given started > then shuts down the provider', async () => {
    process.env.POSTHOG_TRACING_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_test';

    startPostHogTracing();
    await shutdownPostHogTracing();

    expect(mockShutdown).toHaveBeenCalledTimes(1);
  });
});
