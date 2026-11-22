import { readFileSync } from 'node:fs';
import path from 'node:path';

import { OPTIONAL_DEPS_METADATA } from '@nestjs/common/constants';
import { MODULE_METADATA } from '@nestjs/common/constants';

import { MongoQuestTaskAwardsAdapter } from './quest-task-awards.mongo.adapter';
import { QUEST_TASK_AWARDS_PORT_PROVIDER } from './quest-task-awards.mongo.adapter';
import { QuestTaskAwardsPort } from './quest-task-awards.port';
import { QuestTaskEngineModule } from './quest-task-engine.module';
import { QuestTaskProgressService } from './quest-task-progress.service';

const PARAMTYPES_METADATA = 'design:paramtypes';

describe('quest-task awards behind the data-access layer (#6403 Part 9a)', () => {
  it('provides the awards port beside the progress service', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, QuestTaskEngineModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(QUEST_TASK_AWARDS_PORT_PROVIDER);
    expect(providers).toContain(QuestTaskProgressService);
  });

  it('injects the awards port as a required argument', () => {
    const params = (Reflect.getMetadata(
      PARAMTYPES_METADATA,
      QuestTaskProgressService,
    ) ?? []) as unknown[];
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      QuestTaskProgressService,
    ) ?? []) as number[];
    expect(params[0]).toBe(QuestTaskAwardsPort);
    expect(optional).not.toContain(0);
  });

  it('lists only the progress service file on the lint list', () => {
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
    expect(entries).toContain(
      'quest-task-engine/quest-task-progress.service.ts',
    );
    expect(entries).not.toContain('quest-task-engine');
  });

  it('keeps the brand-purchase exclusion on the award count', () => {
    const source = readFileSync(
      path.join(__dirname, 'quest-task-progress.service.ts'),
      'utf8',
    );
    expect(source).toContain("task_type: { $ne: 'brand_purchase' }");
  });

  it('does not call a model from the progress service', () => {
    const source = readFileSync(
      path.join(__dirname, 'quest-task-progress.service.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/InjectModel/);
    expect(source).not.toMatch(/this\.\w+Model\./);
  });

  it('sends a user read to the user model, not a crossed token', async () => {
    const calls: string[] = [];
    const stub = (model: string) =>
      new Proxy(
        {},
        {
          get(_target, prop) {
            return () => {
              calls.push(`${model}.${String(prop)}`);
              throw new Error(`${model}.${String(prop)}`);
            };
          },
        },
      );
    const adapter = new MongoQuestTaskAwardsAdapter(
      stub('quest') as never,
      stub('user') as never,
      stub('membership') as never,
      stub('point') as never,
      stub('ingestion') as never,
      stub('progress') as never,
      stub('contribution') as never,
      stub('conversion') as never,
      stub('claim') as never,
      stub('brand') as never,
    );
    await expect(
      adapter.userFindById('member', null, null, false),
    ).rejects.toThrow('user.findById');
    expect(calls).toEqual(['user.findById']);
  });
});
