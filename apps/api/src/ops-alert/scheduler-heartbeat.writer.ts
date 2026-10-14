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

import { isLegacyCronJobEnabled } from '../common/legacy-cron-gate';
import {
  resolveSchedulerOwnerName,
  type SchedulerOwnerSource,
} from '../common/platform-identity';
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
 * Gated by the legacy-cron gate (job id `scheduler_heartbeat`, which
 * LEGACY_CRON_DISABLED_JOBS may not name) — the heartbeat MEANS "a legacy-cron
 * owner is alive here", so it must beat exactly where the crons run. The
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
   * Document key: the owner name (common/platform-identity.ts), which is
   * SCHEDULER_OWNER_NAME on any host, else the Railway-injected
   * RAILWAY_SERVICE_NAME (migration program P1 step 2). Only a deliberate
   * name qualifies: a hostname fallback would mint one document per
   * laptop/container, so a dev running with CRON_ENABLED=true against a shared
   * Mongo (or a platform where container hostnames churn per deploy) would
   * read as a second live owner and false-page ops. No name, or an invalid
   * SCHEDULER_OWNER_NAME, means no beat (hostname() is logged for the warning
   * only), and the watchdog reports the silence.
   */
  private readonly owner = resolveSchedulerOwnerName();
  readonly serviceName = this.owner.name;
  private readonly ownerSource: SchedulerOwnerSource = this.owner.source;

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
    if (!isLegacyCronJobEnabled('scheduler_heartbeat')) return;
    if (!this.serviceName) {
      if (!this.warnedNoServiceName) {
        this.warnedNoServiceName = true;
        this.logger.warn(
          this.ownerSource === 'invalid'
            ? `SCHEDULER_OWNER_NAME is not a 1-128 character [A-Za-z0-9._-] token (host ${hostname()}); ` +
                'not writing the scheduler heartbeat.'
            : `SCHEDULER_OWNER_NAME and RAILWAY_SERVICE_NAME are unset (host ${hostname()}); ` +
                'not writing the scheduler heartbeat.',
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
