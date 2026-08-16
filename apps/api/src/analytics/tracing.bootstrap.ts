/**
 * Side-effect entry for Node `-r` / Dockerfile CMD preload.
 * Loads before Nest so HTTP auto-instrumentation patches correctly.
 * Uses console (not Nest Logger) so preload does not import Nest early.
 *
 * Also starts PostHog Logs (OTLP) when POSTHOG_LOGS_ENABLED=true.
 */
import { startPostHogLogging } from './logging';
import { startPostHogTracing } from './tracing';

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

// Deliberately NO signal handlers here. The preload used to register
// process.once(SIGTERM/SIGINT) handlers that shut the exporters down at the
// instant of the signal, racing Nest's enableShutdownHooks drain and dropping
// every span/log emitted while the app closed. Exporter shutdown now runs
// AFTER app.close() via TelemetryShutdownService.onApplicationShutdown
// (analytics/telemetry-shutdown.service.ts) — the last lifecycle hook on both
// entry points. A SIGTERM before Nest wires its hooks terminates the process
// with nothing valuable buffered, which is acceptable.
