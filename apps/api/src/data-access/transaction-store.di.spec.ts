import {
  GLOBAL_MODULE_METADATA,
  MODULE_METADATA,
} from '@nestjs/common/constants';
import pg from 'pg';

import { DataAccessModule } from './data-access.module';
import { MongoTransactionAdapter } from './transaction.mongo.adapter';
import { TransactionPort } from './transaction.port';
import {
  compileTransactionModules,
  TRANSACTION_MODULES,
} from './transaction-store.testing';

const ENV = 'DATA_STORE';

describe('transaction store with DATA_STORE unset or mongo', () => {
  const previous = process.env[ENV];

  afterEach(() => {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
    jest.restoreAllMocks();
  });

  it('DataAccessModule is not global', () => {
    expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, DataAccessModule)).toBe(
      undefined,
    );
  });

  it.each(TRANSACTION_MODULES)('%p imports DataAccessModule', (mod) => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod)).toEqual(
      expect.arrayContaining([DataAccessModule]),
    );
  });

  it.each(['unset', 'mongo'] as const)(
    'DATA_STORE %s resolves the Mongo adapter and opens no pool',
    async (mode) => {
      if (mode === 'unset') delete process.env[ENV];
      else process.env[ENV] = 'mongo';
      const constructed: unknown[] = [];
      const Actual = pg.Pool;
      jest.spyOn(pg, 'Pool').mockImplementation((config?: pg.PoolConfig) => {
        constructed.push(config);
        return new Actual(config);
      });

      const moduleRef = await compileTransactionModules();
      try {
        for (const mod of TRANSACTION_MODULES) {
          expect(moduleRef.select(mod).get(TransactionPort)).toBeInstanceOf(
            MongoTransactionAdapter,
          );
        }
        expect(constructed).toEqual([]);
      } finally {
        await moduleRef.close();
      }
    },
  );
});
