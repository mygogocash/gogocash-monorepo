import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  INVOLVE_CLICK_WRITE_PORT_PROVIDER,
  MongoInvolveClickWriteAdapter,
} from './involve-click-write.mongo.adapter';
import { InvolveClickWritePort } from './involve-click-write.port';
import { PostgresInvolveClickWriteAdapter } from './involve-click-write.postgres.adapter';
import {
  INVOLVE_READ_PORT_PROVIDER,
  MongoInvolveReadAdapter,
} from './involve-read.mongo.adapter';
import { InvolveReadPort } from './involve-read.port';
import { PostgresInvolveReadAdapter } from './involve-read.postgres.adapter';
import {
  INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
  MongoInvolveTrackingLivenessAdapter,
} from './involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessPort } from './involve-tracking-liveness.port';
import { PostgresInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.postgres.adapter';
import { InvolveModule } from './involve.module';
import { Deeplink } from './schemas/deeplink.schema';
import { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';

describe('Wave 3E-2b InvolveModule Postgres wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, InvolveModule) as unknown[] | undefined) ?? [];

  it('registers DataAccessModule and all three store-switched port providers in InvolveModule', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    const providers = metadata(MODULE_METADATA.PROVIDERS);
    expect(providers).toContain(INVOLVE_CLICK_WRITE_PORT_PROVIDER);
    expect(providers).toContain(INVOLVE_READ_PORT_PROVIDER);
    expect(providers).toContain(INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER);
  });

  it('resolves all three ports to Mongo adapters by default', async () => {
    delete process.env.DATA_STORE;
    const moduleRef = await Test.createTestingModule({
      providers: [
        INVOLVE_CLICK_WRITE_PORT_PROVIDER,
        INVOLVE_READ_PORT_PROVIDER,
        INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(Deeplink.name), useValue: {} },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(Conversion.name), useValue: {} },
        { provide: getModelToken(FeeRate.name), useValue: {} },
        { provide: getModelToken(InvolveShop.name), useValue: {} },
        {
          provide: getModelToken(InvolveTrackingLivenessRun.name),
          useValue: {},
        },
      ],
    }).compile();

    expect(moduleRef.get(InvolveClickWritePort)).toBeInstanceOf(
      MongoInvolveClickWriteAdapter,
    );
    expect(moduleRef.get(InvolveReadPort)).toBeInstanceOf(
      MongoInvolveReadAdapter,
    );
    expect(moduleRef.get(InvolveTrackingLivenessPort)).toBeInstanceOf(
      MongoInvolveTrackingLivenessAdapter,
    );
  });

  it('resolves all three ports to Postgres adapters when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = { query: jest.fn() } as unknown as Pool;

    const moduleRef = await Test.createTestingModule({
      providers: [
        INVOLVE_CLICK_WRITE_PORT_PROVIDER,
        INVOLVE_READ_PORT_PROVIDER,
        INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    expect(moduleRef.get(InvolveClickWritePort)).toBeInstanceOf(
      PostgresInvolveClickWriteAdapter,
    );
    expect(moduleRef.get(InvolveReadPort)).toBeInstanceOf(
      PostgresInvolveReadAdapter,
    );
    expect(moduleRef.get(InvolveTrackingLivenessPort)).toBeInstanceOf(
      PostgresInvolveTrackingLivenessAdapter,
    );
  });

  it.each([
    ['InvolveClickWritePort', INVOLVE_CLICK_WRITE_PORT_PROVIDER],
    ['InvolveReadPort', INVOLVE_READ_PORT_PROVIDER],
    ['InvolveTrackingLivenessPort', INVOLVE_TRACKING_LIVENESS_PORT_PROVIDER],
  ])(
    'fails closed for %s when DATA_STORE=postgres and POSTGRES_POOL is missing',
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
