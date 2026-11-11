import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, type PipelineStage } from 'mongoose';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import { BOT_FX_SOURCE, configureBotFxOutcomeSink } from './bot-fx-rates';
import { FxSourceHealth } from './schemas/fx-source-health.schema';

/**
 * BOT failing this long in a row, while switched on, raises the ops alert.
 * BOT publishes on Thai business days, but its gateway answers every day (a
 * weekend request returns the latest business day), so a full day of failed
 * requests is an outage on any day.
 */
const BOT_FX_OUTAGE_ALERT_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * A failure more than this long after the previous one starts the count again.
 * Inside the gap the failures form one run, so the outage is continuous. A
 * longer silence (the switch off, or no FX lookup) says nothing about the time
 * since, so the earlier failure cannot stand for a whole day. While BOT fails
 * under steady FX traffic it is asked about every 10 minutes (the helper
 * cache), far inside this bound. Lookups spaced wider than this never reach
 * the alert: that is the trade-off of the gap.
 */
const BOT_FX_OUTAGE_GAP_MS = 6 * 60 * 60 * 1000;

/** Stand-in for a missing `last_failed_at`: older than any gap. */
const NO_FAILURE_YET = new Date(0);

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

/**
 * The pipeline condition "a failure at `at` starts a new count": the row's
 * last failure is more than the gap before it, or there is none. Read before
 * `outageAfterFailure` moves `last_failed_at`; the fallback refusal row uses
 * it to start its list of refused pairs again with the count (#5907 L1).
 */
export function outageRestartsAt(at: Date): Record<string, unknown> {
  const quietSince = new Date(at.getTime() - BOT_FX_OUTAGE_GAP_MS);
  return mongoose.trusted({
    $lt: [{ $ifNull: ['$last_failed_at', NO_FAILURE_YET] }, quietSince],
  });
}

/**
 * The outage row after one more BOT failure at `at`, as one aggregation
 * pipeline update, so the API and the worker agree on the start without a read
 * first. The start restarts at `at` when the last failure is more than the gap
 * before it (or there is none); otherwise the earliest start is kept. The last
 * failure only moves forward. Every operand is a date, so no result depends on
 * how Mongo orders a missing field. `FallbackFxRefusalAlertService` keeps each
 * refused fallback currency's episode with the same update and gap (#5869 R7).
 */
export function outageAfterFailure(at: Date): PipelineStage[] {
  const lastFailed = mongoose.trusted({
    $ifNull: ['$last_failed_at', NO_FAILURE_YET],
  });
  return [
    {
      $set: {
        failing_since: mongoose.trusted({
          $cond: [
            outageRestartsAt(at),
            at,
            { $min: [{ $ifNull: ['$failing_since', at] }, at] },
          ],
        }),
        last_failed_at: mongoose.trusted({ $max: [lastFailed, at] }),
      },
    },
  ];
}

/**
 * #3097 (D7 follow-up) — the ops alert when the Bank of Thailand rate has
 * failed for a whole day while `BOT_FX_ENABLED` is on.
 *
 * Nothing injects it: on boot it registers onto `bot-fx-rates.ts`, as
 * `FxRateStoreService` does onto the helper. The outage start lives in Mongo
 * (`fx_source_health`, one row while BOT is failing), so neither a deploy nor
 * a second server restarts the count: a failure keeps the earliest start while
 * the previous failure is within the gap, starts a new count after a longer
 * silence, and any fresh BOT answer, on any server, deletes the row (an
 * answer whose newest rate is more than BOT_FX_MAX_AGE_DAYS old arrives as a
 * `stale_rate` failure instead, #5862). One email per
 * Bangkok day: the delivery ledger is the at-most-once fence across servers,
 * and this process remembers the day it alerted so a sustained outage does
 * not try a duplicate ledger insert on every failure. Fail-soft: nothing here
 * throws, and pricing never waits on it (the sink calls are fire-and-forget).
 */
@Injectable()
export class BotFxOutageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BotFxOutageService.name);
  /** The Bangkok day this process last dispatched the alert for. */
  private alertedDay: string | null = null;

  constructor(
    @InjectModel(FxSourceHealth.name)
    private readonly healthModel: Model<FxSourceHealth>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  onModuleInit(): void {
    configureBotFxOutcomeSink({
      failed: (reason, at) => {
        void this.recordFailure(reason, at);
      },
      answered: (at) => {
        void this.recordAnswer(at);
      },
    });
  }

  onModuleDestroy(): void {
    configureBotFxOutcomeSink(null);
  }

  /** BOT answered with a fresh rate: an outage, if one was recorded, is over on every server. */
  async recordAnswer(at: Date): Promise<void> {
    try {
      await this.healthModel.deleteOne({ _id: BOT_FX_SOURCE }).exec();
    } catch (error) {
      this.logger.warn(
        `bot_fx_health_clear_failed at=${at.toISOString()} reason=${errorName(error)}`,
      );
    }
  }

  /**
   * BOT failed at `at` for `reason`, a closed code from `bot-fx-rates.ts`.
   * Keeps the earliest failure as the outage start while the outage is
   * continuous, and dispatches the alert once the outage is a whole day old, at
   * most once per Bangkok day.
   */
  async recordFailure(reason: string, at: Date): Promise<void> {
    let failingSince: Date | null = null;
    try {
      // Mongoose 9 rejects an aggregation-pipeline update unless
      // updatePipeline is set.
      const row = await this.healthModel
        .findOneAndUpdate({ _id: BOT_FX_SOURCE }, outageAfterFailure(at), {
          upsert: true,
          returnDocument: 'after',
          updatePipeline: true,
        })
        .lean()
        .exec();
      failingSince =
        row?.failing_since instanceof Date ? row.failing_since : null;
    } catch (error) {
      this.logger.warn(`bot_fx_health_save_failed reason=${errorName(error)}`);
      return;
    }
    if (failingSince === null) return;
    if (at.getTime() - failingSince.getTime() < BOT_FX_OUTAGE_ALERT_AFTER_MS) {
      return;
    }
    const day = bangkokDayKey(at);
    if (this.alertedDay === day) return;
    this.alertedDay = day;
    try {
      const result = await this.opsAlerts.dispatch({
        event: 'ops.fx.bot_rate_unavailable',
        occurrenceId: `fx-bot-rate-unavailable:${day}`,
        vars: {
          occurredAt: failingSince.toISOString(),
          occurredAtFailure: at.toISOString(),
          reason,
        },
      });
      this.logger.warn(
        `bot_fx_outage failing_since=${failingSince.toISOString()} reason=${reason} dispatch=${result.status}`,
      );
    } catch {
      // OpsAlertService never throws; belt-and-braces so a wiring mistake
      // cannot reach pricing.
    }
  }
}
