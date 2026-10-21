import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from '../common/legacy-cron-gate';
import { OfferPendingReviewAlertService } from '../ops-alert/offer-pending-review-alert.service';
import { AffiliateProviderRegistry } from './affiliate-provider.registry';
import {
  syncEnabledAffiliateProviders,
  type AffiliateSyncReport,
} from './affiliate-sync.util';

/**
 * Opt-in switch for the daily catalogue run (#3112 S3). Fail-closed like
 * `MULTI_LINK_RATE_REFRESH_ENABLED`: only the literal `1` turns it on; unset,
 * `0`, `true` and `' 1 '` keep it off. Read on every tick.
 */
export const CATALOGUE_DAILY_RUN_ENABLED_ENV = 'CATALOGUE_DAILY_RUN_ENABLED';

export function isCatalogueDailyRunEnabled(
  raw: string | undefined = process.env[CATALOGUE_DAILY_RUN_ENABLED_ENV],
): boolean {
  return raw === '1';
}

/**
 * The run's time budget. A network not started within it is skipped and
 * picked up the next morning; the networks are synced one after another, so
 * the budget bounds the whole run apart from the network already running,
 * whose own page budget bounds it (Involve `OFFER_INDEX_MAX_PAGES`, Optimise
 * `OPTIMISE_CATALOG_MAX_PAGES`, AccessTrade `ACCESSTRADE_MAX_PAGES`).
 */
export const CATALOGUE_DAILY_RUN_BUDGET_MS = 60 * 60 * 1000;

/**
 * #3112 S3: "One daily 05:00 run for every programme and network: new
 * programmes, rates, pauses (pause-page check daily)" (owner decision,
 * 2 Oct 2026; A3 "refreshed every morning", A5 "once a day (05:00)").
 *
 * The same sync as the monthly cron (`offer/tasksService.ts`), through the
 * same seam: every enabled network, error-isolated, then one batched
 * "awaiting review" alert. So each morning brings in new programmes as Ready
 * for review (never live by themselves), refreshes every programme's rates,
 * hides what the partner dropped (behind the #3112 S1 short-list guard), runs
 * the Involve pause-page check, and the #3112 S2 auto-return.
 *
 * Changed from the monthly sync: each stored programme keeps its `max_cap`
 * (see `CatalogueSyncOptions.keepPayoutCap`), and the run has a time budget.
 * The monthly sync is unchanged and still runs.
 *
 * 05:00 Asia/Bangkok, PINNED (containers run UTC). Two gates: `CRON_ENABLED`
 * picks the owning stack (the worker) and `CATALOGUE_DAILY_RUN_ENABLED=1`
 * opts in (default off). Never throws.
 */
@Injectable()
export class CatalogueDailyRunCron {
  private readonly logger = new Logger(CatalogueDailyRunCron.name);

  constructor(
    private readonly registry: AffiliateProviderRegistry,
    private readonly pendingReviewAlerts: OfferPendingReviewAlertService,
  ) {}

  @Cron('0 0 5 * * *', { timeZone: 'Asia/Bangkok' })
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    await this.runOnce();
  }

  /** One run behind its own switch; the report, or null when it did not run. */
  async runOnce(): Promise<AffiliateSyncReport | null> {
    if (!isCatalogueDailyRunEnabled()) {
      this.logger.log(
        `Daily catalogue run skipped: ${CATALOGUE_DAILY_RUN_ENABLED_ENV} is not 1`,
      );
      return null;
    }
    const startedAt = Date.now();
    try {
      const report = await syncEnabledAffiliateProviders(
        this.registry,
        this.logger,
        this.pendingReviewAlerts,
        {
          keepPayoutCap: true,
          deadlineAt: startedAt + CATALOGUE_DAILY_RUN_BUDGET_MS,
        },
      );
      this.logger.log(
        `Daily catalogue run finished in ${Date.now() - startedAt} ms: ` +
          report.providers
            .map((p) =>
              p.status === 'upserted'
                ? `${p.source}=upserted:${p.upserted}`
                : p.status === 'skipped'
                  ? `${p.source}=skipped:${p.reason}`
                  : `${p.source}=failed`,
            )
            .join(' '),
      );
      return report;
    } catch (error) {
      this.logger.error(
        'Daily catalogue run tick failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }
}
