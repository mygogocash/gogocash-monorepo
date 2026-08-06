import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';

/**
 * Every 10 minutes, offset off the minute boundary so it does not contend with
 * the other in-process jobs that run on the hour.
 *
 * Safe on multiple instances without a lock: concurrent ticks produce the same
 * id set, so the content-addressed occurrenceId makes all but the first dispatch
 * `skipped_duplicate`, and the stamp write is idempotent.
 */
@Injectable()
export class StuckMintReservationCron {
  private readonly logger = new Logger(StuckMintReservationCron.name);

  constructor(private readonly alerts: StuckMintReservationAlertService) {}

  @Cron('30 */10 * * * *')
  async run(): Promise<void> {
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
