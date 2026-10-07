import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { FxRateStoreService } from './fx-rate-store.service';
import {
  FxRateSnapshot,
  FxRateSnapshotSchema,
} from './schemas/fx-rate-snapshot.schema';

/**
 * #3097 / #3009 — shared FX last-good persistence. Global so Involve ingest
 * and Withdraw both see the same Mongo-backed rates after a deploy, without
 * each feature module re-registering the snapshot collection. `source` and
 * optional BOT `period` are written on every snapshot.
 */
@Global()
@Module({
  imports: [
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: FxRateSnapshot.name, schema: FxRateSnapshotSchema },
    ]),
  ],
  providers: [FxRateStoreService],
  exports: [FxRateStoreService, MongooseModule],
})
export class FxModule {}
