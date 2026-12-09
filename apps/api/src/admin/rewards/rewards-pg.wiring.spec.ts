import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { AdminModule } from '../admin.module';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  COMPENSATION_ORDER_PORT_PROVIDER,
  MongoCompensationOrderAdapter,
} from './compensation-order.mongo.adapter';
import { CompensationOrderPort } from './compensation-order.port';
import { PostgresCompensationOrderAdapter } from './compensation-order.postgres.adapter';
import {
  MongoRewardKeyReleaseAdapter,
  REWARD_KEY_RELEASE_PORT_PROVIDER,
} from './reward-key-release.mongo.adapter';
import { RewardKeyReleasePort } from './reward-key-release.port';
import { PostgresRewardKeyReleaseAdapter } from './reward-key-release.postgres.adapter';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from './schemas/reward-key.schema';
import { ScheduledReward } from './schemas/scheduled-reward.schema';

describe('AdminModule Rewards Postgres wiring (Wave 4C)', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('AdminModule imports DataAccessModule and registers both RewardKeyReleasePort and CompensationOrderPort providers', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        AdminModule,
      ) as unknown[]) ?? [];
    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        AdminModule,
      ) as unknown[]) ?? [];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(REWARD_KEY_RELEASE_PORT_PROVIDER);
    expect(providers).toContain(COMPENSATION_ORDER_PORT_PROVIDER);
  });

  it('defaults both ports to Mongo adapters when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    const moduleRef = await Test.createTestingModule({
      providers: [
        REWARD_KEY_RELEASE_PORT_PROVIDER,
        COMPENSATION_ORDER_PORT_PROVIDER,
        { provide: getModelToken(RewardKeyRelease.name), useValue: {} },
        { provide: getModelToken(RewardKeyRefusal.name), useValue: {} },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(Conversion.name), useValue: {} },
        { provide: getModelToken(WalletAdjustment.name), useValue: {} },
        { provide: getModelToken(ScheduledReward.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(MissionOrder.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(RewardKeyReleasePort)).toBeInstanceOf(
        MongoRewardKeyReleaseAdapter,
      );
      expect(moduleRef.get(CompensationOrderPort)).toBeInstanceOf(
        MongoCompensationOrderAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves both ports to Postgres adapters when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = { query: jest.fn() } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        REWARD_KEY_RELEASE_PORT_PROVIDER,
        COMPENSATION_ORDER_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    try {
      expect(moduleRef.get(RewardKeyReleasePort)).toBeInstanceOf(
        PostgresRewardKeyReleaseAdapter,
      );
      expect(moduleRef.get(CompensationOrderPort)).toBeInstanceOf(
        PostgresCompensationOrderAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it.each([
    ['RewardKeyReleasePort', REWARD_KEY_RELEASE_PORT_PROVIDER],
    ['CompensationOrderPort', COMPENSATION_ORDER_PORT_PROVIDER],
  ])(
    'fails closed on %s when DATA_STORE=postgres without POSTGRES_POOL',
    async (_label, provider) => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
      await expect(
        Test.createTestingModule({
          providers: [provider, { provide: POSTGRES_POOL, useValue: null }],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );
});
