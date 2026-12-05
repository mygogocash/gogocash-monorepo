import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  ADMIN_CATEGORY_PORT_PROVIDER,
  MongoAdminCategoryAdapter,
} from './admin-category.mongo.adapter';
import { AdminCategoryPort } from './admin-category.port';
import { AdminModule } from './admin.module';
import { AdminService } from './admin.service';
import { FakeCategoryStore } from './testing/fake-admin-category-models';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6402 Part 28: the admin category port is wired as production wires it.
 * `AdminModule` (and the recorded offer routes' module, which the category
 * recordings boot) lists the provider; `AdminService` takes the port in the
 * Category model's place (index 9), so no positional argument moves and the
 * service keeps its 39 arguments, and not as `@Optional()`, so a module
 * without the provider fails to boot; the service no longer injects the
 * Category model. The adapter gets the Category model by its own token: the
 * module here gives each neighbouring model token a stand-in of its own that
 * refuses every call, so a crossed `@InjectModel` sends a call to another
 * stand-in and fails here.
 */
const ID = '6428fc000000000000000001';

/** A model stand-in that refuses every call: the token was crossed. */
function crossed(model: string) {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        return () => {
          throw new Error(`the ${model} model was reached for ${key}`);
        };
      },
    },
  );
}

async function wired() {
  const store = FakeCategoryStore.working();
  store.insert([
    {
      _id: new Types.ObjectId(ID),
      name: 'Synthetic Category',
      lifecycle_status: 'active',
      revision: 1,
    },
  ]);
  const moduleRef = await Test.createTestingModule({
    providers: [
      ADMIN_CATEGORY_PORT_PROVIDER,
      { provide: getModelToken(Category.name), useValue: store.categoryModel },
      ...[Brand.name, Offer.name, Conversion.name].map((model) => ({
        provide: getModelToken(model),
        useValue: crossed(model),
      })),
    ],
  }).compile();
  return { port: moduleRef.get(AdminCategoryPort), store };
}

const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

describe("the admin category port's wiring (#6402 Part 28)", () => {
  it('lists the service and the port provider in AdminModule and in the recorded offer routes module', () => {
    for (const module of [AdminModule, AdminOfferRoutesRecordedModule]) {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        module,
      ) as unknown[];
      expect(providers).toContain(AdminService);
      expect(providers).toContain(ADMIN_CATEGORY_PORT_PROVIDER);
    }
  });

  it("gives AdminService the port in the Category model's place (index 9), once, of 40 arguments, and not as optional", () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    expect(params.indexOf(AdminCategoryPort)).toBe(9);
    // Part 19 appends the transaction runner: 39 arguments became 40.
    expect(params.length).toBe(40);
    expect(params.filter((param) => param === AdminCategoryPort)).toHaveLength(
      1,
    );
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      AdminService,
    ) ?? []) as number[];
    expect(optional).not.toContain(9);
  });

  it('no longer injects the Category model into AdminService, and keeps its neighbours at their indexes (Brand 8, Conversion 10)', () => {
    const declared = declaredOf(AdminService);
    expect(
      declared.find((d) => d.param === getModelToken(Category.name)),
    ).toBeUndefined();
    expect(declared.find((d) => d.index === 9)).toBeUndefined();
    expect(
      declared.find((d) => d.param === getModelToken(Brand.name))?.index,
    ).toBe(8);
    expect(
      declared.find((d) => d.param === getModelToken(Conversion.name))?.index,
    ).toBe(10);
  });

  it('refuses to build AdminService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [AdminService] })
        // Every other dependency gets a stand-in; the port none, so Nest
        // throws its own "can't resolve" error for it.
        .useMocker((token) => (token === AdminCategoryPort ? undefined : {}))
        .compile(),
    ).rejects.toThrow(/AdminCategoryPort/);
  });

  it("injects the adapter's one model by its own token, not as optional", () => {
    expect(declaredOf(MongoAdminCategoryAdapter).map((d) => d.param)).toEqual([
      getModelToken(Category.name),
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoAdminCategoryAdapter),
    ).toBeUndefined();
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoAdminCategoryAdapter);
  });

  const outside: Array<
    [string, (port: AdminCategoryPort) => Promise<unknown>, string]
  > = [
    ['storedCategory', (p) => p.storedCategory(ID), 'findById'],
    ['categoryToEdit', (p) => p.categoryToEdit(ID), 'findById'],
    [
      'saveLegacyCategory',
      (p) =>
        p.saveLegacyCategory(ID, {
          image: 'https://media.example.invalid/a.png',
          banner: 'https://media.example.invalid/b.png',
        }),
      'findByIdAndUpdate',
    ],
    ['committedCategory', (p) => p.committedCategory(ID), 'findById'],
  ];
  it.each(outside)(
    '%s reaches only the Category model',
    async (_name, call, method) => {
      const { port, store } = await wired();
      await call(port);
      expect(store.calls.map((entry) => entry.method)).toEqual([method]);
    },
  );

  const inRun: Array<
    [
      string,
      (port: AdminCategoryPort, tx: TransactionToken) => Promise<unknown>,
      string,
    ]
  > = [
    [
      'activeCategoryInRun',
      (p, tx) => p.activeCategoryInRun(ID, tx),
      'findOne',
    ],
    [
      'saveCategoryAtRevision',
      (p, tx) =>
        p.saveCategoryAtRevision(
          ID,
          1,
          { image: 'https://media.example.invalid/c.png' },
          tx,
        ),
      'findOneAndUpdate',
    ],
  ];
  it.each(inRun)(
    '%s in a run reaches only the Category model',
    async (_name, call, method) => {
      const { port, store } = await wired();
      await new MongoTransactionAdapter(store.connection as never).run((tx) =>
        call(port, tx),
      );
      expect(store.calls.map((entry) => entry.method)).toEqual([method]);
    },
  );
});
