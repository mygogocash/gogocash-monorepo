import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import {
  WriteFenceLostError,
  captureSchedulerFence,
  runWithWriteFence,
} from 'src/common/scheduler-lock/scheduler-fence';
import { isImpactActiveContractGateOpen } from 'src/impact/impact.provider';
import { ScheduledFlowHealthService } from 'src/ops-alert/scheduled-flow-health.service';
import { JobService } from './cronjob/job.service';
import type { PartnerRereadPartner } from './cronjob/partner-reread-health';
import { PartnerRereadHealthService } from './cronjob/partner-reread-health.service';
import { WithdrawService } from './withdraw.service';
import { isInvolveReconciliationEnabled } from './involve-reconciliation-enabled';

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

/** #3111: the Impact order re-read's own switch, on only as exactly `true`. */
function isImpactIngestionOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ENABLE_IMPACT_CONVERSION_INGESTION === 'true';
}

/**
 * #3111: the names, never the values, of the Impact settings that are not in
 * place. The gate counts as unset unless it is exactly `1`.
 */
function impactUnsetNames(env: NodeJS.ProcessEnv = process.env): string[] {
  return [
    ...(env.IMPACT_ACCOUNT_SID?.trim() ? [] : ['IMPACT_ACCOUNT_SID']),
    ...(env.IMPACT_AUTH_TOKEN?.trim() ? [] : ['IMPACT_AUTH_TOKEN']),
    ...(isImpactActiveContractGateOpen(env)
      ? []
      : ['IMPACT_ACTIVE_CONTRACT_GATE']),
  ];
}

/** Why an Impact re-read did not run while its switch was on (#3111). */
const IMPACT_SKIP_REASON = 'switch_on_gate_or_credentials_missing';

/**
 * What one partner's run did, for its health record. `failed` marks a run
 * that went wrong without a month to name (a month lookup failed). `reason`
 * is the closed cause of the failed months, when there is one.
 */
type RereadRunSummary = {
  ingested: number;
  failedMonths: string[];
  failed?: boolean;
  reason?: string;
  /** Impact Actions dropped for a missing currency this run, a count (#3111). */
  droppedNoCurrency?: number;
  /**
   * #6358 Part 2 A4 (A3 review M1): the partner ids of the orders whose
   * write failed this run (the 12-hour pull); absent when none did.
   */
  failedOrders?: string[];
  /**
   * Review of #6559: the partner ids of the orders this run saved, so an
   * order that recovered leaves the partner health's stuck list.
   */
  savedOrders?: string[];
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
    const extras = {
      ...(summary.droppedNoCurrency
        ? { droppedNoCurrency: summary.droppedNoCurrency }
        : {}),
      ...(summary.failedOrders?.length
        ? { failedOrders: summary.failedOrders }
        : {}),
      ...(summary.savedOrders?.length
        ? { savedOrders: summary.savedOrders }
        : {}),
    };
    await this.partnerHealth?.recordRun(
      partner,
      failed
        ? {
            kind: 'failed',
            failedMonths: summary.failedMonths,
            ...(summary.reason ? { reason: summary.reason } : {}),
            ...extras,
          }
        : { kind: 'ok', ingested: summary.ingested, ...extras },
    );
    return failed;
  }

  /**
   * #3111: Impact's switch is on but a credential or the gate is not, so its
   * re-read did not run. One warn line names what is missing (names only), and
   * the health record says skipped, so ops can tell it from a switch that is off.
   */
  private async recordImpactSkipped(): Promise<void> {
    const missing = impactUnsetNames();
    this.logger.warn(
      `partner_reread_skipped network=impact reason=${IMPACT_SKIP_REASON} missing=${missing.join(',') || 'none'}`,
    );
    await this.partnerHealth?.recordRun('impact', {
      kind: 'skipped',
      reason: IMPACT_SKIP_REASON,
    });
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

  /**
   * #6358 Part 2 A4: a run that ended on a refused write fence. Not an error
   * of this process: another one took the scheduler lock over and owns the
   * jobs now. The refused write committed nothing and the run wrote nothing
   * after it; the next scheduled run reads the orders again. The flow and
   * partner health still record the run as failed, with the fence's
   * message, because it did not finish. Any other error is rethrown.
   */
  private endedByFence(error: unknown, job: string): void {
    if (!(error instanceof WriteFenceLostError)) throw error;
    this.logger.warn(`scheduler_fence_refused job=${job}`);
  }

  /**
   * The partner pull. #6358 Part 2 A4: the run captures the scheduler write
   * fence once, here, when it starts, and the conversion ingest checks it at
   * each write (`storeConversion`, `currentWriteFence()`). With
   * SCHEDULER_LOCK_ENABLED=1, a run that lost the lock since it started (a
   * pause past the lock's expiry) has its next write refused, and the run
   * ends. With the switch not exactly `1` the fence is null and the run
   * writes as before.
   */
  // @Cron(CronExpression.EVERY_MINUTE)
  @Cron(CronExpression.EVERY_12_HOURS)
  async handleCron() {
    if (!isLegacyCronEnabled()) return;
    this.logger.debug('Called when the current time is every 12 hours');
    try {
      await runWithWriteFence(captureSchedulerFence(), () =>
        this.tracked('purchase_pull', async () => {
          const { result } = await this.rereadWithHealth(
            'involve',
            () => this.jobService.syncConversion(),
            // The health counts the orders the partner sent back: a row
            // that failed to save was still read (A4 review L2), so a run
            // where every row failed is never "no orders".
            (run) => ({
              ingested:
                (run?.ingested ?? 0) + (run?.failedConversionIds?.length ?? 0),
              failedMonths: [],
              failedOrders: run?.failedConversionIds,
              savedOrders: run?.savedConversionIds,
            }),
          );
          return result;
        }),
      );
    } catch (error) {
      this.endedByFence(error, 'partner_pull');
    }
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
   *
   * #6358 Part 2 A4: the run captures the scheduler write fence once, here,
   * as `handleCron` does. A refused write ends the whole run, every partner
   * included: it is not counted as a failed row or month (job.service.ts
   * lets `WriteFenceLostError` through).
   */
  @Cron('0 30 3 * * *', { timeZone: 'Asia/Bangkok' })
  async handleHistoricalReconciliation() {
    if (!isLegacyCronEnabled()) return;
    if (!isInvolveReconciliationEnabled()) return;
    this.logger.debug('Running daily partner conversion re-read');
    try {
      await runWithWriteFence(captureSchedulerFence(), () =>
        this.tracked('purchase_pull', () => this.rereadPartners()),
      );
    } catch (error) {
      this.endedByFence(error, 'partner_reread');
    }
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
        // #6358 Q3 legacy review: as in the 12-hour pull, a row that failed
        // to save was still sent back by the partner, and is named so an
        // order that keeps failing reaches the stuck-orders email.
        ingested:
          (run?.totalIngested ?? 0) + (run?.failedConversionIds?.length ?? 0),
        failedMonths: run?.failedCohorts ?? [],
        // Every chosen month may have worked, but a failed month lookup means
        // some months may be missing from this run.
        failed: run?.discoveryFailed === true,
        failedOrders: run?.failedConversionIds,
        savedOrders: run?.savedConversionIds,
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
        if (!network.ran) {
          if (network.network === 'impact' && isImpactIngestionOn()) {
            await this.recordImpactSkipped();
          }
          continue;
        }
        const failed = await this.recordReread(network.network, {
          // #6358 review of #6550: as for Involve, a row that failed to save
          // was still sent back, and is named in this partner's own record
          // and stuck-orders email.
          ingested:
            network.ingested + (network.failedConversionIds?.length ?? 0),
          failedMonths: network.failedMonths,
          ...(network.failureReason ? { reason: network.failureReason } : {}),
          droppedNoCurrency: network.droppedNoCurrency,
          failedOrders: network.failedConversionIds,
          savedOrders: network.savedConversionIds,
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
