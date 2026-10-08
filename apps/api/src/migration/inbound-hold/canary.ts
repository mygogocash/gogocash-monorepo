import type { HoldCanary } from '../cutover/precheck';
import type { InboundHold } from './hold';

/**
 * Hold canary for the T-15 precheck (plan §9.4). Probes one synthetic capture
 * through the hold. When the hold is off, reports status 0 so the precheck
 * can treat it as not ready; when on, expects 200.
 */
export function inboundHoldCanary(
  hold: InboundHold,
  options: {
    readonly enabled: boolean;
    readonly routeKey?: string;
    readonly method?: string;
    readonly path?: string;
  },
): HoldCanary {
  const method = options.method ?? 'GET';
  const path = options.path ?? '/involve/postback';
  return {
    async probe() {
      if (!options.enabled) return { status: 0 };
      const result = await hold.capture({
        method,
        path,
        // Value-free canary body: fixed bytes, no provider secrets.
        rawBody: Buffer.from('gogocash-hold-canary/v1', 'utf8'),
      });
      return { status: result.held ? result.status : 0 };
    },
  };
}
