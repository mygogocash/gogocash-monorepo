import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { DatabaseStatusService } from './database-status.service';

/**
 * The five-minute look that feeds the storage and scheduler-lock alerts
 * (#6431, part B).
 *
 * Deliberately NOT gated by isLegacyCronEnabled() (exempted in
 * legacy-cron-gate.sweep as a liveness watchdog), for the same reason as the
 * scheduler heartbeat watchdog: it has to run on the services that do NOT own
 * the crons. The API containers run with CRON_ENABLED=false and never hold the
 * lock, so they are the ones that can notice a lock that ran out. Running it on
 * the worker too is harmless: each process feeds its own monitor, and the
 * ops-alert delivery ledger lets one email per alert and state through in each
 * ten-minute window.
 */
@Injectable()
export class DatabaseStatusCron {
  private readonly logger = new Logger(DatabaseStatusCron.name);

  constructor(private readonly status: DatabaseStatusService) {}

  @Interval('database-status-check', 5 * 60_000)
  async run(): Promise<void> {
    // Kill switch (see knowledge/delivery/kill-switches.md): only the literal
    // string 'false' disables, so a typo cannot silence an alarm.
    if (process.env.DATABASE_STATUS_CHECK_ENABLED === 'false') return;
    try {
      await this.status.checkAndFeed();
    } catch (error) {
      this.logger.error(
        'Database status check failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
