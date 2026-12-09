import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';

import { MongoQuestOutboxAdapter } from './quest-outbox.mongo.adapter';
import { QuestOutboxPort } from './quest-outbox.port';
import { PostgresQuestOutboxAdapter } from './quest-outbox.postgres.adapter';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

/**
 * QuestOutbox for callers that must not import QuestTaskEngineModule.
 * It registers only the QuestOutbox model and exports the store-switched port (#6403
 * Part 1). Same shape as DailyCheckinDataModule.
 */
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
    ]),
  ],
  providers: [
    ...createStorePortProvider(
      QuestOutboxPort,
      MongoQuestOutboxAdapter,
      (pool) => new PostgresQuestOutboxAdapter(pool),
    ),
  ],
  exports: [QuestOutboxPort],
})
export class QuestOutboxDataModule {}
