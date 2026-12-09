import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import {
  ALERT_DIGESTS_PORT_PROVIDER,
  MongoAlertDigestsAdapter,
} from './alert-digests.mongo.adapter';
import { AlertDigestsPort } from './alert-digests.port';
import { PostgresAlertDigestsAdapter } from './alert-digests.postgres.adapter';
import {
  DAILY_REPORT_PORT_PROVIDER,
  MongoDailyReportAdapter,
} from './daily-report.mongo.adapter';
import { DailyReportPort } from './daily-report.port';
import { PostgresDailyReportAdapter } from './daily-report.postgres.adapter';
import { OpsAlertModule } from './ops-alert.module';

describe('Wave 3E-2b OpsAlertModule Postgres wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('imports DataAccessModule and provides AlertDigestsPort and DailyReportPort', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        OpsAlertModule,
      ) as unknown[]) ?? [];
    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        OpsAlertModule,
      ) as unknown[]) ?? [];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(ALERT_DIGESTS_PORT_PROVIDER);
    expect(providers).toContain(DAILY_REPORT_PORT_PROVIDER);
  });

  it('defaults both ports to Mongo adapters when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ALERT_DIGESTS_PORT_PROVIDER,
        DAILY_REPORT_PORT_PROVIDER,
        { provide: getModelToken(Conversion.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(Withdraw.name), useValue: {} },
        { provide: getModelToken(UserAdmin.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(AlertDigestsPort)).toBeInstanceOf(
        MongoAlertDigestsAdapter,
      );
      expect(moduleRef.get(DailyReportPort)).toBeInstanceOf(
        MongoDailyReportAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves both ports to Postgres adapters when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = { query: jest.fn() } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ALERT_DIGESTS_PORT_PROVIDER,
        DAILY_REPORT_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    try {
      expect(moduleRef.get(AlertDigestsPort)).toBeInstanceOf(
        PostgresAlertDigestsAdapter,
      );
      expect(moduleRef.get(DailyReportPort)).toBeInstanceOf(
        PostgresDailyReportAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it.each([
    ['AlertDigestsPort', ALERT_DIGESTS_PORT_PROVIDER],
    ['DailyReportPort', DAILY_REPORT_PORT_PROVIDER],
  ])(
    'fails closed for %s when DATA_STORE=postgres without POSTGRES_POOL',
    async (_label, provider) => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';

      await expect(
        Test.createTestingModule({
          providers: [provider, { provide: POSTGRES_POOL, useValue: null }],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );
});
