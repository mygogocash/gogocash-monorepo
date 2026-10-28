import { Injectable, Logger } from '@nestjs/common';
import { InflightRequests } from './inflight-requests';

// The drain runs first, before the destroy hooks. After it, the destroy hooks
// can take about 5 s: the GA4 flush has a 2 s send timeout, then PostHog's
// shutdown waits up to 3 s (analytics.service.ts:471 and :479). The HTTP close
// and the MongoDB close follow, and all of it has to fit inside Railway's
// drainingSeconds of 30 (apps/api/railway.json) before SIGKILL.
export const SHUTDOWN_DRAIN_TIMEOUT_MS = 20_000;

@Injectable()
export class GracefulDrainService {
  private readonly logger = new Logger(GracefulDrainService.name);

  constructor(private readonly inflight: InflightRequests) {}

  // Called from the HTTP adapter's beforeClose(), see draining-express-adapter.ts.
  async drain(): Promise<void> {
    const result = await this.inflight.drain(SHUTDOWN_DRAIN_TIMEOUT_MS);
    if (!result.drained) {
      this.logger.warn(
        `Shutdown: ${result.remaining} request(s) still running after ${SHUTDOWN_DRAIN_TIMEOUT_MS} ms; closing anyway`,
      );
    }
  }
}
