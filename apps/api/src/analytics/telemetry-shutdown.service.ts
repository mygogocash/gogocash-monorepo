import { Injectable, type OnApplicationShutdown } from '@nestjs/common';

import { shutdownPostHogLogging } from './logging';
import { shutdownPostHogTracing } from './tracing';

/**
 * Shuts the OTLP exporters down LAST, after the app has drained.
 *
 * The tracing preload (tracing.bootstrap.ts) used to self-register SIGTERM
 * handlers that tore the exporters down at the instant of the signal — racing
 * Nest's own shutdown. Every span and log emitted during the drain window
 * (PostHog flush, GA4 buffer flush, cron handlers finishing) was written to
 * already-shut-down exporters and dropped: exactly the telemetry needed to
 * diagnose a slow or cut-off drain.
 *
 * onApplicationShutdown is the LAST lifecycle hook Nest runs inside
 * app.close() — after every provider's onModuleDestroy (where the PostHog and
 * GA4 flushes live) — so exporters stay alive for the entire drain on both
 * entry points (dist/main and dist/worker) without either entry file wiring
 * anything.
 *
 * console, not Nest Logger: the Logger's OTLP dual-write transport is exactly
 * what is being shut down here.
 */
@Injectable()
export class TelemetryShutdownService implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    try {
      await shutdownPostHogTracing();
    } catch (error: unknown) {
      console.warn(
        `[PostHogTracing] shutdown failed: ${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
    try {
      await shutdownPostHogLogging();
    } catch (error: unknown) {
      console.warn(
        `[PostHogLogs] shutdown failed: ${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
    console.log('[Telemetry] OTLP exporters shut down after app drain');
  }
}
