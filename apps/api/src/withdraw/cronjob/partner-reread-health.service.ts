import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  advancePartnerRereadHealth,
  emptyPartnerRereadHealthState,
  type FailedOrderStreak,
  foldFailedOrders,
  type PartnerRereadHealthAlert,
  type PartnerRereadHealthState,
  type PartnerRereadPartner,
  type PartnerRereadRunOutcome,
} from './partner-reread-health';
import {
  PartnerRereadHealthRecord,
  type PartnerRereadHealthDocument,
} from 'src/withdraw/schemas/partner-reread-health.schema';

/** The partner's name as the reader knows it. */
const PARTNER_NAMES: Record<PartnerRereadPartner, string> = {
  involve: 'Involve Asia',
  optimise: 'Optimise',
  accesstrade: 'AccessTrade',
  impact: 'Impact',
};

/** Failed months named in the email before the rest are only counted. */
const MONTHS_NAMED = 6;

/** Orders named in the stuck-orders email before the rest are only counted. */
const ORDERS_NAMED = 20;

/**
 * The stored orders at or past the failed-runs threshold, asked for by a run
 * in which one of them failed again (#6358 review of #6550: every one, not
 * only this run's).
 */
type StuckOrders = {
  ids: string[];
  /** The fewest runs any of them failed in, so "at least" this many. */
  runsAtLeast: number;
  /** Every order that failed this run, stuck or not, kept or not. */
  failedThisRun: number;
};

/** The stored list of orders whose write keeps failing, as written. */
type StoredFailedOrder = {
  conversion_id: string;
  runs: number;
  last_failed_at: Date;
};

/** The stored list, read leniently: a malformed entry is dropped. */
function readFailedOrders(value: unknown): FailedOrderStreak[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: Partial<StoredFailedOrder> | null) => {
    const conversionId =
      typeof entry?.conversion_id === 'string' ? entry.conversion_id : '';
    const runs = Number(entry?.runs);
    const lastFailedAt = asDate(entry?.last_failed_at);
    return conversionId && Number.isInteger(runs) && runs > 0 && lastFailedAt
      ? [{ conversionId, runs, lastFailedAt }]
      : [];
  });
}

function namedMonths(months: readonly string[]): string {
  const named = months.slice(0, MONTHS_NAMED).join(', ');
  const rest = months.length - MONTHS_NAMED;
  return rest > 0 ? `${named} and ${rest} more` : named;
}

function asDate(value: unknown): Date | null {
  if (!(value instanceof Date) && typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Records each partner re-read run and emails ops when a partner's re-read
 * keeps failing or keeps finding no orders (#3110).
 *
 * Never throws to its caller: a database or mail blip must not turn a
 * re-read that worked into a failure, or hide the one that did not. The
 * counters are read, then written, per run (not atomically): the 12-hourly
 * and nightly runs on the cron owner are hours apart, and at worst an
 * overlap delays an alert by one run.
 */
@Injectable()
export class PartnerRereadHealthService {
  private readonly logger = new Logger(PartnerRereadHealthService.name);

  constructor(
    @Optional()
    @InjectModel(PartnerRereadHealthRecord.name)
    private readonly healthModel?: Model<PartnerRereadHealthDocument>,
    @Optional() private readonly opsAlerts?: OpsAlertService,
  ) {}

  async recordRun(
    partner: PartnerRereadPartner,
    outcome: PartnerRereadRunOutcome,
    now: Date = new Date(),
  ): Promise<{ alert: PartnerRereadHealthAlert | null }> {
    let alert: PartnerRereadHealthAlert | null;
    let stuckOrders: StuckOrders | null = null;
    try {
      const previous = await this.load(partner);
      const next = advancePartnerRereadHealth(previous.state, outcome, now);
      // #6358 Part 2 A4 (A3 review M1): a skipped run read nothing, so the
      // orders that keep failing stay as they were.
      const orders =
        outcome.kind === 'skipped'
          ? { streaks: previous.failedOrders, alertFor: [], stuck: [] }
          : foldFailedOrders(
              previous.failedOrders,
              outcome.failedOrders ?? [],
              now,
              // Review of #6559: an order this run saved has recovered.
              outcome.savedOrders ?? [],
            );
      await this.save(
        partner,
        next.state,
        previous.failedOrders.length > 0 || orders.streaks.length > 0
          ? orders.streaks
          : null,
      );
      alert = next.alert;
      if (orders.alertFor.length > 0 && outcome.kind !== 'skipped') {
        // #6358 review of #6550: the email names every stuck order, so the
        // first send of the day (the ops alert drops the rest) names the
        // other job's stuck orders as well as this run's.
        const named = new Set(orders.stuck);
        stuckOrders = {
          ids: orders.stuck,
          runsAtLeast: Math.min(
            ...orders.streaks
              .filter((streak) => named.has(streak.conversionId))
              .map((streak) => streak.runs),
          ),
          failedThisRun: new Set(outcome.failedOrders ?? []).size,
        };
      }
    } catch (err) {
      this.logger.warn(
        `partner_reread_health_record_failed partner=${partner}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { alert: null };
    }
    if (alert) {
      try {
        await this.dispatch(partner, alert, now);
      } catch {
        // OpsAlertService never throws; this keeps a wiring mistake from
        // reaching the re-read.
      }
    }
    if (stuckOrders) {
      try {
        await this.dispatchStuckOrders(partner, stuckOrders, now);
      } catch {
        // As above.
      }
    }
    return { alert };
  }

  private async load(partner: PartnerRereadPartner): Promise<{
    state: PartnerRereadHealthState;
    failedOrders: FailedOrderStreak[];
  }> {
    const empty = { state: emptyPartnerRereadHealthState(), failedOrders: [] };
    if (!this.healthModel) return empty;
    const row = await this.healthModel.findById(partner).lean().exec();
    if (!row) return empty;
    const failures = Number(row.consecutive_failures ?? 0);
    const zeroRuns = Number(row.consecutive_zero_row_runs ?? 0);
    const dropped = Number(row.dropped_no_currency ?? 0);
    return {
      state: {
        consecutiveFailures: Number.isFinite(failures) ? failures : 0,
        consecutiveZeroRowRuns: Number.isFinite(zeroRuns) ? zeroRuns : 0,
        firstZeroRowAt: asDate(row.first_zero_row_at),
        lastOutcome: row.last_outcome ?? null,
        lastReason:
          typeof row.last_reason === 'string' ? row.last_reason : null,
        droppedNoCurrency: Number.isFinite(dropped) ? dropped : 0,
      },
      failedOrders: readFailedOrders(row.failed_orders),
    };
  }

  /**
   * `failedOrders` null leaves the stored list alone: no order failed and
   * none was stored, so a partner that never had one never gets the field.
   */
  private async save(
    partner: PartnerRereadPartner,
    state: PartnerRereadHealthState,
    failedOrders: readonly FailedOrderStreak[] | null,
  ): Promise<void> {
    if (!this.healthModel) return;
    await this.healthModel.updateOne(
      { _id: partner },
      {
        $set: {
          consecutive_failures: state.consecutiveFailures,
          consecutive_zero_row_runs: state.consecutiveZeroRowRuns,
          first_zero_row_at: state.firstZeroRowAt,
          last_outcome: state.lastOutcome,
          last_reason: state.lastReason,
          dropped_no_currency: state.droppedNoCurrency,
          ...(failedOrders
            ? {
                failed_orders: failedOrders.map(
                  (streak): StoredFailedOrder => ({
                    conversion_id: streak.conversionId,
                    runs: streak.runs,
                    last_failed_at: streak.lastFailedAt,
                  }),
                ),
              }
            : {}),
        },
      },
      { upsert: true },
    );
  }

  /**
   * #6358 Part 2 A4 (A3 review M1, A4 review M2 and L1): the stored orders
   * at or past the failed-runs threshold, by partner id only, with every
   * order that failed this run counted, kept or not. #6358 review of #6550:
   * all of them, whichever job's run asks, since the first send of the day
   * is the only one. Asked on every run in which one of them fails again,
   * under one occurrence per partner per Bangkok day: the ops alert sends it
   * at most once a day, and a day whose send failed is followed by another
   * try the next day. One warn line per run names the same ids and counts,
   * for the log.
   */
  private async dispatchStuckOrders(
    partner: PartnerRereadPartner,
    stuck: StuckOrders,
    now: Date,
  ): Promise<void> {
    const named = stuck.ids.slice(0, ORDERS_NAMED);
    this.logger.warn(
      `partner_reread_orders_stuck partner=${partner} conversion_ids=${named.join(',')} stuck=${stuck.ids.length} runs_at_least=${stuck.runsAtLeast} failed_this_run=${stuck.failedThisRun}`,
    );
    if (!this.opsAlerts) return;
    await this.opsAlerts.dispatch({
      event: 'ops.conversion.partner_reread_unhealthy',
      occurrenceId: `partner-reread-stuck-orders:${partner}:${bangkokDayKey(now)}`,
      vars: {
        partner: PARTNER_NAMES[partner],
        stuckOrders: named.join(', '),
        stuckRuns: String(stuck.runsAtLeast),
        ...(stuck.ids.length > named.length
          ? { stuckOverflow: String(stuck.ids.length - named.length) }
          : {}),
        failedThisRun: String(stuck.failedThisRun),
        occurredAt: now.toISOString(),
      },
    });
  }

  /** At most one email per partner per Bangkok day for each kind of alert. */
  private async dispatch(
    partner: PartnerRereadPartner,
    alert: PartnerRereadHealthAlert,
    now: Date,
  ): Promise<void> {
    if (!this.opsAlerts) return;
    const day = bangkokDayKey(now);
    if (alert.type === 'consecutive_failures') {
      await this.opsAlerts.dispatch({
        event: 'ops.conversion.partner_reread_unhealthy',
        occurrenceId: `partner-reread-failing:${partner}:${day}`,
        vars: {
          partner: PARTNER_NAMES[partner],
          count: String(alert.consecutiveFailures),
          ...(alert.failedMonths.length > 0
            ? { failedMonths: namedMonths(alert.failedMonths) }
            : {}),
          ...(alert.reason ? { reason: alert.reason } : {}),
          occurredAt: now.toISOString(),
        },
      });
      return;
    }
    await this.opsAlerts.dispatch({
      event: 'ops.conversion.partner_reread_unhealthy',
      occurrenceId: `partner-reread-quiet:${partner}:${day}`,
      vars: {
        partner: PARTNER_NAMES[partner],
        quietHours: String(Math.floor(alert.zeroRowForMs / (60 * 60 * 1000))),
        occurredAt: now.toISOString(),
      },
    });
  }
}
