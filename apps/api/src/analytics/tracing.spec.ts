import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import {
  _resetPostHogTracingForTests,
  startPostHogTracing,
  shutdownPostHogTracing,
} from './tracing';
import { QueryRedactingSpanProcessor } from './tracing-query-redaction';

const mockRegister = jest.fn();
const mockShutdown = jest.fn().mockResolvedValue(undefined);
const mockEnable = jest.fn();

jest.mock('@opentelemetry/sdk-trace-node', () => ({
  NodeTracerProvider: jest.fn().mockImplementation(() => ({
    register: mockRegister,
    shutdown: mockShutdown,
  })),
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

jest.mock('@opentelemetry/sdk-trace-base', () => ({
  BatchSpanProcessor: jest.fn().mockImplementation(() => ({})),
  ParentBasedSampler: jest.fn().mockImplementation(() => ({})),
  TraceIdRatioBasedSampler: jest.fn().mockImplementation(() => ({})),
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
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('given kill switch on + key > then registers provider and enables instrumentations', () => {
    process.env.POSTHOG_TRACING_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_test';

    expect(startPostHogTracing()).toBe(true);
    expect(mockRegister).toHaveBeenCalledTimes(1);
    expect(mockEnable).toHaveBeenCalled();
  });

  it('given kill switch on + key > then query values are redacted before the exporting processor', () => {
    process.env.POSTHOG_TRACING_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_test';

    startPostHogTracing();

    const [options] = (NodeTracerProvider as unknown as jest.Mock).mock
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
    expect(mockRegister).toHaveBeenCalledTimes(1);
  });

  it('shutdown > given started > then shuts down the provider', async () => {
    process.env.POSTHOG_TRACING_ENABLED = 'true';
    process.env.POSTHOG_KEY = 'phc_test';

    startPostHogTracing();
    await shutdownPostHogTracing();

    expect(mockShutdown).toHaveBeenCalledTimes(1);
  });
});
