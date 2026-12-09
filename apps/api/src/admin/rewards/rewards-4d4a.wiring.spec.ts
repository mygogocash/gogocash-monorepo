import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

import { AdminModule } from '../admin.module';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  MongoRewardListAdapter,
  REWARD_LIST_PORT_PROVIDER,
} from './reward-list.mongo.adapter';
import { RewardListPort } from './reward-list.port';
import { PostgresRewardListAdapter } from './reward-list.postgres.adapter';
import {
  MongoScheduledRewardCancelAdapter,
  SCHEDULED_REWARD_CANCEL_PORT_PROVIDER,
} from './scheduled-reward-cancel.mongo.adapter';
import { ScheduledRewardCancelPort } from './scheduled-reward-cancel.port';
import { PostgresScheduledRewardCancelAdapter } from './scheduled-reward-cancel.postgres.adapter';
import {
  MongoScheduledRewardPayoutAdapter,
  SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER,
} from './scheduled-reward-payout.mongo.adapter';
import { ScheduledRewardPayoutPort } from './scheduled-reward-payout.port';
import { PostgresScheduledRewardPayoutAdapter } from './scheduled-reward-payout.postgres.adapter';

const { MODULE_METADATA } = require('@nestjs/common/constants') as {
  MODULE_METADATA: { IMPORTS: string; PROVIDERS: string };
};

describe('Wave 4D-4a rewards DI wiring', () => {
  const prevStore = process.env.DATA_STORE;
  const prevPg = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevPg === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPg;
  });

  it('registers DataAccessModule and all three FactoryProviders in AdminModule', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AdminModule,
    ) as unknown[];
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(REWARD_LIST_PORT_PROVIDER);
    expect(providers).toContain(SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER);
    expect(providers).toContain(SCHEDULED_REWARD_CANCEL_PORT_PROVIDER);
  });

  it('resolves Mongo adapters by default and Postgres adapters when DATA_STORE=postgres', () => {
    const fakeModel = { modelName: 'Fake' } as never;
    const fakeConn = {} as never;
    const fakeActivity = {} as never;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;

    expect(
      REWARD_LIST_PORT_PROVIDER.useFactory(
        null,
        fakeModel,
        fakeModel,
        fakeModel,
        fakeConn,
        fakeActivity,
        fakeModel,
        fakeModel,
        fakeModel,
      ),
    ).toBeInstanceOf(MongoRewardListAdapter);
    expect(
      SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER.useFactory(
        null,
        fakeModel,
        fakeModel,
        fakeModel,
        fakeModel,
        fakeConn,
        fakeActivity,
        fakeModel,
      ),
    ).toBeInstanceOf(MongoScheduledRewardPayoutAdapter);
    expect(
      SCHEDULED_REWARD_CANCEL_PORT_PROVIDER.useFactory(
        null,
        fakeModel,
        fakeModel,
        fakeConn,
        fakeActivity,
      ),
    ).toBeInstanceOf(MongoScheduledRewardCancelAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=require';

    expect(REWARD_LIST_PORT_PROVIDER.useFactory(fakePool)).toBeInstanceOf(
      PostgresRewardListAdapter,
    );
    expect(
      SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER.useFactory(fakePool),
    ).toBeInstanceOf(PostgresScheduledRewardPayoutAdapter);
    expect(
      SCHEDULED_REWARD_CANCEL_PORT_PROVIDER.useFactory(fakePool),
    ).toBeInstanceOf(PostgresScheduledRewardCancelAdapter);
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=require';

    expect(REWARD_LIST_PORT_PROVIDER.provide).toBe(RewardListPort);
    expect(SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER.provide).toBe(
      ScheduledRewardPayoutPort,
    );
    expect(SCHEDULED_REWARD_CANCEL_PORT_PROVIDER.provide).toBe(
      ScheduledRewardCancelPort,
    );
    expect(REWARD_LIST_PORT_PROVIDER.inject[0]).toEqual({
      token: POSTGRES_POOL,
      optional: true,
    });
    expect(() => REWARD_LIST_PORT_PROVIDER.useFactory(null)).toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
    expect(() =>
      SCHEDULED_REWARD_PAYOUT_PORT_PROVIDER.useFactory(undefined),
    ).toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    expect(() =>
      SCHEDULED_REWARD_CANCEL_PORT_PROVIDER.useFactory(null),
    ).toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    expect(randomBytes(4).length).toBe(4);
  });
});
