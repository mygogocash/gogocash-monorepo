import { MODULE_METADATA } from '@nestjs/common/constants';
import type { Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { PartnerModule } from './partner.module';
import { MongoPartnerAdapter } from './partner.mongo.adapter';
import { PartnerPort } from './partner.port';
import { PostgresPartnerAdapter } from './partner.postgres.adapter';
import { PartnerApp } from './schemas/partner-app.schema';
import { PartnerChainClaim } from './schemas/partner-chain-claim.schema';
import { PartnerCircuitBreakerEvent } from './schemas/partner-circuit-breaker-event.schema';
import { PartnerCredential } from './schemas/partner-credential.schema';
import { PartnerEventReceipt } from './schemas/partner-event-receipt.schema';

function extractPartnerPortProviders(): Provider[] {
  const providers =
    (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PartnerModule) as
      Provider[] | undefined) ?? [];
  return providers.filter(
    (provider) =>
      provider === MongoPartnerAdapter ||
      (typeof provider === 'object' &&
        provider !== null &&
        'provide' in provider &&
        provider.provide === PartnerPort),
  );
}

describe('PartnerModule DI store wiring', () => {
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
        ...extractPartnerPortProviders(),
        { provide: POSTGRES_POOL, useValue: postgresPoolValue },
        { provide: getModelToken(PartnerApp.name), useValue: {} },
        { provide: getModelToken(PartnerCredential.name), useValue: {} },
        { provide: getModelToken(PartnerEventReceipt.name), useValue: {} },
        {
          provide: getModelToken(PartnerCircuitBreakerEvent.name),
          useValue: {},
        },
        { provide: getModelToken(PartnerChainClaim.name), useValue: {} },
      ],
    }).compile();
  }

  it('imports DataAccessModule', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, PartnerModule) as
        unknown[] | undefined) ?? [];
    expect(imports).toContain(DataAccessModule);
  });

  it('defaults to MongoPartnerAdapter when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    const moduleRef = await buildModule(null);
    try {
      expect(moduleRef.get(PartnerPort)).toBeInstanceOf(MongoPartnerAdapter);
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves PostgresPartnerAdapter when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const moduleRef = await buildModule({ query: jest.fn() });
    try {
      expect(moduleRef.get(PartnerPort)).toBeInstanceOf(PostgresPartnerAdapter);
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
