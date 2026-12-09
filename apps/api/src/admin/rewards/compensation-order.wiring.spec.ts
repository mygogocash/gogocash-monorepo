import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { AdminModule } from '../admin.module';
import {
  COMPENSATION_ORDER_PORT_PROVIDER,
  MongoCompensationOrderAdapter,
} from './compensation-order.mongo.adapter';
import { CompensationOrderPort } from './compensation-order.port';
import { PostgresCompensationOrderAdapter } from './compensation-order.postgres.adapter';
import { FakeCompensationOrderStore } from './testing/fake-compensation-order-models';

/**
 * #6405 Part 17c: AdminModule provides the compensation order port on
 * MongoDB. Nothing injects it until Part 17c PR C moves the helper's reads
 * onto it, and CI boots no Nest app against a database, so the wiring is
 * pinned here. Each model token gets its own stand-in, which logs its own
 * model's name, so a crossed `@InjectModel` sends a read to another model
 * and fails here.
 */
describe('CompensationOrderPort wiring (#6405 Part 17c)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, AdminModule) as unknown[] | undefined) ?? [];

  it('lists the port provider and DataAccessModule in AdminModule', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      COMPENSATION_ORDER_PORT_PROVIDER,
    );
    expect(COMPENSATION_ORDER_PORT_PROVIDER.provide).toBe(
      CompensationOrderPort,
    );
  });

  it('resolves PostgresCompensationOrderAdapter when DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    try {
      const moduleRef = await Test.createTestingModule({
        providers: [
          COMPENSATION_ORDER_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(moduleRef.get(CompensationOrderPort)).toBeInstanceOf(
        PostgresCompensationOrderAdapter,
      );
      await moduleRef.close();

      await expect(
        Test.createTestingModule({
          providers: [
            COMPENSATION_ORDER_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });

  it('registers the four models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const name of [
      Offer.name,
      WalletAdjustment.name,
      Conversion.name,
      MissionOrder.name,
    ]) {
      expect(tokens).toContain(getModelToken(name));
    }
  });

  it('resolves the port with each model in its place', async () => {
    const store = FakeCompensationOrderStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        COMPENSATION_ORDER_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: store.offerModel },
        {
          provide: getModelToken(WalletAdjustment.name),
          useValue: store.walletAdjustmentModel,
        },
        {
          provide: getModelToken(Conversion.name),
          useValue: store.conversionModel,
        },
        {
          provide: getModelToken(MissionOrder.name),
          useValue: store.missionOrderModel,
        },
      ],
    }).compile();

    const port = moduleRef.get(CompensationOrderPort);
    expect(port).toBeInstanceOf(MongoCompensationOrderAdapter);
    const member = new Types.ObjectId('6417c1000000000000000001');
    await expect(port.findShopOffer(64170, 'involve')).resolves.toBeNull();
    await expect(
      port.findEarliestOrderCompensation(null, member, 'SYN-17C-0001'),
    ).resolves.toBeNull();
    await expect(
      port.findTrackedOrderRows(null, member, 'SYN-17C-0001'),
    ).resolves.toEqual([]);
    await expect(
      port.findOpenOrderClaim(null, member, 'SYN-17C-0001'),
    ).resolves.toBeNull();
    expect(store.calls.map((call) => `${call.model}.${call.method}`)).toEqual([
      'Offer.findOne',
      'WalletAdjustment.findOne',
      'Conversion.find',
      'MissionOrder.findOne',
    ]);
  });
});
