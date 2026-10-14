import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { isLegacyCronJobEnabled } from 'src/common/legacy-cron-gate';
import { ScheduledFlowHealthService } from 'src/ops-alert/scheduled-flow-health.service';
import { JobService } from './cronjob/job.service';
import { WithdrawService } from './withdraw.service';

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
  ) {}

  /** Run `work`, recording the outcome when a recorder is wired. */
  private async tracked<T>(
    flow: 'purchase_pull' | 'monthly_ranking_payout',
    work: () => Promise<T>,
  ): Promise<T> {
    return this.flowHealth ? this.flowHealth.record(flow, work) : work();
  }

  // @Cron(CronExpression.EVERY_MINUTE)
  @Cron(CronExpression.EVERY_12_HOURS)
  async handleCron() {
    if (!isLegacyCronJobEnabled('purchase_pull')) return;
    this.logger.debug('Called when the current time is every 12 hours');
    await this.tracked('purchase_pull', () => this.jobService.syncConversion());
  }

  /**
   * Daily reconciliation backstop for partner conversion cohorts
   * (#2092, #3098, #3110 / #3127 C2).
   *
   * Re-read by status: Pending always; Confirmed (approved/paid) for 30 days;
   * Rejected for 90 days; whole purchase months back to the oldest open order
   * or open claim. Optimise / AccessTrade use the same window when their
   * ENABLE_* flags are on. A failed month fails the run; partner health alerts
   * fire after 2 failed runs or 24 h of 0 rows.
   */
  @Cron('0 30 3 * * *', { timeZone: 'Asia/Bangkok' })
  async handleHistoricalReconciliation() {
    if (!isLegacyCronJobEnabled('purchase_reconciliation')) return;
    if (process.env.INVOLVE_RECONCILIATION_ENABLED === 'false') return;
    this.logger.debug('Running daily Involve conversion reconciliation sweep');
    await this.tracked('purchase_pull', () =>
      this.jobService.reconcileInvolveHistoricalCohorts({
        includeByStatus: true,
        includeOtherNetworks: true,
      }),
    );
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
    if (!isLegacyCronJobEnabled('monthly_ranking_payout')) return;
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
