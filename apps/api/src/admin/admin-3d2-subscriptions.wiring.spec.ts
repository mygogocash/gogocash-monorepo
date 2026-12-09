import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { SubscriptionPlan } from './subscriptions/schemas/subscription-plan.schema';
import { Subscription } from './subscriptions/schemas/subscription.schema';
import {
  MongoSubscriptionPlansAdapter,
  SUBSCRIPTION_PLANS_PORT_PROVIDER,
} from './subscriptions/subscription-plans.mongo.adapter';
import { SubscriptionPlansPort } from './subscriptions/subscription-plans.port';
import { PostgresSubscriptionPlansAdapter } from './subscriptions/subscription-plans.postgres.adapter';
import {
  MongoSubscriptionsAdapter,
  SUBSCRIPTIONS_PORT_PROVIDER,
} from './subscriptions/subscriptions.mongo.adapter';
import { SubscriptionsPort } from './subscriptions/subscriptions.port';
import { PostgresSubscriptionsAdapter } from './subscriptions/subscriptions.postgres.adapter';

describe('Admin Wave 3D-2 subscriptions DI store switch', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  const fakePool = {
    query: jest.fn(),
    connect: jest.fn(),
    end: jest.fn(),
  } as unknown as Pool;

  async function compileWith(poolValue: Pool | null | undefined) {
    return Test.createTestingModule({
      providers: [
        SUBSCRIPTION_PLANS_PORT_PROVIDER,
        SUBSCRIPTIONS_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: poolValue },
        { provide: getModelToken(SubscriptionPlan.name), useValue: {} },
        { provide: getModelToken(Subscription.name), useValue: {} },
      ],
    }).compile();
  }

  it('provides Mongo adapters when DATA_STORE is unset or mongo, even without POSTGRES_POOL', async () => {
    delete process.env.DATA_STORE;
    const defaultRef = await compileWith(null);
    expect(defaultRef.get(SubscriptionPlansPort)).toBeInstanceOf(
      MongoSubscriptionPlansAdapter,
    );
    expect(defaultRef.get(SubscriptionsPort)).toBeInstanceOf(
      MongoSubscriptionsAdapter,
    );
    await defaultRef.close();

    process.env.DATA_STORE = 'mongo';
    const mongoRef = await compileWith(undefined);
    expect(mongoRef.get(SubscriptionPlansPort)).toBeInstanceOf(
      MongoSubscriptionPlansAdapter,
    );
    expect(mongoRef.get(SubscriptionsPort)).toBeInstanceOf(
      MongoSubscriptionsAdapter,
    );
    await mongoRef.close();
  });

  it('provides Postgres adapters when DATA_STORE=postgres and POSTGRES_POOL is present', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

    const pgRef = await compileWith(fakePool);
    expect(pgRef.get(SubscriptionPlansPort)).toBeInstanceOf(
      PostgresSubscriptionPlansAdapter,
    );
    expect(pgRef.get(SubscriptionsPort)).toBeInstanceOf(
      PostgresSubscriptionsAdapter,
    );
    await pgRef.close();
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

    await expect(compileWith(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });
});
