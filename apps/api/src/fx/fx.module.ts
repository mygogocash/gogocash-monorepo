import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { BotFxOutageService } from './bot-fx-outage.service';
import { FX_PORT_PROVIDER } from './fx.mongo.adapter';
import { FallbackFxRefusalAlertService } from './fallback-fx-refusal-alert.service';
import { FxRateStoreService } from './fx-rate-store.service';
import {
  FxRateSnapshot,
  FxRateSnapshotSchema,
} from './schemas/fx-rate-snapshot.schema';
import {
  FxSourceHealth,
  FxSourceHealthSchema,
} from './schemas/fx-source-health.schema';

/**
 * #3097 — shared FX last-good persistence.
 *
 * Nothing injects `FxRateStoreService`: on boot it registers itself onto the
 * plain `utils/helper` FX helpers, so Involve ingest, Withdraw and every other
 * helper caller see the same Mongo-backed rates after a deploy. The worker
 * boots the same AppModule, so the scheduled purchase pulls are covered too.
 *
 * `BotFxOutageService` registers the same way onto `bot-fx-rates.ts` and raises the ops alert when the Bank of Thailand rate has failed for a whole day.
 *
 * `FallbackFxRefusalAlertService` registers onto `fallback-fx-sanity.ts` and raises the ops alert, once per currency, when one currency's exchangerate-api.com rates have been refused as implausible for 6 hours (#5869 review R7, #5907 review L1).
 */
@Module({
  imports: [
    DataAccessModule,
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: FxRateSnapshot.name, schema: FxRateSnapshotSchema },
      { name: FxSourceHealth.name, schema: FxSourceHealthSchema },
    ]),
  ],
  providers: [
    FX_PORT_PROVIDER,
    FxRateStoreService,
    BotFxOutageService,
    FallbackFxRefusalAlertService,
  ],
})
export class FxModule {}
