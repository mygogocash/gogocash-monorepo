/**
 * The bridge's dead-man heartbeat (plan §7.5): a POST to
 * SYNC_BRIDGE_DEADMAN_URL, whose provider pages when the pings stop.
 *
 * The caller decides when the bridge is healthy: it beats only after a
 * committed group or an idle and healthy batch, only while it is caught up
 * to Mongo's operationTime (./lag.ts), and never after a halt, so a halted,
 * stalled, killed or lagging bridge goes silent and the provider's own
 * timeout pages. This module only limits the rate:
 *
 * - beat() sends at most one ping per minIntervalMs (counted from the start
 *   of the previous ping, whether it succeeded or not) and never starts one
 *   while another is in flight;
 * - stop() is permanent: it aborts the in-flight ping and turns every later
 *   beat() into a no-op;
 * - neither ever throws, and a failed ping is reported as one value-free line.
 */
import { postToCredentialUrl, type CredentialUrl } from "./credential-url.ts";
import type { Heartbeat, Report } from "./types.ts";

const DEFAULT_MIN_INTERVAL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 5_000;

export function createDeadman(options: {
  readonly url: CredentialUrl;
  readonly fetch: typeof fetch;
  /** Milliseconds on a clock that only moves forward; it measures the interval. */
  readonly now: () => number;
  readonly minIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly report: Report;
}): Heartbeat {
  const { url, fetch, now, report } = options;
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let stopped = false;
  let inFlight: AbortController | null = null;
  let lastPingAt: number | null = null;

  const safeReport = (line: string): void => {
    try {
      report(line);
    } catch {
      // A broken reporter must not turn a heartbeat into a crash.
    }
  };

  return {
    beat(): void {
      try {
        if (stopped || inFlight !== null) return;
        const at = now();
        if (!Number.isFinite(at)) {
          safeReport("dead-man ping skipped: the clock is not a finite number");
          return;
        }
        if (lastPingAt !== null && at - lastPingAt < minIntervalMs) return;
        lastPingAt = at;

        const controller = new AbortController();
        inFlight = controller;
        void postToCredentialUrl(url, {}, { fetch, timeoutMs, signal: controller.signal }).then((result) => {
          if (inFlight === controller) inFlight = null;
          // An abort by stop() is the intended end, not a failure.
          if (!result.ok && !stopped) safeReport(`dead-man ping failed: ${result.code}`);
        });
      } catch {
        // now() threw: no ping, and the provider's timeout pages if it persists.
        safeReport("dead-man ping skipped: the clock failed");
      }
    },
    stop(): void {
      stopped = true;
      const controller = inFlight;
      inFlight = null;
      try {
        controller?.abort();
      } catch {
        // An abort listener that throws is not the heartbeat's concern.
      }
    },
  };
}
