import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { ReferralClaim } from 'src/user/schemas/referral-claim.schema';
import { User } from 'src/user/schemas/user.schema';

import { MongoQuestTaskAwardsAdapter } from './quest-task-awards.mongo.adapter';
import { QUEST_TASK_AWARDS_PORT_PROVIDER } from './quest-task-awards.mongo.adapter';
import { QuestTaskAwardsPort } from './quest-task-awards.port';
import { QuestTaskEngineModule } from './quest-task-engine.module';
import { QuestTaskProgressService } from './quest-task-progress.service';
import { QuestContribution } from './schemas/quest-contribution.schema';
import { QuestConversionState } from './schemas/quest-conversion-state.schema';
import { QuestEventIngestion } from './schemas/quest-event-ingestion.schema';
import { QuestTaskProgress } from './schemas/quest-task-progress.schema';

const PARAMTYPES_METADATA = 'design:paramtypes';

/**
 * The tokens a class asks for in its constructor, in parameter order. Nest
 * lists them last parameter first (the parameter decorators run in that
 * order), so the list is sorted by `index`; compared as stored, an exchanged
 * pair would read as right.
 */
const injectedTokensOf = (cls: unknown): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
      index: number;
      param: unknown;
    }[]
  )
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((dep) => dep.param);

/** The model tokens the `forFeature` imports of the module provide. */
const registeredModelTokens = (): unknown[] =>
  (
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, QuestTaskEngineModule) ??
      []) as { providers?: { provide?: unknown }[] }[]
  ).flatMap((entry) =>
    (entry?.providers ?? []).map((provider) => provider?.provide),
  );

/**
 * The adapter's models in constructor order. Every spec that builds the
 * adapter by hand passes its models in this order, so this list and the
 * decorator tokens together pin which model each field reads.
 */
const ADAPTER_MODEL_TOKENS = [
  getModelToken(Quest.name),
  getModelToken(User.name),
  getModelToken(Membership.name),
  getModelToken(Point.name),
  getModelToken(QuestEventIngestion.name),
  getModelToken(QuestTaskProgress.name),
  getModelToken(QuestContribution.name),
  getModelToken(QuestConversionState.name),
  getModelToken(ReferralClaim.name),
  getModelToken(Brand.name),
];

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

  it('injects each model by its own token, the two optional ones included', () => {
    // #6921 fix round 1 (H1): Nest injects by these tokens. A crossed pair of
    // registered models boots, and the optional ReferralClaim and Brand pair
    // crossed fails no other spec while it turns off the #2819 C2 refusal.
    expect(injectedTokensOf(MongoQuestTaskAwardsAdapter)).toEqual(
      ADAPTER_MODEL_TOKENS,
    );
    expect(
      [
        ...((Reflect.getMetadata(
          OPTIONAL_DEPS_METADATA,
          MongoQuestTaskAwardsAdapter,
        ) ?? []) as number[]),
      ].sort((a, b) => a - b),
    ).toEqual([8, 9]);
  });

  it('registers every model the adapter injects, the optional ones included', () => {
    expect(registeredModelTokens()).toEqual(
      expect.arrayContaining(ADAPTER_MODEL_TOKENS),
    );
  });

  it('reads users through the second constructor argument', async () => {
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
