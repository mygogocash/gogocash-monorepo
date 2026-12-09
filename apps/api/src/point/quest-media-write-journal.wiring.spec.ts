import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { PointModule } from './point.module';
import {
  MongoQuestMediaWriteAdapter,
  QUEST_MEDIA_WRITE_PORT_PROVIDER,
} from './quest-media-write.mongo.adapter';
import { QuestMediaWritePort } from './quest-media-write.port';
import { QuestMediaWriteService } from './quest-media-write.service';
import { Quest } from './schemas/quest.schema';
import { QuestMediaWriteCommand } from './schemas/quest-media-write-command.schema';

describe('QuestMediaWritePort wiring', () => {
  it('registers the MongoDB journal provider in PointModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PointModule,
    );
    expect(providers).toContain(QUEST_MEDIA_WRITE_PORT_PROVIDER);
    expect(QUEST_MEDIA_WRITE_PORT_PROVIDER).toMatchObject({
      provide: QuestMediaWritePort,
      useFactory: expect.any(Function),
    });
  });

  it('requires the journal port in QuestMediaWriteService', () => {
    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      QuestMediaWriteService,
    ) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      QuestMediaWriteService,
    ) ?? []) as number[];
    const at = params.indexOf(QuestMediaWritePort);
    expect([at >= 0, optional.includes(at)]).toEqual([true, false]);
  });

  it('injects the command and quest models into the journal adapter', () => {
    expect(
      Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoQuestMediaWriteAdapter,
      ),
    ).toEqual([
      { index: 1, param: getModelToken(Quest.name) },
      { index: 0, param: getModelToken(QuestMediaWriteCommand.name) },
    ]);
  });
});
