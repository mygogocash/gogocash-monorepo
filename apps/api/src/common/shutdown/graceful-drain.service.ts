import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { InflightRequests } from './inflight-requests';

// Railway's drainingSeconds is 30 (apps/api/railway.json). Waiting at most 25 s
// leaves time for the remaining shutdown hooks before SIGKILL.
export const SHUTDOWN_DRAIN_TIMEOUT_MS = 25_000;

// Runs after the onModuleDestroy hooks and before the HTTP server and MongoDB
// close, so a handler still running finishes against an open database (#4193).
@Injectable()
export class GracefulDrainService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(GracefulDrainService.name);

  constructor(private readonly inflight: InflightRequests) {}

  async beforeApplicationShutdown(_signal?: string): Promise<void> {
    const result = await this.inflight.drain(SHUTDOWN_DRAIN_TIMEOUT_MS);
    if (!result.drained) {
      this.logger.warn(
        `Shutdown: ${result.remaining} request(s) still running after ${SHUTDOWN_DRAIN_TIMEOUT_MS} ms; closing anyway`,
      );
    }
  }
}
