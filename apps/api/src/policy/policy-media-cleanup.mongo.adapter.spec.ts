import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { CategoryIntegrityModule } from './category-integrity.module';
import {
  MongoPolicyMediaCleanupAdapter,
  POLICY_MEDIA_CLEANUP_CALLER_SESSION_PROVIDER,
} from './policy-media-cleanup.mongo.adapter';
import { PolicyMediaCleanupPort } from './policy-media-cleanup.port';
import { PolicyMediaCleanupCallerSession } from './policy-media-cleanup.session';
import { PolicyLifecycleCommand } from './schemas/policy-lifecycle-command.schema';
import { PolicyMediaCleanup } from './schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from './schemas/policy-media-write-command.schema';

/**
 * #6462 Part 5 (#6773 review L-1): the adapter's three model tokens. Every
 * other spec builds the adapter by hand, so a token exchanged, or one model
 * injected twice, would pass them all: the owner proofs would read the
 * wrong collection, or the journal would write to it.
 */

/**
 * The tokens a class asks for in its constructor, in parameter order. Nest
 * lists them last parameter first, so the list is sorted by `index`.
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

/** The model tokens the `forFeature` modules in the module's imports provide. */
const registeredModelTokens = (): Set<unknown> =>
  new Set(
    (
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, CategoryIntegrityModule) ??
        []) as { providers?: { provide?: unknown }[] }[]
    ).flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    ),
  );

const MODELS = [
  PolicyMediaCleanup.name,
  PolicyLifecycleCommand.name,
  PolicyMediaWriteCommand.name,
];

describe('MongoPolicyMediaCleanupAdapter wiring (#6462 Part 5)', () => {
  it('asks for the cleanup, lifecycle command and media write command models, in that order', () => {
    expect(injectedTokensOf(MongoPolicyMediaCleanupAdapter)).toEqual(
      MODELS.map((name) => getModelToken(name)),
    );
  });

  it('the category integrity module registers all three models', () => {
    const registered = registeredModelTokens();
    for (const name of MODELS) {
      expect(registered).toContain(getModelToken(name));
    }
  });

  it('Nest gives each model its own field, behind the port and the session bridge', async () => {
    // One stand-in per model name, so a field holding the wrong model, or
    // the same model as another field, can be told apart.
    const moduleRef = await Test.createTestingModule({
      providers: [
        MongoPolicyMediaCleanupAdapter,
        {
          provide: PolicyMediaCleanupPort,
          useExisting: MongoPolicyMediaCleanupAdapter,
        },
        POLICY_MEDIA_CLEANUP_CALLER_SESSION_PROVIDER,
        ...MODELS.map((name) => ({
          provide: getModelToken(name),
          useValue: { __model: name },
        })),
      ],
    }).compile();
    const adapter = moduleRef.get(PolicyMediaCleanupPort);
    expect(adapter).toBeInstanceOf(MongoPolicyMediaCleanupAdapter);
    expect(moduleRef.get(PolicyMediaCleanupCallerSession)).toBe(adapter);
    const fields = adapter as unknown as Record<string, unknown>;
    expect(fields.cleanupModel).toEqual({ __model: PolicyMediaCleanup.name });
    expect(fields.lifecycleCommandModel).toEqual({
      __model: PolicyLifecycleCommand.name,
    });
    expect(fields.writeCommandModel).toEqual({
      __model: PolicyMediaWriteCommand.name,
    });
  });
});
