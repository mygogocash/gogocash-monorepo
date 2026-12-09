import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { SpendBankConnection } from 'src/spend-data/schemas/spend-bank-connection.schema';
import { SpendCategory } from 'src/spend-data/schemas/spend-category.schema';
import { SpendImportJob } from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx } from 'src/spend-data/schemas/spend-tx.schema';
import { SpendWallet } from 'src/spend-data/schemas/spend-wallet.schema';
import {
  MongoSpendDataErasureAdapter,
  SPEND_DATA_ERASURE_PORT_PROVIDER,
} from 'src/user/spend-data-erasure.mongo.adapter';
import { SpendDataErasurePort } from 'src/user/spend-data-erasure.port';
import { PostgresSpendDataErasureAdapter } from 'src/user/spend-data-erasure.postgres.adapter';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { UserModule } from 'src/user/user.module';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActivityEvent } from './activity/schemas/admin-activity-event.schema';
import { AdminModule } from './admin.module';
import { SearchBoostRule } from './search/schemas/boost-rule.schema';
import {
  MongoSearchRulesAdapter,
  SEARCH_RULES_PORT_PROVIDER,
} from './search/search-rules.mongo.adapter';
import { SearchRulesPort } from './search/search-rules.port';
import { PostgresSearchRulesAdapter } from './search/search-rules.postgres.adapter';
import {
  MongoStuckReservationsAdapter,
  STUCK_RESERVATIONS_PORT_PROVIDER,
} from './stuck-reservations/stuck-reservations.mongo.adapter';
import { StuckReservationsPort } from './stuck-reservations/stuck-reservations.port';
import { PostgresStuckReservationsAdapter } from './stuck-reservations/stuck-reservations.postgres.adapter';
import {
  MongoTransactionsAdapter,
  TRANSACTIONS_PORT_PROVIDER,
} from './transactions/transactions.mongo.adapter';
import { TransactionsPort } from './transactions/transactions.port';
import { PostgresTransactionsAdapter } from './transactions/transactions.postgres.adapter';
import {
  MongoWithdrawalDetailAdapter,
  WITHDRAWAL_DETAIL_PORT_PROVIDER,
} from './withdrawal-detail/withdrawal-detail.mongo.adapter';
import { WithdrawalDetailPort } from './withdrawal-detail/withdrawal-detail.port';
import { PostgresWithdrawalDetailAdapter } from './withdrawal-detail/withdrawal-detail.postgres.adapter';

describe('Wave 3E-1a DATA_STORE port wiring', () => {
  const savedDataStore = process.env.DATA_STORE;
  const savedPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (savedDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedDataStore;
    if (savedPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedPostgresUrl;
  });

  it('AdminModule and UserModule import DataAccessModule and register all 5 Wave 3E-1a providers', () => {
    const adminImports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AdminModule,
    ) as unknown[];
    const adminProviders = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    const userImports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      UserModule,
    ) as unknown[];
    const userProviders = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      UserModule,
    ) as unknown[];

    expect(adminImports).toContain(DataAccessModule);
    expect(adminProviders).toContain(WITHDRAWAL_DETAIL_PORT_PROVIDER);
    expect(adminProviders).toContain(STUCK_RESERVATIONS_PORT_PROVIDER);
    expect(adminProviders).toContain(SEARCH_RULES_PORT_PROVIDER);
    expect(adminProviders).toContain(TRANSACTIONS_PORT_PROVIDER);

    expect(userImports).toContain(DataAccessModule);
    expect(userProviders).toContain(SPEND_DATA_ERASURE_PORT_PROVIDER);
  });

  it('defaults all 5 ports to Mongo adapters when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;

    const moduleRef = await Test.createTestingModule({
      providers: [
        WITHDRAWAL_DETAIL_PORT_PROVIDER,
        STUCK_RESERVATIONS_PORT_PROVIDER,
        SEARCH_RULES_PORT_PROVIDER,
        TRANSACTIONS_PORT_PROVIDER,
        SPEND_DATA_ERASURE_PORT_PROVIDER,
        { provide: getModelToken(Withdraw.name), useValue: {} },
        { provide: getModelToken(Deeplink.name), useValue: {} },
        { provide: getModelToken(SearchBoostRule.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(Conversion.name), useValue: {} },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        { provide: getModelToken(AdminActivityEvent.name), useValue: {} },
        { provide: getModelToken(SpendImportJob.name), useValue: {} },
        { provide: getModelToken(SpendWallet.name), useValue: {} },
        { provide: getModelToken(SpendCategory.name), useValue: {} },
        { provide: getModelToken(SpendTx.name), useValue: {} },
        { provide: getModelToken(SpendBankConnection.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(WithdrawalDetailPort)).toBeInstanceOf(
      MongoWithdrawalDetailAdapter,
    );
    expect(moduleRef.get(StuckReservationsPort)).toBeInstanceOf(
      MongoStuckReservationsAdapter,
    );
    expect(moduleRef.get(SearchRulesPort)).toBeInstanceOf(
      MongoSearchRulesAdapter,
    );
    expect(moduleRef.get(TransactionsPort)).toBeInstanceOf(
      MongoTransactionsAdapter,
    );
    expect(moduleRef.get(SpendDataErasurePort)).toBeInstanceOf(
      MongoSpendDataErasureAdapter,
    );
  });

  it('resolves all 5 ports to Postgres adapters when DATA_STORE=postgres with POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://user:pass@localhost:5432/db?sslmode=require';

    const moduleRef = await Test.createTestingModule({
      providers: [
        WITHDRAWAL_DETAIL_PORT_PROVIDER,
        STUCK_RESERVATIONS_PORT_PROVIDER,
        SEARCH_RULES_PORT_PROVIDER,
        TRANSACTIONS_PORT_PROVIDER,
        SPEND_DATA_ERASURE_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
      ],
    }).compile();

    expect(moduleRef.get(WithdrawalDetailPort)).toBeInstanceOf(
      PostgresWithdrawalDetailAdapter,
    );
    expect(moduleRef.get(StuckReservationsPort)).toBeInstanceOf(
      PostgresStuckReservationsAdapter,
    );
    expect(moduleRef.get(SearchRulesPort)).toBeInstanceOf(
      PostgresSearchRulesAdapter,
    );
    expect(moduleRef.get(TransactionsPort)).toBeInstanceOf(
      PostgresTransactionsAdapter,
    );
    expect(moduleRef.get(SpendDataErasurePort)).toBeInstanceOf(
      PostgresSpendDataErasureAdapter,
    );
  });

  it.each([
    ['WithdrawalDetailPort', WITHDRAWAL_DETAIL_PORT_PROVIDER],
    ['StuckReservationsPort', STUCK_RESERVATIONS_PORT_PROVIDER],
    ['SearchRulesPort', SEARCH_RULES_PORT_PROVIDER],
    ['TransactionsPort', TRANSACTIONS_PORT_PROVIDER],
    ['SpendDataErasurePort', SPEND_DATA_ERASURE_PORT_PROVIDER],
  ])(
    '%s fails closed with POSTGRES_POOL_MISSING_MESSAGE when DATA_STORE=postgres and pool is null',
    async (_label, provider) => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/db?sslmode=require';

      await expect(
        Test.createTestingModule({
          providers: [provider, { provide: POSTGRES_POOL, useValue: null }],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );
});
