import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { SchedulerHeartbeatWatchdogService } from './scheduler-heartbeat-watchdog.service';

/**
 * Deliberately NOT gated by isLegacyCronEnabled() (exempted in
 * legacy-cron-gate.sweep as a liveness watchdog): its whole purpose is to run
 * on the services that do NOT own the crons — the CRON_ENABLED=false web
 * service is the one that must notice a dead worker, because the dead worker
 * cannot report itself. Running on the worker too is harmless: while the
 * worker is alive its own heartbeat is never stale, and the ops-alert
 * delivery ledger dedupes concurrent ticks across services and replicas.
 */
@Injectable()
export class SchedulerHeartbeatWatchdogCron {
  private readonly logger = new Logger(SchedulerHeartbeatWatchdogCron.name);

  constructor(private readonly watchdog: SchedulerHeartbeatWatchdogService) {}

  @Interval('scheduler-heartbeat-watchdog', 5 * 60_000)
  async run(): Promise<void> {
    // Kill switch (see knowledge/delivery/kill-switches.md): only the literal
    // string 'false' disables — the watchdog is the alarm on the money crons,
    // so it must not be silenceable by an env typo.
    if (process.env.SCHEDULER_WATCHDOG_ENABLED === 'false') return;
    try {
      await this.watchdog.checkAndAlert();
    } catch (error) {
      this.logger.error(
        'Scheduler heartbeat watchdog tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
