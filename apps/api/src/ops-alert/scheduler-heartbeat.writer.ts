import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'crypto';
import { hostname } from 'os';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { isDuplicateKeyError } from './ops-alert.service';
import { SchedulerHeartbeat } from './schemas/scheduler-heartbeat.schema';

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
@Injectable()
export class SchedulerHeartbeatWriter implements OnApplicationBootstrap {
  private readonly logger = new Logger(SchedulerHeartbeatWriter.name);
  /** Per-process boot identity, surfaced in alert bodies for correlation. */
  readonly ownerToken = randomUUID();
  private readonly bootAt = new Date();
  /**
   * Document key. ONLY a Railway-injected service name qualifies: a hostname
   * fallback would mint one document per laptop/container, so a dev running
   * with CRON_ENABLED=true against a shared Mongo (or a platform without the
   * env var, where container hostnames churn per deploy) would read as a
   * second live owner and false-page ops. No name → no beat (hostname() is
   * logged for the warning only).
   */
  readonly serviceName = process.env.RAILWAY_SERVICE_NAME?.trim() || '';

  constructor(
    @InjectModel(SchedulerHeartbeat.name)
    private readonly heartbeatModel: Model<SchedulerHeartbeat>,
  ) {}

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
          `RAILWAY_SERVICE_NAME is unset (host ${hostname()}); not writing ` +
            'the scheduler heartbeat. Liveness attestation is Railway-only.',
        );
      }
      return;
    }
    await this.beat();
  }
  private warnedNoServiceName = false;

  async beat(now: Date = new Date()): Promise<void> {
    try {
      await this.heartbeatModel.updateOne(
        { _id: this.serviceName },
        {
          $set: {
            owner_token: this.ownerToken,
            beat_at: now,
            boot_at: this.bootAt,
          },
        },
        { upsert: true },
      );
    } catch (err) {
      // Upsert-by-_id can 11000 on the very first concurrent insert (two
      // replicas of one service racing); the winner's document is ours too —
      // the next beat updates it.
      if (!isDuplicateKeyError(err)) {
        this.logger.warn(
          `Scheduler heartbeat write failed: ${
            err instanceof Error ? err.name : 'unknown error'
          }`,
        );
      }
    }
  }
}
