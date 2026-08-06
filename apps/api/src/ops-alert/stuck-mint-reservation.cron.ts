import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';

/**
 * Every 10 minutes, offset off the minute boundary so it does not contend with
 * the other in-process jobs that run on the hour.
 *
 * Ownership decided by CRON_ENABLED gate: the stack with CRON_ENABLED=false
 * skips this, keeping the sweep single-owned. The content-addressed occurrenceId
 * provides a second line of defence: concurrent ticks produce the same id set,
 * so all but the first dispatch is `skipped_duplicate` and the stamp write is
 * idempotent.
 */
@Injectable()
export class StuckMintReservationCron {
  private readonly logger = new Logger(StuckMintReservationCron.name);

  constructor(private readonly alerts: StuckMintReservationAlertService) {}

  @Cron('30 */10 * * * *')
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    try {
      const result = await this.alerts.sweepAndAlert();
      if (result.alerted > 0) {
        this.logger.log(
          `Stuck-reservation sweep: ${result.alerted} announced (${result.status}).`,
        );
      }
    } catch (error) {
      this.logger.error(
        'Stuck-reservation cron tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
