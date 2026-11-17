import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import { FxPort } from './fx.port';
import {
  cleanFxBotDay,
  cleanFxRates,
  configureFxRatePersistence,
  EXCHANGERATE_API_FX_SOURCE,
  type FxRateSnapshotValue,
} from './fx-rate-persistence';

function normalizeBase(base: string): string {
  return String(base ?? '')
    .trim()
    .toUpperCase();
}

/**
 * #3097 — Mongo last-good FX table, plus the ops alert when no usable rate
 * exists.
 *
 * Registers itself onto the plain `utils/helper` FX helpers at boot, so every
 * existing `convertToUSD` / `convertToTHB` / `rateCurrencyUSD` caller gains
 * deploy-surviving rates without Nest injection at each call site. Every method
 * here is fail-soft: persistence must never break or slow down pricing.
 */
@Injectable()
export class FxRateStoreService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FxRateStoreService.name);
  /**
   * Last occurrence alerted per base in this process. The ops-alert ledger is
   * the real at-most-once fence; this only spares it one duplicate-key insert
   * per conversion during a sustained outage.
   */
  private readonly alertedOccurrence = new Map<string, string>();

  constructor(
    private readonly fx: FxPort,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  onModuleInit(): void {
    configureFxRatePersistence({
      loadLastGood: (base) => this.loadLastGood(base),
      saveLastGood: (base, rates, fetchedAt, source, botDay) =>
        this.saveLastGood(base, rates, fetchedAt, source, botDay),
      onColdFetchFailure: (base) => {
        void this.alertColdFetchFailure(base);
      },
    });
  }

  onModuleDestroy(): void {
    configureFxRatePersistence(null);
  }

  async loadLastGood(base: string): Promise<FxRateSnapshotValue | null> {
    const key = normalizeBase(base);
    if (!key) return null;
    try {
      const doc = await this.fx.findSnapshot(key);
      const rates = cleanFxRates(doc?.rates);
      const fetchedAt =
        doc?.fetched_at instanceof Date ? doc.fetched_at : undefined;
      if (!rates || !fetchedAt || Number.isNaN(fetchedAt.getTime())) {
        return null;
      }
      // #3097: what priced the stored table travels with it. Undefined, never
      // null, when a row stored before these fields lacks them.
      const source =
        typeof doc?.source === 'string' && doc.source.trim() !== ''
          ? doc.source
          : undefined;
      return {
        rates,
        fetchedAt,
        source,
        botDay: cleanFxBotDay(doc?.bot_day) ?? undefined,
      };
    } catch (error) {
      this.logger.warn(
        `fx_rate_snapshot_load_failed base=${key} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
      return null;
    }
  }

  /**
   * Upsert the table, but never overwrite a NEWER one: two servers fetching
   * the same base race, and the slower write must not roll the stored table
   * back. When the stored row is newer the filter misses, the upsert tries an
   * insert on the same `_id`, and the port answers `'duplicate'`: someone
   * already stored something newer. The service does not read the store's
   * error code.
   *
   * `source` names the provider that priced the table (#3097 D7). It defaults
   * to exchangerate-api.com, the only provider before D7.
   *
   * `botDay` is the Bank of Thailand day of a BOT table (#3097). It is always
   * written, null for any other provider, so a newer exchangerate-api.com
   * table never keeps the day an older BOT table left on the row.
   */
  async saveLastGood(
    base: string,
    rates: Record<string, number>,
    fetchedAt: Date,
    source: string = EXCHANGERATE_API_FX_SOURCE,
    botDay: string | null = null,
  ): Promise<void> {
    const key = normalizeBase(base);
    const cleaned = cleanFxRates(rates);
    if (!key || !cleaned || Number.isNaN(fetchedAt.getTime())) return;
    try {
      const result = await this.fx.upsertSnapshotIfOlder(key, {
        rates: cleaned,
        fetched_at: fetchedAt,
        source,
        bot_day: cleanFxBotDay(botDay),
      });
      if (result === 'duplicate') return;
    } catch (error) {
      // The memory cache still holds the fresh rates for this process.
      this.logger.warn(
        `fx_rate_snapshot_save_failed base=${key} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  private async alertColdFetchFailure(base: string): Promise<void> {
    const key = normalizeBase(base) || 'UNKNOWN';
    const now = new Date();
    // One email per base per Bangkok day: a sustained outage must not fan out
    // one alert per conversion.
    const occurrenceId = `fx-rate-fetch-failed:${bangkokDayKey(now)}:${key}`;
    if (this.alertedOccurrence.get(key) === occurrenceId) return;
    this.alertedOccurrence.set(key, occurrenceId);
    try {
      await this.opsAlerts.dispatch({
        event: 'ops.fx.rate_fetch_failed',
        occurrenceId,
        vars: {
          currency: key,
          occurredAt: now.toISOString(),
        },
      });
    } catch {
      // OpsAlertService never throws; this is belt-and-braces so a wiring
      // mistake cannot break ingest.
    }
  }
}
