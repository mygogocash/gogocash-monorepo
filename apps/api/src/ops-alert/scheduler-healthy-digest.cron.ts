import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { SchedulerHealthyDigestService } from './scheduler-healthy-digest.service';

/**
 * 06:00 Asia/Bangkok, once a day, alongside the on-hold conversion digest.
 *
 * Deliberately NOT gated by the legacy-cron gate, for the same reason the
 * heartbeat watchdog is exempt and then some: this note's PURPOSE is to keep
 * arriving from a service that does NOT own the crons, so that its silence
 * means the owner is gone. Gating it here would make it die with the very
 * machine whose health it reports — a dead man's switch wired to the dead man.
 *
 * The timezone is PINNED. Our containers run UTC, so a bare '0 0 6 * * *' would
 * deliver the morning note at one in the afternoon Bangkok time: a failure no
 * test catches, because it still fires exactly once a day.
 *
 * Running on several services is harmless — the occurrence id is the Bangkok
 * date, so the ops-alert delivery ledger collapses the replicas into one email.
 */
@Injectable()
export class SchedulerHealthyDigestCron {
  private readonly logger = new Logger(SchedulerHealthyDigestCron.name);

  constructor(private readonly digest: SchedulerHealthyDigestService) {}

  @Cron('0 0 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    // Same kill switch as the watchdog: this is the other half of the scheduler
    // alarm, so only the literal string 'false' silences it.
    if (process.env.SCHEDULER_WATCHDOG_ENABLED === 'false') return;
    try {
      const result = await this.digest.sendIfHealthy();
      this.logger.log(`Scheduler healthy digest: ${result}`);
    } catch (error) {
      this.logger.error(
        'Scheduler healthy digest cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
