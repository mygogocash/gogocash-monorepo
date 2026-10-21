import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { ScheduledFlowHealthService } from 'src/ops-alert/scheduled-flow-health.service';
import { JobService } from './cronjob/job.service';
import type { PartnerRereadPartner } from './cronjob/partner-reread-health';
import { PartnerRereadHealthService } from './cronjob/partner-reread-health.service';
import { WithdrawService } from './withdraw.service';

/**
 * #3110: the owner's status rule for the nightly re-read (Confirmed for 30
 * days, Rejected for 90, open-claim months). Off unless exactly `1`, like
 * every new schedule on the cron owner: unset keeps the #3098 rule.
 */
function isRereadByStatusEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.PARTNER_REREAD_BY_STATUS_ENABLED === '1';
}

/**
 * #3110: the nightly Optimise / AccessTrade re-read. Off unless exactly `1`;
 * each network also needs its own ingestion switch on this stack.
 */
function isRereadOtherNetworksEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.PARTNER_REREAD_OTHER_NETWORKS_ENABLED === '1';
}

/**
 * What one partner's run did, for its health record. `failed` marks a run
 * that went wrong without a month to name (a month lookup failed).
 */
type RereadRunSummary = {
  ingested: number;
  failedMonths: string[];
  failed?: boolean;
};

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);
  private rankPayoutRun?: Promise<void>;
  constructor(
    private readonly jobService: JobService,
    private readonly withdrawService: WithdrawService,
    /**
     * Writes whether these flows actually worked, for the daily operations
     * note. @Optional() so the many places that construct this service in
     * tests need no new wiring; a missing recorder means the job runs exactly
     * as before, unreported.
     */
    @Optional()
    private readonly flowHealth?: ScheduledFlowHealthService,
    /**
     * #3110: counts failed and empty partner re-reads and emails ops past
     * the owner's thresholds. @Optional() for the same reason as above.
     */
    @Optional()
    private readonly partnerHealth?: PartnerRereadHealthService,
  ) {}

  /** Run `work`, recording the outcome when a recorder is wired. */
  private async tracked<T>(
    flow: 'purchase_pull' | 'monthly_ranking_payout',
    work: () => Promise<T>,
  ): Promise<T> {
    return this.flowHealth ? this.flowHealth.record(flow, work) : work();
  }

  /**
   * #3110: record one partner run's health, once per run. Returns whether
   * the run failed: any failed month, or a failure with no month to name.
   */
  private async recordReread(
    partner: PartnerRereadPartner,
    summary: RereadRunSummary,
  ): Promise<boolean> {
    const failed = summary.failed === true || summary.failedMonths.length > 0;
    await this.partnerHealth?.recordRun(
      partner,
      failed
        ? { kind: 'failed', failedMonths: summary.failedMonths }
        : { kind: 'ok', ingested: summary.ingested },
    );
    return failed;
  }

  /**
   * #3110: run one partner's re-read and record its health. A run that
   * throws is recorded as failed and the error goes on; otherwise its summary
   * decides, and the caller turns a failed run into a failed flow once every
   * partner has had its turn.
   */
  private async rereadWithHealth<T>(
    partner: PartnerRereadPartner,
    work: () => Promise<T>,
    summarize: (result: T) => RereadRunSummary,
  ): Promise<{ result: T; failed: boolean; failedMonths: string[] }> {
    let result: T;
    try {
      result = await work();
    } catch (err) {
      await this.recordReread(partner, {
        ingested: 0,
        failedMonths: [],
        failed: true,
      });
      throw err;
    }
    const summary = summarize(result);
    const failed = await this.recordReread(partner, summary);
    return { result, failed, failedMonths: summary.failedMonths };
  }

  // @Cron(CronExpression.EVERY_MINUTE)
  @Cron(CronExpression.EVERY_12_HOURS)
  async handleCron() {
    if (!isLegacyCronEnabled()) return;
    this.logger.debug('Called when the current time is every 12 hours');
    await this.tracked('purchase_pull', async () => {
      const { result } = await this.rereadWithHealth(
        'involve',
        () => this.jobService.syncConversion(),
        (run) => ({ ingested: run?.ingested ?? 0, failedMonths: [] }),
      );
      return result;
    });
  }

  /**
   * Daily reconciliation backstop for Involve historical conversion cohorts
   * (#2092, #3098, #3110).
   *
   * Always re-pulls the last 4 calendar months. Also re-pulls older months
   * that still have Pending Involve rows: Pending is re-read until final,
   * however old; Confirmed/Rejected older than 4 months are not. The per-run
   * limits live in `INVOLVE_RECONCILIATION_BOUNDS`.
   *
   * #3110: with PARTNER_REREAD_BY_STATUS_ENABLED=1 older months also come
   * from the status rule (Confirmed 30 days, Rejected 90 days, open claims);
   * with PARTNER_REREAD_OTHER_NETWORKS_ENABLED=1 Optimise and AccessTrade are
   * re-read too. A failed month, or a failed month lookup, is a failed run:
   * the partner's health records it (ops are emailed after 2 in a row) and
   * the purchase_pull flow is marked failed once every partner has run.
   */
  @Cron('0 30 3 * * *', { timeZone: 'Asia/Bangkok' })
  async handleHistoricalReconciliation() {
    if (!isLegacyCronEnabled()) return;
    if (process.env.INVOLVE_RECONCILIATION_ENABLED === 'false') return;
    this.logger.debug('Running daily partner conversion re-read');
    await this.tracked('purchase_pull', () => this.rereadPartners());
  }

  private async rereadPartners(): Promise<void> {
    const failures: string[] = [];
    const involve = await this.rereadWithHealth(
      'involve',
      () =>
        this.jobService.reconcileInvolveHistoricalCohorts({
          monthsBack: 4,
          includeAllPending: true,
          ...(isRereadByStatusEnabled() ? { includeByStatus: true } : {}),
        }),
      (run) => ({
        ingested: run?.totalIngested ?? 0,
        failedMonths: run?.failedCohorts ?? [],
        // Every chosen month may have worked, but a failed month lookup means
        // some months may be missing from this run.
        failed: run?.discoveryFailed === true,
      }),
    );
    if (involve.failed) {
      failures.push(
        `involve (${involve.failedMonths.join(', ') || 'month lookup'})`,
      );
    }

    if (isRereadOtherNetworksEnabled()) {
      const networks = await this.jobService.reconcileOtherNetworkCohorts();
      for (const network of networks) {
        if (!network.ran) continue;
        const failed = await this.recordReread(network.network, {
          ingested: network.ingested,
          failedMonths: network.failedMonths,
        });
        if (failed) {
          failures.push(
            `${network.network} (${network.failedMonths.join(', ')})`,
          );
        }
      }
    }

    if (failures.length > 0) {
      throw new Error(`Partner re-read failed for ${failures.join('; ')}`);
    }
  }

  /*
    Pay any quest whose prize is due.

    This ran at 00:01 on the 7th of each month, which matched a calendar-month
    GoGoQuest by coincidence: end of the month plus the seven days the points
    need to finish arriving IS the 7th. It could not honour a quest that ends
    mid-month, and the operator's "N days after the end" setting could
    therefore only ever withhold a payment past the 7th, never land on the day
    they chose (founder call 2026-09-02).

    Daily at 00:01 is the smallest cadence that lets that setting mean what it
    says. A quest is still paid at most once — `legacy_rank_payout_completed_at`
    and the per-quest, per-rank, per-user payout keys carry that — and paying
    nothing is the normal outcome of a run.
  */
  @Cron('0 1 0 * * *')
  async addConversionReward() {
    if (!isLegacyCronEnabled()) return;
    this.logger.debug('Called when the current time is 1:00 AM, daily');
    if (!this.rankPayoutRun) {
      const work = Promise.resolve().then(async () => {
        /*
          Pay every quest that is due, not one.

          The payer works on a single named quest — that is what keeps its
          winner list, checksum and payout keys per quest — so a run with two
          due quests has to ask twice. Before sponsor quests only one quest
          could ever be due, and asking once was the same thing.

          Bounded so a payer that somehow keeps reporting success cannot spin:
          the number of quests that close in a day is one, and the bound is
          three orders of magnitude above that.
        */
        for (let paid = 0; paid < 25; paid += 1) {
          const morePaid = await this.tracked('monthly_ranking_payout', () =>
            this.withdrawService.adminAddRewardConversionForQuest(),
          );
          if (!morePaid) return;
        }
        this.logger.warn(
          'Rank payout stopped at its per-run bound with quests still reporting due',
        );
      });
      const tracked = work.finally(() => {
        if (this.rankPayoutRun === tracked) this.rankPayoutRun = undefined;
      });
      this.rankPayoutRun = tracked;
    }
    const configured = Number(
      process.env.LEGACY_REWARD_CRON_TIMEOUT_MS ?? 300_000,
    );
    const timeoutMs = Number.isFinite(configured)
      ? Math.min(Math.max(configured, 1_000), 900_000)
      : 300_000;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.rankPayoutRun,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('Legacy rank payout cron timed out')),
            timeoutMs,
          );
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
