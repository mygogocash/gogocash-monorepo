import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminModule } from '../admin.module';
import {
  ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
  MongoAdminMoneyOperationsAdapter,
} from './admin-money-operations.mongo.adapter';
import { AdminMoneyOperationsPort } from './admin-money-operations.port';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
} from './schemas/admin-money-operation.schema';

/**
 * #6405 Part 3: AdminModule provides the money-operation journal port on
 * MongoDB. Nothing injects it until Part 4 moves AdminMoneyOperationsService
 * onto it, and CI boots no Nest app against a database, so the wiring is
 * pinned here.
 */
describe('AdminMoneyOperationsPort wiring (#6405 Part 3)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in AdminModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
    );
    expect(ADMIN_MONEY_OPERATIONS_PORT_PROVIDER).toEqual({
      provide: AdminMoneyOperationsPort,
      useClass: MongoAdminMoneyOperationsAdapter,
    });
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
  });

  it('resolves the port with the run model and the preview model each in its place', async () => {
    const runRow = { idempotency_key: 'k1' };
    const previewRow = { token: 'tok-1' };
    const reading = (row: unknown) => ({
      findOne: jest.fn(() => ({ lean: () => ({ exec: async () => row }) })),
    });
    const runs = reading(runRow);
    const previews = reading(previewRow);
    const moduleRef = await Test.createTestingModule({
      providers: [
        ADMIN_MONEY_OPERATIONS_PORT_PROVIDER,
        { provide: getModelToken(AdminMoneyOperation.name), useValue: runs },
        {
          provide: getModelToken(AdminMoneyOperationPreview.name),
          useValue: previews,
        },
      ],
    }).compile();

    const port = moduleRef.get(AdminMoneyOperationsPort);

    expect(port).toBeInstanceOf(MongoAdminMoneyOperationsAdapter);
    await expect(port.findRun('k1')).resolves.toBe(runRow);
    expect(runs.findOne).toHaveBeenCalledWith({ idempotency_key: 'k1' });
    await expect(port.findPreview('tok-1')).resolves.toBe(previewRow);
    expect(previews.findOne).toHaveBeenCalledWith({ token: 'tok-1' });
  });
});
