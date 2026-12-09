import type { FactoryProvider, Provider } from '@nestjs/common';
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
import { User } from 'src/user/schemas/user.schema';

import { LegalDocumentModule } from './legal-document.module';
import { MongoLegalDocumentsAdapter } from './legal-documents.mongo.adapter';
import { LegalDocumentsPort } from './legal-documents.port';
import { PostgresLegalDocumentsAdapter } from './legal-documents.postgres.adapter';
import { LegalDocumentRevision } from './schemas/legal-document-revision.schema';
import { LegalDocument } from './schemas/legal-document.schema';
import { TermsAcceptance } from './schemas/terms-acceptance.schema';
import { TermsDecision } from './schemas/terms-decision.schema';

const VALID_POSTGRES_URL =
  'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';

function findFactoryProvider<T>(
  providers: Provider[],
  token: abstract new (...args: never[]) => T,
): FactoryProvider<T> {
  const found = providers.find(
    (entry): entry is FactoryProvider<T> =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
  if (!found) {
    throw new Error(`missing factory provider for ${token.name}`);
  }
  return found;
}

describe('LegalDocumentModule wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('imports DataAccessModule and switches LegalDocumentsPort and TransactionPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      LegalDocumentModule,
    ) ?? []) as unknown[];
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      LegalDocumentModule,
    ) ?? []) as Provider[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(MongoLegalDocumentsAdapter);

    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getConnectionToken(), useValue: {} },
          { provide: getModelToken(LegalDocument.name), useValue: {} },
          { provide: getModelToken(LegalDocumentRevision.name), useValue: {} },
          { provide: getModelToken(TermsAcceptance.name), useValue: {} },
          { provide: getModelToken(TermsDecision.name), useValue: {} },
          { provide: getModelToken(User.name), useValue: {} },
          MongoLegalDocumentsAdapter,
          findFactoryProvider(providers, LegalDocumentsPort),
          findFactoryProvider(providers, TransactionPort),
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await build(null);
    expect(mongoRef.get(LegalDocumentsPort)).toBeInstanceOf(
      MongoLegalDocumentsAdapter,
    );
    expect(mongoRef.get(TransactionPort)).toBeInstanceOf(
      MongoTransactionAdapter,
    );

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(LegalDocumentsPort)).toBeInstanceOf(
      PostgresLegalDocumentsAdapter,
    );
    expect(pgRef.get(TransactionPort)).toBeInstanceOf(
      PostgresTransactionAdapter,
    );

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
