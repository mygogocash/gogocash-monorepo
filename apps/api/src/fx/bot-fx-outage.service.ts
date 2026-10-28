import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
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

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

/**
 * #3097 (D7 follow-up) — the ops alert when the Bank of Thailand rate has
 * failed for a whole day while `BOT_FX_ENABLED` is on.
 *
 * Nothing injects it: on boot it registers onto `bot-fx-rates.ts`, as
 * `FxRateStoreService` does onto the helper. The outage start lives in Mongo
 * (`fx_source_health`, one row while BOT is failing), so neither a deploy nor
 * a second server restarts the count: a failure keeps the earliest start
 * (`$min`), and any BOT answer, on any server, deletes the row. One email per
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

  /** BOT answered: an outage, if one was recorded, is over on every server. */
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
   * Keeps the earliest failure as the outage start, and dispatches the alert
   * once the outage is a whole day old, at most once per Bangkok day.
   */
  async recordFailure(reason: string, at: Date): Promise<void> {
    let failingSince: Date | null = null;
    try {
      const row = await this.healthModel
        .findOneAndUpdate(
          { _id: BOT_FX_SOURCE },
          { $min: { failing_since: at } },
          { upsert: true, returnDocument: 'after' },
        )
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
