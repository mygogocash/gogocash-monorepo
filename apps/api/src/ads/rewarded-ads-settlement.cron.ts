import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

import { RewardedAdsService, describeError } from './rewarded-ads.service';

/**
 * How long one run may hold the in-flight guard. A healthy run takes seconds.
 * A read or write the database never answers would otherwise hold the guard,
 * and stop every later run, until the process restarts (#9046 review). When
 * the bound passes, the run is told to stop and the guard is freed. The run
 * given up on stops before its next page read or permit, and keeps the
 * walk's place after the last permit it tried unless the next tick's run has
 * started by then; the next tick resumes from that place. A write already
 * under way may still finish, under its permit's own key, so it never pays
 * twice. Below the 10-minute tick, so the next tick is not skipped.
 */
export const SETTLEMENT_RUN_BOUND_MS = 5 * 60_000;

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
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<'timed_out'>((resolve) => {
      timer = setTimeout(() => {
        stop.abort();
        resolve('timed_out');
      }, SETTLEMENT_RUN_BOUND_MS);
    });
    const outcome = Promise.race([
      this.ads.settleUnsettledPermits(new Date(), { signal: stop.signal }),
      bound,
    ]).finally(() => {
      clearTimeout(timer);
      this.runInFlight = undefined;
    });
    this.runInFlight = outcome;
    try {
      if ((await outcome) === 'timed_out') {
        this.logger.error(
          `rewarded_ads_settlement_run_timed_out bound_ms=${SETTLEMENT_RUN_BOUND_MS}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `rewarded_ads_settlement_run_failed ${describeError(error)}`,
      );
    }
  }
}
