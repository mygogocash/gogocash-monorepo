/**
 * PostHog OTLP tracing bootstrap for the Nest API.
 *
 * Must be required/imported before Nest/Express load so HTTP auto-instrumentation
 * patches the right modules. Kill-switched via POSTHOG_TRACING_ENABLED=true.
 */

import {
  context,
  diag,
  DiagConsoleLogger,
  DiagLogLevel,
  propagation,
  trace,
} from '@opentelemetry/api';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  TracerProvider,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import { readTrustedDeploymentRevision } from '../customer-billing/revenuecat-deployment-environment';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { QueryRedactingSpanProcessor } from './tracing-query-redaction';
import { resolveTracingConfig, type TracingConfig } from './tracing.config';

type StartedTracing = {
  provider: TracerProvider;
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
  return new BatchSpanProcessor({ exporter });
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

  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: config.serviceName,
      [ATTR_SERVICE_VERSION]:
        readTrustedDeploymentRevision(env) ||
        env.npm_package_version ||
        '0.0.0',
      'deployment.environment': config.environment,
    }),
    sampler: new ParentBasedSampler({
      root: new TraceIdRatioBasedSampler(config.sampleRate),
    }),
    // Redaction first: postback shared secrets and the Messenger verify token
    // arrive as query parameters, and the exporter sends whatever the span
    // holds when it ends.
    spanProcessors: [
      new QueryRedactingSpanProcessor(),
      buildSpanProcessor(config),
    ],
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

  // SDK 3 removed NodeTracerProvider.register(). These three globals are what
  // that method used to install: the provider, an async context manager so
  // spans survive await, and W3C propagation for outbound calls.
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(
    new AsyncLocalStorageContextManager().enable(),
  );
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [
        new W3CTraceContextPropagator(),
        new W3CBaggagePropagator(),
      ],
    }),
  );

  started = {
    provider,
    shutdown: async () => {
      await provider.shutdown();
    },
  };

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
