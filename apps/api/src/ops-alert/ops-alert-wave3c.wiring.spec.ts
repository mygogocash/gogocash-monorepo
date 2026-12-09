import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  ALERT_SWEEPS_PORT_PROVIDER,
  MongoAlertSweepsAdapter,
} from './alert-sweeps.mongo.adapter';
import { AlertSweepsPort } from './alert-sweeps.port';
import { PostgresAlertSweepsAdapter } from './alert-sweeps.postgres.adapter';
import { OpsAlertModule } from './ops-alert.module';
import {
  MongoTapReportsAdapter,
  TAP_REPORTS_PORT_PROVIDER,
} from './tap-reports.mongo.adapter';
import { TapReportsPort } from './tap-reports.port';
import { PostgresTapReportsAdapter } from './tap-reports.postgres.adapter';

describe('OpsAlertModule Wave 3C Postgres wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('imports DataAccessModule and provides both AlertSweepsPort and TapReportsPort providers', () => {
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
    expect(providers).toContain(ALERT_SWEEPS_PORT_PROVIDER);
    expect(providers).toContain(TAP_REPORTS_PORT_PROVIDER);
  });

  it('defaults both ports to their Mongo adapters when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ALERT_SWEEPS_PORT_PROVIDER,
        TAP_REPORTS_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(Deeplink.name), useValue: {} },
        { provide: getModelToken(Conversion.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(AlertSweepsPort)).toBeInstanceOf(
        MongoAlertSweepsAdapter,
      );
      expect(moduleRef.get(TapReportsPort)).toBeInstanceOf(
        MongoTapReportsAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves both ports to their Postgres adapters when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = { query: jest.fn() } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ALERT_SWEEPS_PORT_PROVIDER,
        TAP_REPORTS_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    try {
      expect(moduleRef.get(AlertSweepsPort)).toBeInstanceOf(
        PostgresAlertSweepsAdapter,
      );
      expect(moduleRef.get(TapReportsPort)).toBeInstanceOf(
        PostgresTapReportsAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it.each([
    ['AlertSweepsPort', ALERT_SWEEPS_PORT_PROVIDER],
    ['TapReportsPort', TAP_REPORTS_PORT_PROVIDER],
  ])(
    'fails closed on %s when DATA_STORE=postgres without POSTGRES_POOL',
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
