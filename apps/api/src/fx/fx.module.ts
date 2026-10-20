import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { FxRateStoreService } from './fx-rate-store.service';
import {
  FxRateSnapshot,
  FxRateSnapshotSchema,
} from './schemas/fx-rate-snapshot.schema';

/**
 * #3097 — shared FX last-good persistence.
 *
 * Nothing injects `FxRateStoreService`: on boot it registers itself onto the
 * plain `utils/helper` FX helpers, so Involve ingest, Withdraw and every other
 * helper caller see the same Mongo-backed rates after a deploy. The worker
 * boots the same AppModule, so the scheduled purchase pulls are covered too.
 */
@Module({
  imports: [
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: FxRateSnapshot.name, schema: FxRateSnapshotSchema },
    ]),
  ],
  providers: [FxRateStoreService],
})
export class FxModule {}
