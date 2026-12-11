import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

import { RewardedAdsService, describeError } from './rewarded-ads.service';

/**
 * Every 10 minutes, finishes the rewarded-ad permits the SSV callback consumed
 * but may not have paid (C1; RewardedAdsService.settleUnsettledPermits).
 *
 * Ownership is the CRON_ENABLED gate, like its siblings, so one stack runs it.
 * A second run is harmless anyway: each write reuses the permit's own ledger
 * key and amount, and a settle mark keeps its first time. One run at a time in
 * this process: a tick that finds the last run still going skips.
 */
@Injectable()
export class RewardedAdsSettlementCron {
  private readonly logger = new Logger(RewardedAdsSettlementCron.name);
  private runInFlight?: Promise<unknown>;

  constructor(private readonly ads: RewardedAdsService) {}

  @Cron('25 */10 * * * *')
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (this.runInFlight) return;
    this.runInFlight = this.ads.settleUnsettledPermits().finally(() => {
      this.runInFlight = undefined;
    });
    try {
      await this.runInFlight;
    } catch (error) {
      this.logger.error(
        `rewarded_ads_settlement_run_failed ${describeError(error)}`,
      );
    }
  }
}
