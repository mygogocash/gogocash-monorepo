import { MODULE_METADATA } from '@nestjs/common/constants';
import type { Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { AnalyticsModule } from './analytics.module';
import { MongoAnalyticsOutboxAdapter } from './analytics-outbox.mongo.adapter';
import { AnalyticsOutboxPort } from './analytics-outbox.port';
import { PostgresAnalyticsOutboxAdapter } from './analytics-outbox.postgres.adapter';
import { MongoPosthogPersonDeletionAdapter } from './posthog-person-deletion.mongo.adapter';
import { PosthogPersonDeletionPort } from './posthog-person-deletion.port';
import { PostgresPosthogPersonDeletionAdapter } from './posthog-person-deletion.postgres.adapter';
import { AnalyticsOutbox } from './schemas/analytics-outbox.schema';
import { PosthogPersonDeletion } from './schemas/posthog-person-deletion.schema';

function extractPortProviders(port: unknown, mongoClass: unknown): Provider[] {
  const providers =
    (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AnalyticsModule) as
      Provider[] | undefined) ?? [];
  return providers.filter(
    (provider) =>
      provider === mongoClass ||
      (typeof provider === 'object' &&
        provider !== null &&
        'provide' in provider &&
        provider.provide === port),
  );
}

describe('AnalyticsModule DI store wiring', () => {
  const prevStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  function buildModule(postgresPoolValue: unknown) {
    return Test.createTestingModule({
      providers: [
        ...extractPortProviders(
          AnalyticsOutboxPort,
          MongoAnalyticsOutboxAdapter,
        ),
        ...extractPortProviders(
          PosthogPersonDeletionPort,
          MongoPosthogPersonDeletionAdapter,
        ),
        { provide: POSTGRES_POOL, useValue: postgresPoolValue },
        { provide: getModelToken(AnalyticsOutbox.name), useValue: {} },
        { provide: getModelToken(PosthogPersonDeletion.name), useValue: {} },
      ],
    }).compile();
  }

  it('imports DataAccessModule', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, AnalyticsModule) as
        unknown[] | undefined) ?? [];
    expect(imports).toContain(DataAccessModule);
  });

  it('defaults to Mongo adapters when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    const moduleRef = await buildModule(null);
    try {
      expect(moduleRef.get(AnalyticsOutboxPort)).toBeInstanceOf(
        MongoAnalyticsOutboxAdapter,
      );
      expect(moduleRef.get(PosthogPersonDeletionPort)).toBeInstanceOf(
        MongoPosthogPersonDeletionAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves Postgres adapters when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const moduleRef = await buildModule({ query: jest.fn() });
    try {
      expect(moduleRef.get(AnalyticsOutboxPort)).toBeInstanceOf(
        PostgresAnalyticsOutboxAdapter,
      );
      expect(moduleRef.get(PosthogPersonDeletionPort)).toBeInstanceOf(
        PostgresPosthogPersonDeletionAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });
});
