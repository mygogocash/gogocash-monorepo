import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { AdminModule } from '../admin.module';
import {
  ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
  MongoAdminMoneyOperationsAdapter,
} from './admin-money-operations.mongo.adapter';
import { AdminMoneyOperationsPort } from './admin-money-operations.port';
import { PostgresAdminMoneyOperationsAdapter } from './admin-money-operations.postgres.adapter';
import { AdminMoneyOperationsService } from './admin-money-operations.service';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
} from './schemas/admin-money-operation.schema';

/**
 * #6405 Part 3: AdminModule provides the money-operation journal port on
 * MongoDB, and since Part 4a AdminMoneyOperationsService injects it in place
 * of the run and preview models. CI boots no Nest app against a database, so
 * the wiring is pinned here.
 */
describe('AdminMoneyOperationsPort wiring (#6405 Part 3)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the port provider and DataAccessModule in AdminModule and switches on DATA_STORE', async () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
    );
    expect(ADMIN_MONEY_OPERATIONS_PORT_PROVIDER).toMatchObject({
      provide: AdminMoneyOperationsPort,
      useFactory: expect.any(Function),
    });

    const prevStore = process.env.DATA_STORE;
    const prevPgUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://' +
        'user:placeholder@localhost:5432/test?sslmode=require';
      const pgMod = await Test.createTestingModule({
        providers: [
          ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
          {
            provide: POSTGRES_POOL,
            useValue: { query: jest.fn(), connect: jest.fn() },
          },
        ],
      }).compile();
      expect(pgMod.get(AdminMoneyOperationsPort)).toBeInstanceOf(
        PostgresAdminMoneyOperationsAdapter,
      );
      await pgMod.close();

      await expect(
        Test.createTestingModule({
          providers: [
            ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevPgUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevPgUrl;
    }
  });

  it('injects the port into AdminMoneyOperationsService as its first argument, and neither journal model', () => {
    const paramTypes = Reflect.getMetadata(
      'design:paramtypes',
      AdminMoneyOperationsService,
    ) as unknown[];
    const injectedTokens = (
      (Reflect.getMetadata('self:paramtypes', AdminMoneyOperationsService) ??
        []) as { param: unknown }[]
    ).map((entry) => entry.param);

    expect(paramTypes[0]).toBe(AdminMoneyOperationsPort);
    expect(injectedTokens).not.toContain(
      getModelToken(AdminMoneyOperation.name),
    );
    expect(injectedTokens).not.toContain(
      getModelToken(AdminMoneyOperationPreview.name),
    );
  });

  it('no longer injects any Mongoose model or connection token into AdminMoneyOperationsService (#6405 Part 4b / Wave 4D-2)', () => {
    const injectedTokens = (
      (Reflect.getMetadata('self:paramtypes', AdminMoneyOperationsService) ??
        []) as { param: unknown }[]
    ).map((entry) => entry.param);
    const adapterTokens = (
      (Reflect.getMetadata(
        'self:paramtypes',
        MongoAdminMoneyOperationsAdapter,
      ) ?? []) as { index: number; param: unknown }[]
    )
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.param);

    expect(injectedTokens).toEqual([]);
    expect(adapterTokens).toEqual([
      getModelToken(AdminMoneyOperation.name),
      getModelToken(AdminMoneyOperationPreview.name),
      getModelToken(Conversion.name),
      getModelToken(MissionOrder.name),
      getModelToken(User.name),
      getModelToken(UserMyCashback.name),
      getModelToken(Deeplink.name),
      getModelToken(Offer.name),
      getModelToken(Withdraw.name),
      getConnectionToken(),
    ]);
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );

    expect(tokens).toContain(getModelToken(AdminMoneyOperation.name));
    expect(tokens).toContain(getModelToken(AdminMoneyOperationPreview.name));
    // #6405 Part 4b: and the conversion and claim models it reads.
    expect(tokens).toContain(getModelToken(Conversion.name));
    expect(tokens).toContain(getModelToken(MissionOrder.name));
    expect(tokens).toContain(getModelToken(User.name));
    expect(tokens).toContain(getModelToken(UserMyCashback.name));
  });

  it('resolves the port with the run model and the preview model each in its place', async () => {
    const runRow = { idempotency_key: 'k1' };
    const previewRow = { token: 'tok-1' };
    const reading = (row: unknown) => ({
      findOne: jest.fn(() => ({ lean: () => ({ exec: async () => row }) })),
    });
    const runs = reading(runRow);
    const previews = reading(previewRow);
    // #6405 Part 4b: the conversion and claim models, each in its place.
    const conversionRow = { conversion_id: 7 };
    const conversions = reading(conversionRow);
    const claims = reading(null);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
        { provide: getModelToken(AdminMoneyOperation.name), useValue: runs },
        {
          provide: getModelToken(AdminMoneyOperationPreview.name),
          useValue: previews,
        },
        { provide: getModelToken(Conversion.name), useValue: conversions },
        { provide: getModelToken(MissionOrder.name), useValue: claims },
      ],
    }).compile();

    const port = moduleRef.get(AdminMoneyOperationsPort);

    expect(port).toBeInstanceOf(MongoAdminMoneyOperationsAdapter);
    await expect(port.findRun('k1')).resolves.toBe(runRow);
    expect(runs.findOne).toHaveBeenCalledWith({ idempotency_key: 'k1' });
    await expect(port.findPreview('tok-1')).resolves.toBe(previewRow);
    expect(previews.findOne).toHaveBeenCalledWith({ token: 'tok-1' });
    await expect(port.findConversion('7')).resolves.toBe(conversionRow);
    expect(conversions.findOne).toHaveBeenCalledWith({ conversion_id: '7' });
    expect(claims.findOne).not.toHaveBeenCalled();
  });
});
