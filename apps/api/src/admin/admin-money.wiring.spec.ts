import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  ADMIN_MONEY_PORT_PROVIDER,
  MongoAdminMoneyAdapter,
} from './admin-money.mongo.adapter';
import { AdminMoneyPort } from './admin-money.port';
import { PostgresAdminMoneyAdapter } from './admin-money.postgres.adapter';
import { AdminModule } from './admin.module';
import { FakeAdminMoneyStore } from './testing/fake-admin-money-models';

/**
 * #6405 Part 32: AdminModule provides the admin money port on MongoDB.
 * Nothing injects it until Part 33 moves the money half of `AdminService`
 * onto it, and CI boots no Nest app against a database, so the wiring is
 * pinned here. Each model token gets its own stand-in, which logs its own
 * model's name, so a crossed `@InjectModel` sends a call to another model
 * and fails here. The terms history model stays optional, as it is on the
 * service.
 */
describe('AdminMoneyPort wiring (#6405 Part 32)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the factory port provider in AdminModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      ADMIN_MONEY_PORT_PROVIDER,
    );
    expect(ADMIN_MONEY_PORT_PROVIDER).toEqual({
      provide: AdminMoneyPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: getModelToken(FeeRate.name), optional: true },
        { token: getModelToken(BrandTermsVersion.name), optional: true },
      ],
    });
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(FeeRate.name));
    expect(tokens).toContain(getModelToken(BrandTermsVersion.name));
  });

  it('resolves the port with each model in its place, the terms history optional', async () => {
    const store = FakeAdminMoneyStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_MONEY_PORT_PROVIDER,
        { provide: getModelToken(FeeRate.name), useValue: store.feeRateModel },
        {
          provide: getModelToken(BrandTermsVersion.name),
          useValue: store.termsModel,
        },
      ],
    }).compile();

    const port = moduleRef.get(AdminMoneyPort);
    expect(port).toBeInstanceOf(MongoAdminMoneyAdapter);
    await expect(port.listFeeRates()).resolves.toEqual([]);
    expect(store.calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      'FeeRate.find',
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoAdminMoneyAdapter),
    ).toEqual([1]);

    const withoutTermsRef = await Test.createTestingModule({
      providers: [
        ADMIN_MONEY_PORT_PROVIDER,
        { provide: getModelToken(FeeRate.name), useValue: store.feeRateModel },
      ],
    }).compile();
    expect(withoutTermsRef.get(AdminMoneyPort)).toBeInstanceOf(
      MongoAdminMoneyAdapter,
    );

    await expect(
      Test.createTestingModule({
        providers: [ADMIN_MONEY_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(/FeeRate Mongoose model is required/);
  });

  it('resolves PostgresAdminMoneyAdapter when DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';

      const pgModule = await Test.createTestingModule({
        providers: [
          ADMIN_MONEY_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      try {
        expect(pgModule.get(AdminMoneyPort)).toBeInstanceOf(
          PostgresAdminMoneyAdapter,
        );
      } finally {
        await pgModule.close();
      }

      await expect(
        Test.createTestingModule({
          providers: [ADMIN_MONEY_PORT_PROVIDER],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });
});
