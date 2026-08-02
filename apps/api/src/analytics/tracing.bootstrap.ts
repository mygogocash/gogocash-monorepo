/**
 * Side-effect entry for Node `-r` / Dockerfile CMD preload.
 * Loads before Nest so HTTP auto-instrumentation patches correctly.
 * Uses console (not Nest Logger) so preload does not import Nest early.
 *
 * Also starts PostHog Logs (OTLP) when POSTHOG_LOGS_ENABLED=true.
 */
import { shutdownPostHogLogging, startPostHogLogging } from './logging';
import { shutdownPostHogTracing, startPostHogTracing } from './tracing';

const tracingEnabled = startPostHogTracing();
if (tracingEnabled) {
  console.log('[PostHogTracing] OTLP tracing enabled');
} else {
  console.log(
    '[PostHogTracing] OTLP tracing disabled (POSTHOG_TRACING_ENABLED must be "true" and POSTHOG_KEY set)',
  );
}

const logsEnabled = startPostHogLogging();
if (logsEnabled) {
  console.log('[PostHogLogs] OTLP logs enabled');
} else {
  console.log(
    '[PostHogLogs] OTLP logs disabled (POSTHOG_LOGS_ENABLED must be "true" and POSTHOG_KEY set)',
  );
}

const onShutdown = () => {
  void shutdownPostHogTracing().catch((error: unknown) => {
    console.warn(
      `[PostHogTracing] shutdown failed: ${
        error instanceof Error ? error.message : 'unknown'
      }`,
    );
  });
  void shutdownPostHogLogging().catch((error: unknown) => {
    console.warn(
      `[PostHogLogs] shutdown failed: ${
        error instanceof Error ? error.message : 'unknown'
      }`,
    );
  });
};

process.once('SIGTERM', onShutdown);
process.once('SIGINT', onShutdown);
