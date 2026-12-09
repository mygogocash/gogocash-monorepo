import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { LEASE_PORT_PROVIDER } from 'src/data-access/lease.mongo.adapter';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  DefaultQuestFxRateProvider,
  QUEST_FX_RATE_PROVIDER,
} from 'src/quest-task-engine/quest-fx-rate.provider';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';

import { QuestPrizeConfirmationService } from './quest-prize-confirmation.service';
import { MongoQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.mongo.adapter';
import { QuestProvisionalScoreBoardPort } from './quest-provisional-score.board.port';
import { PostgresQuestProvisionalScoreBoardAdapter } from './quest-provisional-score.board.postgres.adapter';
import { QuestProvisionalScoreCoordinator } from './quest-provisional-score.coordinator';
import { MongoQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.mongo.adapter';
import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import { PostgresQuestProvisionalScoreEngineAdapter } from './quest-provisional-score.engine.postgres.adapter';
import { QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER } from './quest-provisional-score.queue.mongo.adapter';
import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';
import { QuestProvisionalScoreService } from './quest-provisional-score.service';
import { QuestProvisionalScoreWorker } from './quest-provisional-score.worker';
import { QuestProvisionalScoreStartupGuard } from './quest-provisional-score.startup';
import { QuestProvisionalScorePointRefresh } from './quest-provisional-score.point-refresh';
import {
  QuestConversionScoreEvent,
  QuestConversionScoreEventSchema,
} from './schemas/quest-conversion-score-event.schema';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateSchema,
} from './schemas/quest-conversion-score-state.schema';
import {
  QuestProvisionalScoreJob,
  QuestProvisionalScoreJobSchema,
} from './schemas/quest-provisional-score-job.schema';
import {
  QuestProvisionalScoreLease,
  QuestProvisionalScoreLeaseSchema,
} from './schemas/quest-provisional-score-lease.schema';
import {
  QuestUserScoreProjection,
  QuestUserScoreProjectionSchema,
} from './schemas/quest-user-score-projection.schema';

@Module({
  imports: [
    DataAccessModule,
    UserDataModule,
    MongooseModule.forFeature([
      { name: Quest.name, schema: QuestSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Point.name, schema: PointSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: User.name, schema: UserSchema },
      {
        name: QuestConversionScoreEvent.name,
        schema: QuestConversionScoreEventSchema,
      },
      {
        name: QuestConversionScoreState.name,
        schema: QuestConversionScoreStateSchema,
      },
      {
        name: QuestUserScoreProjection.name,
        schema: QuestUserScoreProjectionSchema,
      },
      {
        name: QuestProvisionalScoreJob.name,
        schema: QuestProvisionalScoreJobSchema,
      },
      {
        name: QuestProvisionalScoreLease.name,
        schema: QuestProvisionalScoreLeaseSchema,
      },
    ]),
  ],
  providers: [
    DefaultQuestFxRateProvider,
    {
      provide: QUEST_FX_RATE_PROVIDER,
      useExisting: DefaultQuestFxRateProvider,
    },
    LEASE_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    ...createStorePortProvider(
      QuestProvisionalScoreEnginePort,
      MongoQuestProvisionalScoreEngineAdapter,
      (pool) => new PostgresQuestProvisionalScoreEngineAdapter(pool),
    ),
    ...createStorePortProvider(
      QuestProvisionalScoreBoardPort,
      MongoQuestProvisionalScoreBoardAdapter,
      (pool) => new PostgresQuestProvisionalScoreBoardAdapter(pool),
    ),
    QUEST_PROVISIONAL_SCORE_QUEUE_PROVIDER,
    QuestProvisionalScoreCoordinator,
    QuestProvisionalScoreService,
    QuestProvisionalScoreReadService,
    QuestProvisionalScoreWorker,
    QuestProvisionalScorePointRefresh,
    QuestProvisionalScoreStartupGuard,
    QuestPrizeConfirmationService,
  ],
  exports: [
    QuestProvisionalScoreCoordinator,
    QuestProvisionalScoreService,
    QuestProvisionalScoreReadService,
    QuestPrizeConfirmationService,
  ],
})
export class QuestProvisionalScoreModule {}
