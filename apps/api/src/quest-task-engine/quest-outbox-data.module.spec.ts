jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { type Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { PartnerModule } from 'src/partner/partner.module';
import { UserModule } from 'src/user/user.module';

import { QuestOutboxDataModule } from './quest-outbox-data.module';
import { MongoQuestOutboxAdapter } from './quest-outbox.mongo.adapter';
import { QuestOutboxPort } from './quest-outbox.port';
import { PostgresQuestOutboxAdapter } from './quest-outbox.postgres.adapter';
import { QuestTaskEngineModule } from './quest-task-engine.module';
import { QuestOutbox } from './schemas/quest-outbox.schema';

const VALID_POSTGRES_URL =
  'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

function findFactoryProvider(
  providers: Provider[],
  token: unknown,
): Provider | undefined {
  return providers.find(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
}

/**
 * #6403 Part 1 — PartnerIngestService and PartnerIdentityReattributionService
 * inject QuestOutboxPort @Optional(), so a missing import in PartnerModule
 * would fail silently rather than at Nest DI boot. Pin that all three caller
 * modules import QuestOutboxDataModule, and that the data module switches
 * QuestOutboxPort on DATA_STORE and exports QuestOutboxPort.
 */
describe('QuestOutboxDataModule wiring (#6403)', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  const imports = (mod: unknown): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod as object) as
      unknown[] | undefined) ?? [];

  it.each([
    ['PartnerModule', PartnerModule],
    ['UserModule', UserModule],
    ['QuestTaskEngineModule', QuestTaskEngineModule],
  ])('%s imports QuestOutboxDataModule', (_name, mod) => {
    expect(imports(mod)).toContain(QuestOutboxDataModule);
  });

  it('imports DataAccessModule, provides QuestOutboxPort store switching, and exports QuestOutboxPort', () => {
    const modImports = imports(QuestOutboxDataModule);
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, QuestOutboxDataModule) as
        Provider[] | undefined) ?? [];
    const exportsList =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, QuestOutboxDataModule) as
        unknown[] | undefined) ?? [];

    expect(modImports).toContain(DataAccessModule);
    expect(providers).toContain(MongoQuestOutboxAdapter);
    expect(findFactoryProvider(providers, QuestOutboxPort)).toBeDefined();
    expect(exportsList).toContain(QuestOutboxPort);
  });

  it('switches QuestOutboxPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        QuestOutboxDataModule,
      ) as Provider[]) ?? [];
    const factoryProvider = findFactoryProvider(providers, QuestOutboxPort)!;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(QuestOutbox.name), useValue: {} },
          MongoQuestOutboxAdapter,
          factoryProvider,
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(QuestOutboxPort)).toBeInstanceOf(
      MongoQuestOutboxAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(QuestOutboxPort)).toBeInstanceOf(
      PostgresQuestOutboxAdapter,
    );
    await pgRef.close();

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });
});
