import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Category } from 'src/offer/schemas/category.schema';

import { MongoPolicyAdapter } from './policy.mongo.adapter';
import { PolicyModule } from './policy.module';
import { PolicyPort } from './policy.port';
import { PolicyService } from './policy.service';
import { Policy } from './schemas/policy.schema';

/**
 * #6462 Part 11: the policy port is wired as production wires it.
 * `PolicyModule` lists the adapter and the port provider beside
 * `PolicyService`, and still registers the Policy and Category models, which
 * the services Parts 12 and 13 move still inject. `PolicyService` takes the
 * port as its only argument, not as `@Optional()`, so a module without the
 * provider fails to boot. The adapter gets each model by its own token: each
 * token has its own stand-in, which answers only its own model's reads, so a
 * crossed `@InjectModel` sends a read to the other model and fails here.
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

const CATEGORY_HEX = '646211000000000000000b01';

/** A model stand-in whose reads answer only for `model`. */
function standIn(model: 'Policy' | 'Category', seen: string[]) {
  const query = (method: string, answer: unknown) => {
    seen.push(`${model}.${method}`);
    const chain = {
      lean: () => chain,
      session: () => chain,
      then: (resolve: (value: unknown) => unknown) => resolve(answer),
    };
    return chain;
  };
  return {
    exists: () =>
      query('exists', model === 'Category' ? { _id: CATEGORY_HEX } : null),
    findOne: () =>
      query(
        'findOne',
        model === 'Policy'
          ? { _id: new Types.ObjectId(), category_id: CATEGORY_HEX }
          : null,
      ),
  };
}

describe("the policy port's wiring (#6462 Part 11)", () => {
  it('lists the adapter, the port provider and the service in PolicyModule, and exports the service', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PolicyModule,
    ) as unknown[];
    expect(providers).toEqual(
      expect.arrayContaining([
        MongoPolicyAdapter,
        expect.objectContaining({ provide: PolicyPort }),
        PolicyService,
      ]),
    );
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, PolicyModule) as unknown[],
    ).toContain(PolicyService);
  });

  it('keeps the Policy and Category models registered in PolicyModule for the services not moved yet', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      PolicyModule,
    ) as Array<{ providers?: Array<{ provide?: unknown }> }>;
    const registered = imports.flatMap((entry) =>
      (entry.providers ?? []).map((provider) => provider.provide),
    );
    expect(registered).toEqual(
      expect.arrayContaining([
        getModelToken(Policy.name),
        getModelToken(Category.name),
      ]),
    );
  });

  it('gives PolicyService the port as its only argument, and not as optional', () => {
    expect(Reflect.getMetadata('design:paramtypes', PolicyService)).toEqual([
      PolicyPort,
    ]);
    expect(declaredOf(PolicyService)).toEqual([]);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, PolicyService) ??
        []) as number[],
    ).not.toContain(0);
  });

  it('refuses to build PolicyService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [PolicyService] }).compile(),
    ).rejects.toThrow(/PolicyPort/);
  });

  it("injects the adapter's two models by their own tokens, in order", () => {
    expect(declaredOf(MongoPolicyAdapter).map((d) => d.param)).toEqual([
      getModelToken(Policy.name),
      getModelToken(Category.name),
    ]);
  });

  it('reads the category from the Category model and the policy from the Policy model, through the service', async () => {
    const seen: string[] = [];
    const moduleRef = await Test.createTestingModule({
      providers: [
        PolicyService,
        MongoPolicyAdapter,
        { provide: PolicyPort, useExisting: MongoPolicyAdapter },
        {
          provide: getModelToken(Policy.name),
          useValue: standIn('Policy', seen),
        },
        {
          provide: getModelToken(Category.name),
          useValue: standIn('Category', seen),
        },
      ],
    }).compile();

    await expect(
      moduleRef.get(PolicyService).findByCategory(CATEGORY_HEX),
    ).resolves.toEqual(expect.objectContaining({ category_id: CATEGORY_HEX }));
    expect(seen).toEqual(['Category.exists', 'Policy.findOne']);
  });
});
