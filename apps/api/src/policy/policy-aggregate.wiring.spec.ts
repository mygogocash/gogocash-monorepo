import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Category } from 'src/offer/schemas/category.schema';

import {
  MongoPolicyAggregateAdapter,
  POLICY_AGGREGATE_PORT_PROVIDER,
} from './policy-aggregate.mongo.adapter';
import { PolicyAggregatePort } from './policy-aggregate.port';
import { PolicyAggregateService } from './policy-aggregate.service';
import { PolicyModule } from './policy.module';
import { PolicyCategorySource } from './schemas/policy-category-source.schema';
import { PolicyLifecycleCommand } from './schemas/policy-lifecycle-command.schema';
import { Policy } from './schemas/policy.schema';

/**
 * #6462 Part 12: the policy aggregate port is wired as production wires it.
 * `PolicyModule` lists the adapter and the port provider beside
 * `PolicyAggregateService`, and still registers the four models, which the
 * adapter and Part 13's half of the service inject. The service takes the
 * port as its last argument, not as `@Optional()`, so a module without the
 * provider fails to boot. The adapter gets its connection and each model by
 * its own token: each token has its own stand-in, which answers only its own
 * model's reads, so a crossed token sends a read to another stand-in and
 * fails here.
 */

const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

const MODELS = [
  Category.name,
  Policy.name,
  PolicyLifecycleCommand.name,
  PolicyCategorySource.name,
] as const;

/** A model stand-in whose reads say which model answered. */
function standIn(model: string, seen: string[]) {
  const query = (method: string) => {
    seen.push(`${model}.${method}`);
    const chain = {
      lean: () => chain,
      session: () => chain,
      then: (resolve: (value: unknown) => unknown) =>
        resolve({ _id: 'row', model }),
    };
    return chain;
  };
  return { findOne: () => query('findOne') };
}

/** A connection stand-in whose `hello` names itself. */
function connectionStandIn(seen: string[]) {
  return {
    db: {
      admin: () => ({
        command: async (command: Record<string, unknown>) => {
          seen.push(`connection.${Object.keys(command).join()}`);
          return { setName: 'rs0', logicalSessionTimeoutMinutes: 30 };
        },
      }),
    },
  };
}

describe("the policy aggregate port's wiring (#6462 Part 12)", () => {
  it('lists the adapter, the port provider and the service in PolicyModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PolicyModule,
    ) as unknown[];
    expect(providers).toEqual(
      expect.arrayContaining([
        MongoPolicyAggregateAdapter,
        POLICY_AGGREGATE_PORT_PROVIDER,
        PolicyAggregateService,
      ]),
    );
    expect(POLICY_AGGREGATE_PORT_PROVIDER).toEqual({
      provide: PolicyAggregatePort,
      useExisting: MongoPolicyAggregateAdapter,
    });
  });

  it('keeps the four models registered in PolicyModule', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      PolicyModule,
    ) as Array<{ providers?: Array<{ provide?: unknown }> }>;
    const registered = imports.flatMap((entry) =>
      (entry.providers ?? []).map((provider) => provider.provide),
    );
    expect(registered).toEqual(
      expect.arrayContaining(MODELS.map((name) => getModelToken(name))),
    );
  });

  it('gives PolicyAggregateService the port as its last argument, by its type, and not as optional', () => {
    const types = Reflect.getMetadata(
      'design:paramtypes',
      PolicyAggregateService,
    ) as unknown[];
    expect(types).toHaveLength(12);
    expect(types[11]).toBe(PolicyAggregatePort);
    expect(
      declaredOf(PolicyAggregateService).map((declared) => declared.index),
    ).not.toContain(11);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, PolicyAggregateService) ??
        []) as number[],
    ).toEqual([10]);
  });

  it('refuses to build PolicyAggregateService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [PolicyAggregateService] })
        .useMocker((token) => (token === PolicyAggregatePort ? undefined : {}))
        .compile(),
    ).rejects.toThrow(/PolicyAggregatePort/);
  });

  it("injects the adapter's connection and four models by their own tokens, in order", () => {
    expect(
      declaredOf(MongoPolicyAggregateAdapter).map((declared) => declared.param),
    ).toEqual([
      getConnectionToken(),
      ...MODELS.map((name) => getModelToken(name)),
    ]);
  });

  it('sends each read to its own model and the probe to the connection, through the service and the port', async () => {
    const seen: string[] = [];
    const moduleRef = await Test.createTestingModule({
      providers: [
        PolicyAggregateService,
        MongoPolicyAggregateAdapter,
        POLICY_AGGREGATE_PORT_PROVIDER,
        { provide: getConnectionToken(), useValue: connectionStandIn(seen) },
        ...MODELS.map((name) => ({
          provide: getModelToken(name),
          useValue: standIn(name, seen),
        })),
      ],
    })
      .useMocker(() => ({}))
      .compile();

    const port = moduleRef.get(PolicyAggregatePort);
    expect(port).toBe(moduleRef.get(MongoPolicyAggregateAdapter));

    await expect(
      moduleRef.get(PolicyAggregateService).getTransactionCapability(true),
    ).resolves.toEqual({ supported: true, topology: 'replica-set' });
    const id = '646212000000000000000c01';
    expect(await port.activeCategory(id)).toEqual({
      _id: 'row',
      model: Category.name,
    });
    expect(await port.categoryPolicy(id)).toEqual({
      _id: 'row',
      model: Policy.name,
    });
    expect(await port.commandByRequestKey('wiring-key', null)).toEqual({
      _id: 'row',
      model: PolicyLifecycleCommand.name,
    });
    expect(await port.tombstonedSource('wiring source', null)).toEqual({
      _id: 'row',
      model: PolicyCategorySource.name,
    });
    expect(seen).toEqual([
      'connection.hello',
      'Category.findOne',
      'Policy.findOne',
      'PolicyLifecycleCommand.findOne',
      'PolicyCategorySource.findOne',
    ]);
  });
});
