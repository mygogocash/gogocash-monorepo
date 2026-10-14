import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronJobEnabled } from 'src/common/legacy-cron-gate';

import { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';

@Injectable()
export class InvolveTrackingLivenessCron {
  private readonly logger = new Logger(InvolveTrackingLivenessCron.name);
  private drainInFlight?: Promise<void>;

  constructor(private readonly liveness: InvolveTrackingLivenessService) {}

  @Cron('*/15 * * * * *')
  async drainTrackingLivenessRuns(): Promise<void> {
    if (!isLegacyCronJobEnabled('tracking_liveness_drain')) return;
    if (this.drainInFlight) return;
    this.drainInFlight = this.liveness.drainNextRun().finally(() => {
      this.drainInFlight = undefined;
    });
    try {
      await this.drainInFlight;
    } catch (error) {
      this.logger.error(
        'Tracking liveness drain tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
