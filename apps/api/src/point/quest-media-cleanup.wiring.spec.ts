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
  MongoQuestMediaCleanupAdapter,
  QUEST_MEDIA_CLEANUP_PORT_PROVIDER,
} from './quest-media-cleanup.mongo.adapter';
import { QuestMediaCleanupPort } from './quest-media-cleanup.port';
import { QuestMediaCleanupService } from './quest-media-cleanup.service';
import { Quest } from './schemas/quest.schema';
import { QuestMediaCleanup } from './schemas/quest-media-cleanup.schema';
import { QuestMediaWriteCommand } from './schemas/quest-media-write-command.schema';

/**
 * #6403 Part 12a: the media clean-up journal reads and writes only through
 * `QuestMediaCleanupPort`. The service requires the port, so a dropped
 * provider fails at boot; these fail first, in CI.
 */
describe('QuestMediaCleanupPort wiring', () => {
  it('provides the clean-up port on MongoDB beside QuestMediaCleanupService', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(QUEST_MEDIA_CLEANUP_PORT_PROVIDER);
    expect(providers).toContain(QuestMediaCleanupService);
    expect(QUEST_MEDIA_CLEANUP_PORT_PROVIDER).toEqual({
      provide: QuestMediaCleanupPort,
      useClass: MongoQuestMediaCleanupAdapter,
    });
  });

  it('injects the port into QuestMediaCleanupService as a required argument', () => {
    const params = (Reflect.getMetadata(
      PARAMTYPES_METADATA,
      QuestMediaCleanupService,
    ) ?? []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      QuestMediaCleanupService,
    ) ?? []) as number[];
    const at = params.indexOf(QuestMediaCleanupPort);
    expect([at >= 0, optional.includes(at)]).toEqual([true, false]);
  });

  it('injects no model into QuestMediaCleanupService', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      QuestMediaCleanupService,
    ) ?? []) as Array<{ param?: unknown }>;
    expect(declared.map((entry) => entry.param)).toEqual([]);
  });

  it('injects the clean-up, command and quest models into the adapter, in that order', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      MongoQuestMediaCleanupAdapter,
    ) ?? []) as Array<{ index: number; param: unknown }>;
    expect(
      [...declared]
        .sort((a, b) => a.index - b.index)
        .map((entry) => entry.param),
    ).toEqual([
      getModelToken(QuestMediaCleanup.name),
      getModelToken(QuestMediaWriteCommand.name),
      getModelToken(Quest.name),
    ]);
  });

  /**
   * The service's file is on the data-access layer's lint list alone, so a
   * model injected into it again fails `lint:ci`. Read as the stage-1 audit
   * reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists the clean-up service's file alone on the data-access layer's lint list", () => {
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
    expect(entries).toContain('point/quest-media-cleanup.service.ts');
    expect(entries).not.toContain('point');
  });
});
