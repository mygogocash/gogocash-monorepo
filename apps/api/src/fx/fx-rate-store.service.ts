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
import {
  configureFxRatePersistence,
  type FxRateSnapshotMeta,
} from './fx-rate-persistence';
import { EXCHANGERATE_API_SOURCE } from './fx-rate-provider.types';
import { FxRateSnapshot } from './schemas/fx-rate-snapshot.schema';

/**
 * #3097 — Mongo last-good FX table + ops alert when a cold fetch fails.
 *
 * Registers itself onto the plain `utils/helper` FX helpers at boot so every
 * existing `convertToUSD` / `convertToTHB` / `rateCurrencyUSD` caller gains
 * deploy-surviving rates without Nest injection at each call site.
 */
@Injectable()
export class FxRateStoreService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FxRateStoreService.name);

  constructor(
    @InjectModel(FxRateSnapshot.name)
    private readonly snapshotModel: Model<FxRateSnapshot>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  onModuleInit(): void {
    configureFxRatePersistence({
      loadLastGood: (base) => this.loadLastGood(base),
      saveLastGood: (base, rates, meta) => this.saveLastGood(base, rates, meta),
      onColdFetchFailure: (base) => {
        void this.alertColdFetchFailure(base);
      },
    });
  }

  onModuleDestroy(): void {
    configureFxRatePersistence(null);
  }

  async loadLastGood(base: string): Promise<Record<string, number> | null> {
    const key = normalizeBase(base);
    if (!key) return null;
    try {
      const doc = await this.snapshotModel.findById(key).lean().exec();
      const rates = doc?.rates;
      if (!rates || typeof rates !== 'object') return null;
      const cleaned: Record<string, number> = {};
      for (const [code, value] of Object.entries(rates)) {
        const n = Number(value);
        if (Number.isFinite(n) && n > 0) cleaned[code] = n;
      }
      return Object.keys(cleaned).length > 0 ? cleaned : null;
    } catch (error) {
      this.logger.warn(
        `fx_rate_snapshot_load_failed base=${key} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
      return null;
    }
  }

  async saveLastGood(
    base: string,
    rates: Record<string, number>,
    meta?: FxRateSnapshotMeta,
  ): Promise<void> {
    const key = normalizeBase(base);
    if (!key) return;
    const source = meta?.source?.trim() || EXCHANGERATE_API_SOURCE;
    const period = meta?.period?.trim();
    const update: {
      $set: Record<string, unknown>;
      $unset?: Record<string, 1>;
    } = {
      $set: {
        rates,
        fetched_at: new Date(),
        source,
      },
    };
    if (period) {
      update.$set.period = period;
    } else {
      update.$unset = { period: 1 };
    }
    try {
      await this.snapshotModel
        .findByIdAndUpdate(key, update, { upsert: true })
        .exec();
    } catch (error) {
      // Persistence must never break pricing — memory cache still holds the
      // fresh rates for this process.
      this.logger.warn(
        `fx_rate_snapshot_save_failed base=${key} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }

  private async alertColdFetchFailure(base: string): Promise<void> {
    const key = normalizeBase(base) || 'UNKNOWN';
    try {
      await this.opsAlerts.dispatch({
        event: 'ops.fx.rate_fetch_failed',
        // One email per base per Bangkok day — a sustained outage must not
        // fan out one alert per conversion.
        occurrenceId: `fx-rate-fetch-failed:${bangkokDayKey(new Date())}:${key}`,
        vars: {
          currency: key,
          reason: 'upstream_unreachable_cold_cache',
          occurredAt: new Date().toISOString(),
        },
      });
    } catch {
      // OpsAlertService never throws; this is belt-and-braces so a wiring
      // mistake cannot break ingest.
    }
  }
}

function normalizeBase(base: string): string {
  return String(base ?? '')
    .trim()
    .toUpperCase();
}
