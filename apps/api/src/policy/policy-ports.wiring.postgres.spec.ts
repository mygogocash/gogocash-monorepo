import type { FactoryProvider, Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';

import { CategoryIntegrityModule } from './category-integrity.module';
import { MongoCategoryIntegrityAdapter } from './category-integrity.mongo.adapter';
import { CategoryIntegrityPort } from './category-integrity.port';
import { PostgresCategoryIntegrityAdapter } from './category-integrity.postgres.adapter';
import { MongoPolicyAggregateAdapter } from './policy-aggregate.mongo.adapter';
import { PolicyAggregatePort } from './policy-aggregate.port';
import { PostgresPolicyAggregateAdapter } from './policy-aggregate.postgres.adapter';
import { MongoPolicyIntegrityFenceAdapter } from './policy-integrity-fence.mongo.adapter';
import { PolicyIntegrityFencePort } from './policy-integrity-fence.port';
import { PostgresPolicyIntegrityFenceAdapter } from './policy-integrity-fence.postgres.adapter';
import { MongoPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.mongo.adapter';
import { PolicyMediaAssetRegistryPort } from './policy-media-asset-registry.port';
import { PostgresPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.postgres.adapter';
import { MongoPolicyMediaCleanupAdapter } from './policy-media-cleanup.mongo.adapter';
import { PolicyMediaCleanupPort } from './policy-media-cleanup.port';
import { PostgresPolicyMediaCleanupAdapter } from './policy-media-cleanup.postgres.adapter';
import { MongoPolicyMediaWriteAdapter } from './policy-media-write.mongo.adapter';
import { PolicyMediaWritePort } from './policy-media-write.port';
import { PostgresPolicyMediaWriteAdapter } from './policy-media-write.postgres.adapter';
import { PolicyModule } from './policy.module';
import { MongoPolicyAdapter } from './policy.mongo.adapter';
import { PolicyPort } from './policy.port';
import { PostgresPolicyAdapter } from './policy.postgres.adapter';

type PortWiringSpec = {
  readonly name: string;
  readonly port: abstract new (...args: never[]) => unknown;
  readonly mongo: Type<unknown>;
  readonly postgres: Type<unknown>;
};

const POLICY_MODULE_PORTS: readonly PortWiringSpec[] = [
  {
    name: 'PolicyPort',
    port: PolicyPort,
    mongo: MongoPolicyAdapter,
    postgres: PostgresPolicyAdapter,
  },
  {
    name: 'PolicyAggregatePort',
    port: PolicyAggregatePort,
    mongo: MongoPolicyAggregateAdapter,
    postgres: PostgresPolicyAggregateAdapter,
  },
] as const;

const CATEGORY_INTEGRITY_PORTS: readonly PortWiringSpec[] = [
  {
    name: 'PolicyIntegrityFencePort',
    port: PolicyIntegrityFencePort,
    mongo: MongoPolicyIntegrityFenceAdapter,
    postgres: PostgresPolicyIntegrityFenceAdapter,
  },
  {
    name: 'PolicyMediaAssetRegistryPort',
    port: PolicyMediaAssetRegistryPort,
    mongo: MongoPolicyMediaAssetRegistryAdapter,
    postgres: PostgresPolicyMediaAssetRegistryAdapter,
  },
  {
    name: 'PolicyMediaCleanupPort',
    port: PolicyMediaCleanupPort,
    mongo: MongoPolicyMediaCleanupAdapter,
    postgres: PostgresPolicyMediaCleanupAdapter,
  },
  {
    name: 'PolicyMediaWritePort',
    port: PolicyMediaWritePort,
    mongo: MongoPolicyMediaWriteAdapter,
    postgres: PostgresPolicyMediaWriteAdapter,
  },
  {
    name: 'CategoryIntegrityPort',
    port: CategoryIntegrityPort,
    mongo: MongoCategoryIntegrityAdapter,
    postgres: PostgresCategoryIntegrityAdapter,
  },
] as const;

function findPortFactory(
  moduleClass: unknown,
  portToken: unknown,
): FactoryProvider {
  const providers =
    (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, moduleClass as object) as
      unknown[] | undefined) ?? [];
  const found = providers.find(
    (entry): entry is FactoryProvider =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      (entry as { provide?: unknown }).provide === portToken,
  );
  if (!found) {
    throw new Error(`Missing FactoryProvider for ${String(portToken)}`);
  }
  return found;
}

function modelTokenProvidersFor(adapterClass: object): Array<{
  provide: string;
  useValue: Record<string, unknown>;
}> {
  const selfDeps =
    (Reflect.getMetadata('self:paramtypes', adapterClass) as Array<{
      index: number;
      param: unknown;
    }>) ?? [];
  return selfDeps
    .filter((dep) => typeof dep.param === 'string')
    .map((dep) => ({
      provide: dep.param as string,
      useValue: {},
    }));
}

describe('Policy & CategoryIntegrity Postgres port wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('both PolicyModule and CategoryIntegrityModule import DataAccessModule', () => {
    const policyImports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      PolicyModule,
    ) as unknown[];
    const integrityImports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      CategoryIntegrityModule,
    ) as unknown[];
    expect(policyImports).toContain(DataAccessModule);
    expect(integrityImports).toContain(DataAccessModule);
  });

  it.each([
    ...POLICY_MODULE_PORTS.map(
      (spec) => [spec.name, PolicyModule, spec] as const,
    ),
    ...CATEGORY_INTEGRITY_PORTS.map(
      (spec) => [spec.name, CategoryIntegrityModule, spec] as const,
    ),
  ])(
    '%s switches between Mongo and Postgres via DATA_STORE and fails closed without POSTGRES_POOL',
    async (_label, moduleClass, spec) => {
      const factoryProvider = findPortFactory(moduleClass, spec.port);
      const tokenStubs = [
        ...modelTokenProvidersFor(spec.mongo),
        { provide: getConnectionToken(), useValue: {} },
      ];

      delete process.env.DATA_STORE;
      const mongoModule = await Test.createTestingModule({
        providers: [spec.mongo, factoryProvider, ...tokenStubs],
      }).compile();
      expect(mongoModule.get(spec.port)).toBeInstanceOf(spec.mongo);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
      const fakePool = {
        query: jest.fn(),
        connect: jest.fn(),
      } as unknown as Pool;

      const pgModule = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          spec.mongo,
          factoryProvider,
          ...tokenStubs,
        ],
      }).compile();
      expect(pgModule.get(spec.port)).toBeInstanceOf(spec.postgres);

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            spec.mongo,
            factoryProvider,
            ...tokenStubs,
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );

  it('CategoryIntegrityModule wires TransactionPort to PostgresTransactionAdapter on DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    const txProvider = findPortFactory(
      CategoryIntegrityModule,
      TransactionPort,
    );
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
    } as unknown as Pool;

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = [
      'postgresql://test_user',
      ':test_password',
      '@db.example.test:5432/gogocash?sslmode=verify-full',
    ].join('');

    const pgModule = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: fakePool },
        { provide: getConnectionToken(), useValue: {} },
        txProvider,
      ],
    }).compile();
    expect(pgModule.get(TransactionPort)).toBeInstanceOf(
      PostgresTransactionAdapter,
    );

    await expect(
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: null },
          { provide: getConnectionToken(), useValue: {} },
          txProvider,
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);

    delete process.env.DATA_STORE;
    const mongoModule = await Test.createTestingModule({
      providers: [{ provide: getConnectionToken(), useValue: {} }, txProvider],
    }).compile();
    expect(mongoModule.get(TransactionPort)).toBeInstanceOf(
      MongoTransactionAdapter,
    );

    expect(getModelToken('Policy')).toBe('PolicyModel');
  });
});
