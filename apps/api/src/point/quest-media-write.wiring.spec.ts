import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';

import { PointModule } from './point.module';
import {
  MongoQuestMediaWriteAdapter,
  QUEST_MEDIA_WRITE_PORT_PROVIDER,
} from './quest-media-write.mongo.adapter';
import { QuestMediaWritePort } from './quest-media-write.port';
import { QuestMediaWriteService } from './quest-media-write.service';

/**
 * #6403 Part 12b-2: the quest media writer reads and writes the command
 * journal and the quest only through `QuestMediaWritePort`. The service
 * requires the port, so a dropped provider fails at boot; these fail first,
 * in CI.
 */
describe('QuestMediaWritePort final wiring', () => {
  it('provides the write port on MongoDB beside QuestMediaWriteService', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(QUEST_MEDIA_WRITE_PORT_PROVIDER);
    expect(providers).toContain(QuestMediaWriteService);
    expect(QUEST_MEDIA_WRITE_PORT_PROVIDER).toEqual({
      provide: QuestMediaWritePort,
      useClass: MongoQuestMediaWriteAdapter,
    });
  });

  it('injects the port into QuestMediaWriteService as a required argument', () => {
    const params = (Reflect.getMetadata(
      PARAMTYPES_METADATA,
      QuestMediaWriteService,
    ) ?? []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      QuestMediaWriteService,
    ) ?? []) as number[];
    const at = params.indexOf(QuestMediaWritePort);
    expect([at >= 0, optional.includes(at)]).toEqual([true, false]);
  });

  it('injects no model into QuestMediaWriteService', () => {
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      QuestMediaWriteService,
    ) ?? []) as Array<{ param?: unknown }>;
    expect(declared.map((entry) => entry.param)).toEqual([]);
  });

  /**
   * The service's file is on the data-access layer's lint list alone, so a
   * model injected into it again fails `lint:ci`. Read as the stage-1 audit
   * reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists the write service's file alone on the data-access layer's lint list", () => {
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
    expect(entries).toContain('point/quest-media-write.service.ts');
    expect(entries).not.toContain('point');
  });
});
