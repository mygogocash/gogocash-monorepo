import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { ExternalHeartbeatService } from './external-heartbeat.service';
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
 *
 * After a note genuinely goes out, this also pings an outside monitor. That is
 * the half of the switch our own machines cannot provide: a person noticing an
 * email that did not arrive is a weak alarm, and no alarm at all is what we get
 * if the machine dies overnight. The monitor lives elsewhere and shouts on
 * silence.
 */
@Injectable()
export class SchedulerHealthyDigestCron {
  private readonly logger = new Logger(SchedulerHealthyDigestCron.name);

  constructor(
    private readonly digest: SchedulerHealthyDigestService,
    private readonly heartbeat: ExternalHeartbeatService,
  ) {}

  @Cron('0 0 6 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    // Same kill switch as the watchdog: this is the other half of the scheduler
    // alarm, so only the literal string 'false' silences it.
    if (process.env.SCHEDULER_WATCHDOG_ENABLED === 'false') return;
    try {
      const result = await this.digest.sendIfHealthy();
      this.logger.log(`Scheduler healthy digest: ${result}`);

      // Only on a real send. The ping asserts "the operator has today's note",
      // so pinging on `not_healthy` — when the note is deliberately withheld —
      // would tell the monitor everything is fine on exactly the mornings
      // nothing arrived.
      if (result === 'sent') {
        const ping = await this.heartbeat.ping();
        this.logger.log(`External heartbeat: ${ping}`);
      }
    } catch (error) {
      this.logger.error(
        'Scheduler healthy digest cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
