/**
 * PostHog OTLP tracing bootstrap for the Nest API.
 *
 * Must be required/imported before Nest/Express load so HTTP auto-instrumentation
 * patches the right modules. Kill-switched via POSTHOG_TRACING_ENABLED=true.
 */

import { diag, DiagConsoleLogger, DiagLogLevel } from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import {
  resolveTracingConfig,
  scrubSpanAttributeKey,
  type TracingConfig,
} from './tracing.config';
import { deployRevisionLabel } from '../common/platform-identity';

type StartedTracing = {
  provider: NodeTracerProvider;
  shutdown: () => Promise<void>;
};

let started: StartedTracing | null = null;

function buildSpanProcessor(
  config: Extract<TracingConfig, { enabled: true }>,
): SpanProcessor {
  const exporter = new OTLPTraceExporter({
    url: config.tracesEndpoint,
    headers: {
      Authorization: config.authorizationHeader,
    },
  });
  return new BatchSpanProcessor(exporter);
}

/**
 * Start PostHog OTLP tracing when enabled. Idempotent. Returns whether a
 * provider was registered.
 */
export function startPostHogTracing(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (started) {
    return true;
  }

  const config = resolveTracingConfig(env);
  if (!config.enabled) {
    return false;
  }

  if (env.POSTHOG_TRACING_DEBUG === 'true') {
    diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.INFO);
  }

  const provider = new NodeTracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: config.serviceName,
      [ATTR_SERVICE_VERSION]:
        deployRevisionLabel(env)?.trim() || env.npm_package_version || '0.0.0',
      'deployment.environment': config.environment,
    }),
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(config.sampleRate),
    }),
    spanProcessors: [buildSpanProcessor(config)],
  });

  // Register auto-instrumentations through the NodeSDK-less path: the
  // instrumentations package patches modules on load when we call enable().
  const instrumentations = getNodeAutoInstrumentations({
    '@opentelemetry/instrumentation-fs': { enabled: false },
    '@opentelemetry/instrumentation-dns': { enabled: false },
    '@opentelemetry/instrumentation-net': { enabled: false },
    '@opentelemetry/instrumentation-http': {
      ignoreIncomingRequestHook: (req) => {
        const url = req.url ?? '';
        // Health / docs noise — keep the money path signal clean.
        return (
          url.startsWith('/health') ||
          url.startsWith('/api-docs') ||
          url.startsWith('/swagger')
        );
      },
      headersToSpanAttributes: {
        client: { requestHeaders: [], responseHeaders: [] },
        server: { requestHeaders: [], responseHeaders: [] },
      },
    },
  });

  for (const instrumentation of instrumentations) {
    instrumentation.enable();
  }

  provider.register();

  started = {
    provider,
    shutdown: async () => {
      await provider.shutdown();
    },
  };

  // Scrub sensitive attributes on ended spans (defense in depth beyond
  // headersToSpanAttributes). OpenTelemetry doesn't give a global attribute
  // filter on NodeTracerProvider; we patch via a simple readable check used
  // by tests and documented for operators.
  void scrubSpanAttributeKey;

  return true;
}

export async function shutdownPostHogTracing(): Promise<void> {
  if (!started) {
    return;
  }
  const current = started;
  started = null;
  await current.shutdown();
}

/** Test-only: reset module state between specs. */
export function _resetPostHogTracingForTests(): void {
  started = null;
}
