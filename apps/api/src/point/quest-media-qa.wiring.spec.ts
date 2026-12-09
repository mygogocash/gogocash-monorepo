import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { PointModule } from './point.module';
import {
  MongoQuestMediaQaAdapter,
  QUEST_MEDIA_QA_PORT_PROVIDER,
} from './quest-media-qa.mongo.adapter';
import { QuestMediaQaPort } from './quest-media-qa.port';
import { QuestMediaQaService } from './quest-media-qa.service';
import { Quest } from './schemas/quest.schema';
import { QuestMediaCleanup } from './schemas/quest-media-cleanup.schema';
import { QuestMediaWriteCommand } from './schemas/quest-media-write-command.schema';

/**
 * #6403 Part 12c: the quest media QA status and acceptance clean-up read and
 * write only through `QuestMediaQaPort`. The service requires the port, so a
 * dropped provider fails at boot; these fail first, in CI.
 */
describe('QuestMediaQaPort wiring', () => {
  it('provides the QA port on MongoDB beside QuestMediaQaService', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(QUEST_MEDIA_QA_PORT_PROVIDER);
    expect(providers).toContain(QuestMediaQaService);
    expect(QUEST_MEDIA_QA_PORT_PROVIDER).toMatchObject({
      provide: QuestMediaQaPort,
      useFactory: expect.any(Function),
    });
  });

  it('injects the port into QuestMediaQaService as a required argument', () => {
    const params = (Reflect.getMetadata(
      PARAMTYPES_METADATA,
      QuestMediaQaService,
    ) ?? []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      QuestMediaQaService,
    ) ?? []) as number[];
    const at = params.indexOf(QuestMediaQaPort);
    expect([at >= 0, optional.includes(at)]).toEqual([true, false]);
  });

  it('injects no model into QuestMediaQaService', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      QuestMediaQaService,
    ) ?? []) as Array<{ param?: unknown }>;
    expect(declared.map((entry) => entry.param)).toEqual([]);
  });

  it('injects the command, quest and clean-up models into the adapter, in that order', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      MongoQuestMediaQaAdapter,
    ) ?? []) as Array<{ index: number; param: unknown }>;
    expect(
      [...declared]
        .sort((a, b) => a.index - b.index)
        .map((entry) => entry.param),
    ).toEqual([
      getModelToken(QuestMediaWriteCommand.name),
      getModelToken(Quest.name),
      getModelToken(QuestMediaCleanup.name),
    ]);
  });

  /**
   * The service's file is on the data-access layer's lint list alone, so a
   * model injected into it again fails `lint:ci`. Read as the stage-1 audit
   * reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists the QA service's file alone on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('point/quest-media-qa.service.ts');
    expect(entries).not.toContain('point');
  });
});
