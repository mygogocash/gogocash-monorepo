import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

import { RewardedAdsService, describeError } from './rewarded-ads.service';

/**
 * How long one run may hold the in-flight guard. A healthy run takes seconds.
 * A read or write the database never answers would otherwise hold the guard,
 * and stop every later run, until the process restarts (#9046 review). When
 * the bound passes the guard is freed, so the next tick resumes from the
 * stored cursor. The stuck run, if it ever resumes, repeats only keyed
 * writes. Below the 10-minute tick, so the next tick is not skipped.
 */
export const SETTLEMENT_RUN_BOUND_MS = 5 * 60_000;

class SettlementRunTimedOut extends Error {
  constructor() {
    super('rewarded_ads_settlement_run_timed_out');
    this.name = 'SettlementRunTimedOut';
  }
}

/**
 * Every 10 minutes, finishes the rewarded-ad permits the SSV callback consumed
 * but may not have paid (C1; RewardedAdsService.settleUnsettledPermits).
 *
 * Ownership is the CRON_ENABLED gate, like its siblings, so one stack runs it.
 * A second run is harmless anyway: each write reuses the permit's own ledger
 * key and amount, and a settle mark keeps its first time. One run at a time in
 * this process: a tick that finds the last run still going skips, until the
 * run's bound passes.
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new SettlementRunTimedOut()),
        SETTLEMENT_RUN_BOUND_MS,
      );
    });
    this.runInFlight = Promise.race([
      this.ads.settleUnsettledPermits(),
      bound,
    ]).finally(() => {
      clearTimeout(timer);
      this.runInFlight = undefined;
    });
    try {
      await this.runInFlight;
    } catch (error) {
      this.logger.error(
        error instanceof SettlementRunTimedOut
          ? `rewarded_ads_settlement_run_timed_out bound_ms=${SETTLEMENT_RUN_BOUND_MS}`
          : `rewarded_ads_settlement_run_failed ${describeError(error)}`,
      );
    }
  }
}
