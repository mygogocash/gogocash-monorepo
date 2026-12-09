import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';

import { AdminModule } from '../admin.module';
import {
  MongoRewardsReadAdapter,
  REWARDS_READ_PORT_PROVIDER,
} from './rewards-read.mongo.adapter';
import { RewardsReadPort } from './rewards-read.port';
import { PostgresRewardsReadAdapter } from './rewards-read.postgres.adapter';

const DUMMY_POOL = {} as Pool;
const DUMMY_MODEL = {} as Record<string, unknown>;

describe('Admin Wave 4F-3 RewardsReadPort Postgres DI wiring', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it('registers DataAccessModule and REWARDS_READ_PORT_PROVIDER in AdminModule', () => {
    const imports =
      (Reflect.getMetadata('imports', AdminModule) as unknown[]) ?? [];
    const providers =
      (Reflect.getMetadata('providers', AdminModule) as unknown[]) ?? [];

    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(REWARDS_READ_PORT_PROVIDER);
  });

  it('defaults to MongoRewardsReadAdapter when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    const mod = await Test.createTestingModule({
      providers: [
        REWARDS_READ_PORT_PROVIDER,
        {
          provide: getModelToken(WalletAdjustment.name),
          useValue: DUMMY_MODEL,
        },
        { provide: getModelToken(User.name), useValue: DUMMY_MODEL },
      ],
    }).compile();

    expect(mod.get(RewardsReadPort)).toBeInstanceOf(MongoRewardsReadAdapter);
    await mod.close();
  });

  it('wires PostgresRewardsReadAdapter without Mongoose models when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=require';
    const mod = await Test.createTestingModule({
      providers: [
        REWARDS_READ_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: DUMMY_POOL },
      ],
    }).compile();

    expect(mod.get(RewardsReadPort)).toBeInstanceOf(PostgresRewardsReadAdapter);
    await mod.close();
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=require';
    await expect(
      Test.createTestingModule({
        providers: [REWARDS_READ_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('fails closed when DATA_STORE is mongo and Mongoose models are missing', async () => {
    delete process.env.DATA_STORE;
    await expect(
      Test.createTestingModule({
        providers: [REWARDS_READ_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(
      'WalletAdjustment and User Mongoose models are required when DATA_STORE is mongo',
    );
  });
});
