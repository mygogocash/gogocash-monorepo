import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import {
  _resetPostHogTracingForTests,
  startPostHogTracing,
  shutdownPostHogTracing,
} from './tracing';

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
    delete process.env.DEPLOY_REVISION;
    delete process.env.RAILWAY_GIT_COMMIT_SHA;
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

  describe('service.version (DEPLOY_REVISION, else RAILWAY_GIT_COMMIT_SHA)', () => {
    const SHA = '0123456789abcdef0123456789abcdef01234567';
    const OTHER_SHA = 'fedcba9876543210fedcba9876543210fedcba98';

    // resourceFromAttributes is mocked to return its input, so the resource is
    // the attribute map itself.
    const serviceVersion = (): unknown => {
      const options = (NodeTracerProvider as unknown as jest.Mock).mock
        .calls[0][0] as { resource: Record<string, unknown> };
      return options.resource['service.version'];
    };

    it('given only DEPLOY_REVISION > then service.version is that revision', () => {
      process.env.POSTHOG_TRACING_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_test';
      process.env.DEPLOY_REVISION = SHA;

      expect(startPostHogTracing()).toBe(true);
      expect(serviceVersion()).toBe(SHA);
    });

    it('given DEPLOY_REVISION and RAILWAY_GIT_COMMIT_SHA that differ > then service.version keeps the Railway value', () => {
      process.env.POSTHOG_TRACING_ENABLED = 'true';
      process.env.POSTHOG_KEY = 'phc_test';
      process.env.DEPLOY_REVISION = SHA;
      process.env.RAILWAY_GIT_COMMIT_SHA = OTHER_SHA;

      expect(startPostHogTracing()).toBe(true);
      expect(serviceVersion()).toBe(OTHER_SHA);
    });
  });
});
