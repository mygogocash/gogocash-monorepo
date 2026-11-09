import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { outageAfterFailure } from './bot-fx-outage.service';
import {
  configureFallbackFxScreenSink,
  type FallbackFxRefusal,
} from './fallback-fx-sanity';
import { FxSourceHealth } from './schemas/fx-source-health.schema';

/**
 * A pair refused this long in a row raises the ops alert. The helper asks the
 * site again every 10 minutes while callers keep asking (its cache), so a
 * refusal that lasts this long is not a passing blip, and the orders that need
 * the pair have waited for a rate all that time.
 */
export const FALLBACK_FX_REFUSAL_ALERT_AFTER_MS = 6 * 60 * 60 * 1000;

const HEALTH_ID_PREFIX = 'fallback-fx-refused:';

function normalizeCode(code: string): string {
  return String(code ?? '')
    .trim()
    .toUpperCase();
}

/** The `fx_source_health` row of one refused pair; never the BOT row's id. */
export function fallbackFxRefusalHealthId(base: string, code: string): string {
  return `${HEALTH_ID_PREFIX}${normalizeCode(base)}:${normalizeCode(code)}`;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

/**
 * #5862 (#5869 review R7): the ops alert when the exchangerate-api.com rate
 * for one pair (VND to USD, say) has been refused as implausible for 6 hours
 * in a row. Since #5869 a refused rate is left out of the table and only
 * logged, so the orders that need it wait for a rate; this makes a refusal that
 * never clears reach a person.
 *
 * Nothing injects it: on boot it registers onto `fallback-fx-sanity.ts`, as
 * `BotFxOutageService` does onto `bot-fx-rates.ts`. Each pair's episode lives
 * in `fx_source_health` (one row per refused pair, beside the BOT row), kept by
 * the same update and gap as the BOT outage, so a deploy or a second server
 * does not restart the count, and a silence longer than the gap does: a pair
 * asked about less often than every 6 hours never reaches the alert, the same
 * trade-off the BOT outage makes. Any live screen that checks and keeps the
 * pair's rate, on any server, deletes the row and ends the episode.
 *
 * One email per episode: the occurrence names the pair and the episode start,
 * the delivery ledger is the at-most-once fence across servers, and this
 * process remembers the occurrence it sent so a sustained refusal does not try
 * a duplicate ledger insert every 10 minutes. Fail-soft: nothing here throws,
 * and pricing never waits on it (the sink calls are fire-and-forget). It never
 * changes a rate, a table or a pinned order.
 */
@Injectable()
export class FallbackFxRefusalAlertService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(FallbackFxRefusalAlertService.name);
  /** Per pair row id, the occurrence this process last dispatched. */
  private readonly alerted = new Map<string, string>();

  constructor(
    @InjectModel(FxSourceHealth.name)
    private readonly healthModel: Model<FxSourceHealth>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  onModuleInit(): void {
    configureFallbackFxScreenSink({
      refused: (base, refusal, at) => {
        void this.recordRefusal(base, refusal, at);
      },
      accepted: (base, codes, at) => {
        void this.recordAcceptance(base, codes, at);
      },
    });
  }

  onModuleDestroy(): void {
    configureFallbackFxScreenSink(null);
  }

  /** A live screen kept these pairs' rates: their episodes are over on every server. */
  async recordAcceptance(
    base: string,
    codes: readonly string[],
    at: Date,
  ): Promise<void> {
    if (codes.length === 0) return;
    const ids = codes.map((code) => fallbackFxRefusalHealthId(base, code));
    try {
      await this.healthModel.deleteMany({ _id: { $in: ids } }).exec();
    } catch (error) {
      this.logger.warn(
        `fallback_fx_refusal_clear_failed base=${normalizeCode(base)} at=${at.toISOString()} reason=${errorName(error)}`,
      );
    }
  }

  /**
   * A live screen refused the `base` table's rate to `refusal.code` at `at`.
   * Keeps the earliest refusal as the episode start while the episode is
   * continuous, and dispatches the alert once the episode is 6 hours old, once
   * per episode.
   */
  async recordRefusal(
    base: string,
    refusal: FallbackFxRefusal,
    at: Date,
  ): Promise<void> {
    const id = fallbackFxRefusalHealthId(base, refusal.code);
    let failingSince: Date | null = null;
    try {
      // Mongoose 9 rejects an aggregation-pipeline update unless
      // updatePipeline is set.
      const row = await this.healthModel
        .findOneAndUpdate({ _id: id }, outageAfterFailure(at), {
          upsert: true,
          returnDocument: 'after',
          updatePipeline: true,
        })
        .lean()
        .exec();
      failingSince =
        row?.failing_since instanceof Date ? row.failing_since : null;
    } catch (error) {
      this.logger.warn(
        `fallback_fx_refusal_save_failed pair=${id.slice(HEALTH_ID_PREFIX.length)} reason=${errorName(error)}`,
      );
      return;
    }
    if (failingSince === null) return;
    if (
      at.getTime() - failingSince.getTime() <
      FALLBACK_FX_REFUSAL_ALERT_AFTER_MS
    ) {
      return;
    }
    const baseCode = normalizeCode(base);
    const code = normalizeCode(refusal.code);
    const since = failingSince.toISOString();
    const occurrenceId = `fx-fallback-rate-refused:${baseCode}:${code}:${since}`;
    if (this.alerted.get(id) === occurrenceId) return;
    this.alerted.set(id, occurrenceId);
    try {
      const result = await this.opsAlerts.dispatch({
        event: 'ops.fx.fallback_rate_refused',
        occurrenceId,
        vars: {
          fxPair: `${baseCode} to ${code}`,
          occurredAt: since,
          occurredAtFailure: at.toISOString(),
          reason: refusal.reason,
        },
      });
      this.logger.warn(
        `fallback_fx_refused pair=${baseCode}:${code} refused_since=${since} reason=${refusal.reason} dispatch=${result.status}`,
      );
    } catch {
      // OpsAlertService never throws; belt-and-braces so a wiring mistake
      // cannot reach pricing.
    }
  }
}
