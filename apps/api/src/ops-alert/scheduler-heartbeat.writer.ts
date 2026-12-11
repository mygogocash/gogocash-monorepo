import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'crypto';
import { hostname } from 'os';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { SchedulerHealthPort } from './scheduler-health.port';

/**
 * Drawn when this file is first loaded, before Nest constructs anything.
 * The scheduler lock draws its own UUID in its constructor, and the recorded
 * boot is the first UUID. One token per process: the module has one writer.
 */
const processOwnerToken = randomUUID();

/** Beat cadence. The watchdog tolerates many missed beats before alerting. */
export const SCHEDULER_HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Writes this service's legacy-cron liveness attestation: one unconditional
 * upsert per beat onto the document keyed by this service's name. All
 * conflict/staleness judgment lives in the watchdog
 * (scheduler-heartbeat-watchdog.service.ts), which infers it from beat
 * recency across documents — the writer deliberately has no read path, so a
 * restart (same service name, new owner_token) can never masquerade as a
 * second owner.
 *
 * Gated by isLegacyCronEnabled() — the heartbeat MEANS "a legacy-cron owner
 * is alive here", so it must beat exactly where the crons run. The
 * CRON_ENABLED=false web service never writes; it only watches.
 *
 * Never throws: a Mongo hiccup must not surface as an unhandled rejection
 * from a timer. A missed beat is exactly what the watchdog exists to notice.
 */
/**
 * Resolve the platform-attested service identity for the heartbeat document
 * key (`_id`). Accepts either Railway's `RAILWAY_SERVICE_NAME` or Cloudflare
 * Containers' `CLOUDFLARE_SERVICE_NAME` strictly when Cloudflare's runtime has
 * injected `CLOUDFLARE_APPLICATION_ID`. Laptops and unnamed containers return
 * `''` so they never pollute the shared heartbeat table.
 */
function resolveSchedulerServiceName(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const railway = env.RAILWAY_SERVICE_NAME?.trim();
  if (railway) return railway;
  if (env.CLOUDFLARE_APPLICATION_ID?.trim()) {
    return env.CLOUDFLARE_SERVICE_NAME?.trim() || '';
  }
  return '';
}

@Injectable()
export class SchedulerHeartbeatWriter implements OnApplicationBootstrap {
  private readonly logger = new Logger(SchedulerHeartbeatWriter.name);
  /** Per-process boot identity, surfaced in alert bodies for correlation. */
  readonly ownerToken = processOwnerToken;
  private readonly bootAt = new Date();
  /** Platform-attested service name (Railway or Cloudflare Containers). */
  readonly serviceName = resolveSchedulerServiceName();

  constructor(private readonly health: SchedulerHealthPort) {}

  /** Close the boot-to-first-interval gap so a fast crash loop still beats. */
  onApplicationBootstrap(): void {
    void this.scheduledBeat();
  }

  @Interval('scheduler-heartbeat', SCHEDULER_HEARTBEAT_INTERVAL_MS)
  async scheduledBeat(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!this.serviceName) {
      if (!this.warnedNoServiceName) {
        this.warnedNoServiceName = true;
        this.logger.warn(
          `No attested platform service name (host ${hostname()}); not writing ` +
            'the scheduler heartbeat. Liveness attestation requires Railway or Cloudflare Containers.',
        );
      }
      return;
    }
    await this.beat();
  }
  private warnedNoServiceName = false;

  async beat(now: Date = new Date()): Promise<void> {
    try {
      // A duplicate first insert is 'duplicate' and is not a failure: the
      // other replica wrote this service's row, and the next beat updates it.
      await this.health.recordBeat({
        _id: this.serviceName,
        owner_token: this.ownerToken,
        beat_at: now,
        boot_at: this.bootAt,
      });
    } catch (err) {
      this.logger.warn(
        `Scheduler heartbeat write failed: ${
          err instanceof Error ? err.name : 'unknown error'
        }`,
      );
    }
  }
}
