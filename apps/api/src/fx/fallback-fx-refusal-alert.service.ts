import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, type PipelineStage } from 'mongoose';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { outageAfterFailure, outageRestartsAt } from './bot-fx-outage.service';
import {
  configureFallbackFxScreenSink,
  type FallbackFxRefusal,
} from './fallback-fx-sanity';
import { FxSourceHealth } from './schemas/fx-source-health.schema';

/**
 * A currency refused this long in a row raises the ops alert. The helper asks
 * the site again every 10 minutes while callers keep asking (its cache), so a
 * refusal that lasts this long is not a passing blip, and the orders that need
 * the rate have waited for one all that time.
 */
export const FALLBACK_FX_REFUSAL_ALERT_AFTER_MS = 6 * 60 * 60 * 1000;

const HEALTH_ID_PREFIX = 'fallback-fx-refused:';

function normalizeCode(code: string): string {
  return String(code ?? '')
    .trim()
    .toUpperCase();
}

/** The `fx_source_health` row of one refused currency; never the BOT row's id. */
export function fallbackFxRefusalHealthId(currency: string): string {
  return `${HEALTH_ID_PREFIX}${normalizeCode(currency)}`;
}

/** One refused table entry as the row lists it: `<BASE>:<CODE>`. */
export function fallbackFxRefusedPair(base: string, code: string): string {
  return `${normalizeCode(base)}:${normalizeCode(code)}`;
}

/**
 * The row after one more screen refused `pairs` because of its currency at
 * `at`: the episode start and last refusal as the BOT outage keeps them, and
 * the refused pairs added to the list, which starts again with the count.
 */
function refusalUpdate(pairs: readonly string[], at: Date): PipelineStage[] {
  return [
    {
      $set: {
        refused_pairs: mongoose.trusted({
          $cond: [
            outageRestartsAt(at),
            { $literal: pairs },
            {
              $setUnion: [
                { $ifNull: ['$refused_pairs', []] },
                { $literal: pairs },
              ],
            },
          ],
        }),
      },
    },
    ...outageAfterFailure(at),
  ];
}

/** The bases the refused pairs were seen in, sorted, e.g. `MYR, USD, VND`. */
function refusedBases(pairs: unknown): string {
  if (!Array.isArray(pairs)) return '';
  const bases = new Set<string>();
  for (const pair of pairs) {
    if (typeof pair !== 'string') continue;
    const base = pair.split(':')[0];
    if (/^[A-Z]{3}$/.test(base)) bases.add(base);
  }
  return [...bases].sort().join(', ');
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

/**
 * #5862 (#5869 review R7): the ops alert when the exchangerate-api.com rates
 * for one currency (VND, say) have been refused as implausible for 6 hours in
 * a row. Since #5869 a refused rate is left out of the table and only logged,
 * so the orders that need it wait for a rate; this makes a refusal that never
 * clears reach a person.
 *
 * Nothing injects it: on boot it registers onto `fallback-fx-sanity.ts`, as
 * `BotFxOutageService` does onto `bot-fx-rates.ts`.
 *
 * One row per currency (#5907 review L1). One slipped currency is refused in
 * every table that holds it, about 10 to 17 pairs at once: they all name that
 * currency (`refusedFallbackFxCurrency`), so they share one row, one episode
 * and one email that lists the tables. The row lives in `fx_source_health`
 * beside the BOT row and keeps the episode with the same update and gap as the
 * BOT outage, so a deploy or a second server does not restart the count, and
 * a silence longer than the gap does: a currency asked about less often than
 * every 6 hours never reaches the alert, the same trade-off the BOT outage
 * makes. The row lists the refused pairs (`<BASE>:<CODE>`); any live screen,
 * on any server, that checks and keeps one of them takes it off the list, and
 * the episode ends when the list is empty: every pair refused because of that
 * currency has been accepted again.
 *
 * One email per episode: the occurrence names the currency and the episode
 * start, the delivery ledger is the at-most-once fence across servers, and
 * this process remembers the occurrence it sent so a sustained refusal does
 * not try a duplicate ledger insert every 10 minutes. Fail-soft: nothing here
 * throws, and pricing never waits on it (the sink calls are fire-and-forget).
 * It never changes a rate, a table or a pinned order.
 */
@Injectable()
export class FallbackFxRefusalAlertService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(FallbackFxRefusalAlertService.name);
  /** Per currency, the occurrence this process last dispatched. */
  private readonly alerted = new Map<string, string>();

  constructor(
    @InjectModel(FxSourceHealth.name)
    private readonly healthModel: Model<FxSourceHealth>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  onModuleInit(): void {
    configureFallbackFxScreenSink({
      refused: (base, currency, refusals, at) => {
        void this.recordRefusal(base, currency, refusals, at);
      },
      accepted: (base, codes, at) => {
        void this.recordAcceptance(base, codes, at);
      },
    });
  }

  onModuleDestroy(): void {
    configureFallbackFxScreenSink(null);
  }

  /**
   * A live screen of the `base` table checked and kept these codes' rates:
   * those pairs come off whichever row lists them (the base's or the code's),
   * on every server, and a row left with no pair is deleted, ending its
   * episode, unless a refusal later than `at` has reached it since. Only rows
   * that list one of the pairs are written, so a screen with no episode open
   * costs one indexed read.
   */
  async recordAcceptance(
    base: string,
    codes: readonly string[],
    at: Date,
  ): Promise<void> {
    if (codes.length === 0) return;
    const pairs = codes.map((code) => fallbackFxRefusedPair(base, code));
    const ids = [
      ...new Set(
        [base, ...codes].map((code) => fallbackFxRefusalHealthId(code)),
      ),
    ];
    try {
      const cleared = await this.healthModel
        .updateMany(
          {
            _id: mongoose.trusted({ $in: ids }),
            refused_pairs: mongoose.trusted({ $in: pairs }),
          },
          [
            {
              $set: {
                refused_pairs: mongoose.trusted({
                  $setDifference: [
                    { $ifNull: ['$refused_pairs', []] },
                    { $literal: pairs },
                  ],
                }),
              },
            },
          ],
          { updatePipeline: true },
        )
        .exec();
      if (!cleared?.modifiedCount) return;
      await this.healthModel
        .deleteMany({
          _id: mongoose.trusted({ $in: ids }),
          refused_pairs: mongoose.trusted({ $size: 0 }),
          last_failed_at: mongoose.trusted({ $lte: at }),
        })
        .exec();
    } catch (error) {
      this.logger.warn(
        `fallback_fx_refusal_clear_failed base=${normalizeCode(base)} at=${at.toISOString()} reason=${errorName(error)}`,
      );
    }
  }

  /**
   * A live screen of the `base` table refused `refusals` because of
   * `currency` at `at`. Keeps the earliest refusal as the episode start while
   * the episode is continuous, and dispatches the alert once the episode is 6
   * hours old, once per episode.
   */
  async recordRefusal(
    base: string,
    currency: string,
    refusals: readonly FallbackFxRefusal[],
    at: Date,
  ): Promise<void> {
    if (refusals.length === 0) return;
    const code = normalizeCode(currency);
    const id = fallbackFxRefusalHealthId(code);
    const pairs = [
      ...new Set(
        refusals.map((refusal) => fallbackFxRefusedPair(base, refusal.code)),
      ),
    ];
    let failingSince: Date | null = null;
    let refusedPairs: unknown = null;
    try {
      // Mongoose 9 rejects an aggregation-pipeline update unless
      // updatePipeline is set.
      const row = await this.healthModel
        .findOneAndUpdate({ _id: id }, refusalUpdate(pairs, at), {
          upsert: true,
          returnDocument: 'after',
          updatePipeline: true,
        })
        .lean()
        .exec();
      failingSince =
        row?.failing_since instanceof Date ? row.failing_since : null;
      refusedPairs = row?.refused_pairs;
    } catch (error) {
      this.logger.warn(
        `fallback_fx_refusal_save_failed currency=${code} reason=${errorName(error)}`,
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
    const since = failingSince.toISOString();
    const occurrenceId = `fx-fallback-rate-refused:${code}:${since}`;
    if (this.alerted.get(code) === occurrenceId) return;
    this.alerted.set(code, occurrenceId);
    // The cause of this screen; a band refusal outranks a jump.
    const reason = refusals.some((refusal) => refusal.reason === 'outside_band')
      ? 'outside_band'
      : 'jumped';
    const bases = refusedBases(refusedPairs) || normalizeCode(base);
    try {
      const result = await this.opsAlerts.dispatch({
        event: 'ops.fx.fallback_rate_refused',
        occurrenceId,
        vars: {
          currency: code,
          fxBases: bases,
          occurredAt: since,
          occurredAtFailure: at.toISOString(),
          reason,
        },
      });
      this.logger.warn(
        `fallback_fx_refused currency=${code} bases=${bases.replace(/, /g, ',')} refused_since=${since} reason=${reason} dispatch=${result.status}`,
      );
    } catch {
      // OpsAlertService never throws; belt-and-braces so a wiring mistake
      // cannot reach pricing.
    }
  }
}
