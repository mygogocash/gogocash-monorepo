import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { QUEST_OUTBOX_PORT_PROVIDER } from './quest-outbox.mongo.adapter';
import { QuestOutboxPort } from './quest-outbox.port';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

/**
 * QuestOutbox for callers that must not import QuestTaskEngineModule.
 * It registers only the QuestOutbox model and exports the port (#6403
 * Part 1). Same shape as DailyCheckinDataModule.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
    ]),
  ],
  providers: [QUEST_OUTBOX_PORT_PROVIDER],
  exports: [QuestOutboxPort],
})
export class QuestOutboxDataModule {}
