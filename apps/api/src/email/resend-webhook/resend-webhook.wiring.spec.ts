import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Pool } from 'pg';
import { Resend } from 'resend';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { OpsAlertDelivery } from 'src/ops-alert/schemas/ops-alert-delivery.schema';
import { User } from 'src/user/schemas/user.schema';

import { RESEND_CLIENT } from '../resend.provider';
import { ResendWebhookModule } from './resend-webhook.module';
import { MongoResendWebhookAdapter } from './resend-webhook.mongo.adapter';
import { ResendWebhookPort } from './resend-webhook.port';
import { PostgresResendWebhookAdapter } from './resend-webhook.postgres.adapter';
import { ResendWebhookEvent } from './schemas/resend-webhook-event.schema';

describe('ResendWebhookModule DATA_STORE wiring', () => {
  const savedEnv = {
    DATA_STORE: process.env.DATA_STORE,
    POSTGRES_URL: process.env.POSTGRES_URL,
  };

  afterEach(() => {
    if (savedEnv.DATA_STORE === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedEnv.DATA_STORE;
    if (savedEnv.POSTGRES_URL === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedEnv.POSTGRES_URL;
  });

  function compileWith(poolValue: Pool | null): Promise<TestingModule> {
    const stubModel = {};
    return Test.createTestingModule({
      imports: [ResendWebhookModule],
    })
      .overrideProvider(RESEND_CLIENT)
      .useValue(new Resend('re_test_wiring_key'))
      .overrideProvider(getConnectionToken())
      .useValue({ close: async () => undefined })
      .overrideProvider(POSTGRES_POOL)
      .useValue(poolValue)
      .overrideProvider(getModelToken(ResendWebhookEvent.name))
      .useValue(stubModel)
      .overrideProvider(getModelToken(NotificationDelivery.name))
      .useValue(stubModel)
      .overrideProvider(getModelToken(OpsAlertDelivery.name))
      .useValue(stubModel)
      .overrideProvider(getModelToken(User.name))
      .useValue(stubModel)
      .compile();
  }

  it('imports DataAccessModule on ResendWebhookModule', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        ResendWebhookModule,
      ) as unknown[]) ?? [];
    expect(imports).toContain(DataAccessModule);
  });

  it('resolves MongoResendWebhookAdapter by default', async () => {
    delete process.env.DATA_STORE;
    const moduleRef = await compileWith(null);
    try {
      expect(moduleRef.get(ResendWebhookPort)).toBeInstanceOf(
        MongoResendWebhookAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves PostgresResendWebhookAdapter when DATA_STORE=postgres and fails closed without a pool', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    const fakePool = { query: jest.fn(), end: jest.fn() } as unknown as Pool;

    const moduleRef = await compileWith(fakePool);
    try {
      expect(moduleRef.get(ResendWebhookPort)).toBeInstanceOf(
        PostgresResendWebhookAdapter,
      );
    } finally {
      await moduleRef.close();
    }

    await expect(compileWith(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });
});
