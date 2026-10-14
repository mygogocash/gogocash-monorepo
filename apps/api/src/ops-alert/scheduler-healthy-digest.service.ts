import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { resolveExpectedSchedulerOwner } from '../common/platform-identity';
import { OpsAlertService } from './ops-alert.service';
import { ReferralDebtReportService } from './referral-debt-report.service';
import { SCHEDULER_HEARTBEAT_STALE_AFTER_MS } from './scheduler-heartbeat-watchdog.service';
import {
  ScheduledFlowHealth,
  type ScheduledFlowKey,
} from './schemas/scheduled-flow-health.schema';
import { SchedulerHeartbeat } from './schemas/scheduler-heartbeat.schema';

export type SchedulerHealthyDigestResult = 'sent' | 'not_healthy' | 'failed';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/**
 * The four flows the note reports, in the operator's own words and order.
 *
 * `staleAfterMs` is how long a flow may go without running before silence
 * itself counts as failure — the mode a `last_outcome` check cannot see,
 * because nothing threw: the job simply stopped being scheduled. Each is
 * generously wider than the real schedule, so a slow run is never mistaken for
 * a dead one.
 */
const REPORTED_FLOWS: readonly {
  key: ScheduledFlowKey | 'alert_emails';
  label: string;
  staleAfterMs?: number;
}[] = [
  {
    key: 'monthly_ranking_payout',
    label: 'Monthly ranking payouts',
    // Due on the 7th. NO staleness rule: between runs it is idle, not broken,
    // and a daily "monthly payout has not run" would cry wolf for thirty days
    // until nobody read the note at all.
  },
  { key: 'daily_points', label: 'Daily points', staleAfterMs: 2 * DAY },
  {
    key: 'purchase_pull',
    label: 'Pulling new purchases in from the shops',
    // Runs every 12 hours.
    staleAfterMs: 26 * HOUR,
  },
  {
    key: 'alert_emails',
    label: 'These alert emails',
    // No record of its own, and it needs none: this note being composed and
    // sent IS the flow working. Reporting it any other way would be a claim
    // about a system made from inside that same system.
  },
];

interface FlowRow {
  _id?: string;
  last_run_at?: Date;
  last_outcome?: string;
  last_error?: string;
}

/**
 * What an operator should DO about a broken flow.
 *
 * Deliberately generic and honest: none of these can be fixed from the admin
 * panel, and pretending otherwise sends the reader hunting for a button that
 * does not exist.
 */
const FAILURE_ACTION =
  'Send this email to a developer — the scheduled work runs outside the admin panel.';

/** dd-MM-yyyy (HH:mm) in Bangkok, for a moment inside the note's body. */
function bangkokStamp(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(value);
  const at = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${at('day')}-${at('month')}-${at('year')} (${at('hour')}:${at('minute')})`;
}

/** Satang as baht, for a person reading an email rather than a ledger. */
function baht(satang: number): string {
  return (Math.round(satang) / 100).toFixed(2);
}

/**
 * The split, in the words an operator would use.
 *
 * Largest first: the reader should meet the number that decides their reaction
 * before the ones that do not.
 */
const REASON_WORDS: Record<string, string> = {
  gave_up: 'gave up',
  stuck: 'stuck',
  rounded_away: 'rounded away',
};

function splitInWords(byReason: Record<string, number>): string {
  return Object.entries(byReason)
    .sort(([, a], [, b]) => b - a)
    .map(
      ([reason, satang]) =>
        `฿${baht(satang)} ${REASON_WORDS[reason] ?? reason}`,
    )
    .join(', ');
}

/** dd-MM-yyyy in Bangkok — the note's day identity. */
function bangkokDay(value: Date): string {
  return bangkokStamp(value).split(' ')[0];
}

/**
 * The daily "everything is running fine" note — a dead man's switch.
 *
 * `SchedulerHeartbeatWatchdogService` is the alarm for a dead scheduler, and it
 * has a hole that cannot be closed from the inside: almost every other alert in
 * this module is itself a scheduled job on the machine being watched. When that
 * machine dies, most of the warning system dies with it.
 *
 * This inverts the signal. The note arrives while things are FINE, so its
 * ABSENCE is the warning — and absence cannot be swallowed by a dead worker. It
 * therefore runs UNGATED, on the services that do not own the crons, exactly
 * like the watchdog it complements.
 *
 * It stays silent on anything other than a clean single live owner. A cheerful
 * "everything is fine" sent beside a firing stale-heartbeat alarm would be the
 * most misleading message this system could produce.
 */
@Injectable()
export class SchedulerHealthyDigestService {
  private readonly logger = new Logger(SchedulerHealthyDigestService.name);

  constructor(
    @InjectModel(SchedulerHeartbeat.name)
    private readonly heartbeatModel: Model<SchedulerHeartbeat>,
    @InjectModel(ScheduledFlowHealth.name)
    private readonly flowHealthModel: Model<ScheduledFlowHealth>,
    private readonly opsAlerts: OpsAlertService,
    /*
     * The referral money line. Optional, and every failure inside it is
     * swallowed below: this note's ABSENCE is how an operator learns the
     * scheduler died, so a fault in the figure must never be able to stop the
     * note going out and manufacture a false emergency.
     */
    @Optional()
    private readonly referralDebt?: ReferralDebtReportService,
  ) {}

  /** The owed figure as vars, or nothing at all. Never throws. */
  private async referralVars(now: Date): Promise<Record<string, string>> {
    if (!this.referralDebt) return {};
    try {
      const summary = await this.referralDebt.report(now);
      if (!summary) return {};
      return {
        referralOwed: baht(summary.owedSatang),
        referralOwedCount: String(summary.owedCount),
        referralOwedSplit: splitInWords(summary.byReasonSatang),
        ...(summary.unvaluedCount
          ? { referralUnvalued: String(summary.unvaluedCount) }
          : {}),
        ...(summary.heartbeat.trustworthy
          ? {}
          : {
              referralWarning:
                summary.heartbeat.verdict === 'not_marking'
                  ? 'Purchases finished last night and not one was checked for a referral bonus, so this figure is not trustworthy.'
                  : 'Nothing finished last night, so this figure proves nothing either way.',
            }),
      };
    } catch (error) {
      this.logger.warn(
        `Referral money line omitted from the healthy digest: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {};
    }
  }

  /**
   * Split the reported flows into working and broken.
   *
   * A flow with NO record is treated as working, not broken. It has never run —
   * which on a fresh deploy is every flow — and reporting that as an outage
   * would make the note's first week pure noise.
   */
  private assessFlows(rows: FlowRow[], now: Date) {
    const byKey = new Map(rows.map((r) => [String(r._id ?? ''), r]));
    const working: string[] = [];
    const broken: string[] = [];

    for (const flow of REPORTED_FLOWS) {
      const row = byKey.get(flow.key);
      if (!row?.last_run_at) {
        working.push(flow.label);
        continue;
      }
      if (row.last_outcome === 'failed') {
        const reason = row.last_error?.trim() || 'no reason was recorded';
        broken.push(`${flow.label} is fail — it reported: ${reason}`);
        continue;
      }
      const gap = now.getTime() - row.last_run_at.getTime();
      if (flow.staleAfterMs !== undefined && gap > flow.staleAfterMs) {
        broken.push(
          `${flow.label} is fail — it has not run since ${bangkokStamp(row.last_run_at)}`,
        );
        continue;
      }
      working.push(flow.label);
    }
    return { working, broken };
  }

  async sendIfHealthy(
    now: Date = new Date(),
    env: Readonly<Record<string, string | undefined>> = process.env,
  ): Promise<SchedulerHealthyDigestResult> {
    try {
      const docs = await this.heartbeatModel.find().lean();
      const fresh = docs.filter(
        (doc) =>
          now.getTime() - doc.beat_at.getTime() <
          SCHEDULER_HEARTBEAT_STALE_AFTER_MS,
      );

      // Exactly one live owner is the only healthy shape. Zero is the stale
      // alarm's case; two or more is the conflict alarm's. Both already report
      // themselves, and neither is "fine". Where SCHEDULER_EXPECTED_OWNER_NAME
      // names the owner (migration P1 step 2), that owner must be the one:
      // another machine doing the work is the owner-missing alarm's case. No
      // note also means no outside OPS_HEARTBEAT_PING_URL ping (the cron pings
      // only after a real note), so the outside monitor raises it as well.
      if (fresh.length !== 1) return 'not_healthy';
      const expected = resolveExpectedSchedulerOwner(env);
      if (expected !== undefined && fresh[0]._id !== expected) {
        return 'not_healthy';
      }

      const owner = fresh[0];
      const flowRows = (await this.flowHealthModel
        .find()
        .lean()) as unknown as FlowRow[];
      const { working, broken } = this.assessFlows(flowRows, now);
      const referral = await this.referralVars(now);

      const result = await this.opsAlerts.dispatch({
        event: 'ops.scheduler.heartbeat_healthy',
        // Day-stable: this runs on every service that does not own the crons,
        // so without it the operator gets one copy per replica.
        occurrenceId: `scheduler-healthy:${bangkokDay(now)}`,
        vars: {
          occurredAt: owner.beat_at.toISOString(),
          // The service name only. `owner_token` is a claim credential used to
          // win cron ownership, not a display field, and it never leaves here.
          machine: owner._id,
          count: String(working.length),
          brands: String(REPORTED_FLOWS.length),
          items: working.join(', '),
          ...referral,
          ...(broken.length
            ? {
                failures: broken.join(', '),
                occurredAtFailure: now.toISOString(),
                machineAction: FAILURE_ACTION,
              }
            : {}),
        },
      });

      return result.status === 'sent' || result.status === 'skipped_duplicate'
        ? 'sent'
        : 'failed';
    } catch (error) {
      this.logger.error(
        'Scheduler healthy digest failed.',
        error instanceof Error ? error.stack : String(error),
      );
      return 'failed';
    }
  }
}
