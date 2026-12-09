import { readFileSync } from 'node:fs';
import path from 'node:path';

import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { AdminActivityEvent } from 'src/admin/activity/schemas/admin-activity-event.schema';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import { AdminModule } from '../admin.module';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  CATEGORY_ORDER_PORT_PROVIDER,
  MongoCategoryOrderAdapter,
} from './category-order.mongo.adapter';
import { CategoryOrderPort } from './category-order.port';
import { PostgresCategoryOrderAdapter } from './category-order.postgres.adapter';
import { CategoryOrderService } from './category-order.service';
import { FakeCategoryStore } from './testing/fake-category-store';

/**
 * #6402 Part 26: the category order port is wired as production wires it.
 * `AdminModule` lists the provider, the service takes the port and no longer
 * injects the Category model, and the adapter gets the model of its own
 * token: each token here has its own stand-in, which logs its own model's
 * name, so an `@InjectModel` pointed at another model (the audit log's, or
 * the offers', both registered beside it in `AdminModule`) sends its calls to
 * that stand-in and fails here.
 */
async function wired() {
  const category = new FakeCategoryStore(false, Category.name);
  const others = [AdminActivityEvent.name, Offer.name].map(
    (name) => new FakeCategoryStore(false, name),
  );
  const moduleRef = await Test.createTestingModule({
    providers: [
      CATEGORY_ORDER_PORT_PROVIDER,
      {
        provide: getModelToken(Category.name),
        useValue: category.categoryModel,
      },
      ...others.map((store) => ({
        provide: getModelToken(store.modelName),
        useValue: store.categoryModel,
      })),
    ],
  }).compile();
  const calls = () =>
    [category, ...others].flatMap((store) =>
      store.calls.map((call) => `${call.model}.${call.method}`),
    );
  return { port: moduleRef.get(CategoryOrderPort), calls };
}

const ID = '6426f2000000000000000001';

describe("the category order port's wiring (#6402 Part 26)", () => {
  it('lists the service and the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(CategoryOrderService);
    expect(providers).toContain(CATEGORY_ORDER_PORT_PROVIDER);
  });

  it('gives the service the port and the audit service, and no model', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      CategoryOrderService,
    ) as unknown[];
    expect(params).toEqual([CategoryOrderPort, AdminActivityService]);
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      CategoryOrderService,
    ) ?? []) as unknown[];
    expect(declared).toEqual([]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoCategoryOrderAdapter);
  });

  it.each([
    [
      'activeCategories',
      (port: CategoryOrderPort) => port.activeCategories(),
      'Category.find',
    ],
    [
      'setPositions',
      (port: CategoryOrderPort) => port.setPositions([ID]),
      'Category.bulkWrite',
    ],
  ])('%s reaches only the Category model', async (_name, call, reached) => {
    const { port, calls } = await wired();
    await call(port);
    expect(calls()).toEqual([reached]);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into the service again fails `lint:ci`. Read as the stage-1 audit reads
   * the list (`audit/stage-1-modules.ts`).
   */
  it("lists admin/category-order on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/category-order');
  });

  describe('DATA_STORE=postgres switching', () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;

    afterEach(() => {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    });

    it('resolves PostgresCategoryOrderAdapter when DATA_STORE=postgres and pool is present', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      const moduleRef = await Test.createTestingModule({
        providers: [
          CATEGORY_ORDER_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(moduleRef.get(CategoryOrderPort)).toBeInstanceOf(
        PostgresCategoryOrderAdapter,
      );
    });

    it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      await expect(
        Test.createTestingModule({
          providers: [CATEGORY_ORDER_PORT_PROVIDER],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  });
});
