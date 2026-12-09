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
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  MISSING_ORDER_CLAIM_PORT_PROVIDER,
  MongoMissingOrderClaimAdapter,
} from './missing-order-claim.mongo.adapter';
import { MissingOrderClaimPort } from './missing-order-claim.port';
import { PostgresMissingOrderClaimAdapter } from './missing-order-claim.postgres.adapter';
import { OfferModule } from './offer.module';
import {
  MongoOfferCashbackAllowedAdapter,
  OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
} from './offer-cashback-allowed.mongo.adapter';
import { OfferCashbackAllowedPort } from './offer-cashback-allowed.port';
import { PostgresOfferCashbackAllowedAdapter } from './offer-cashback-allowed.postgres.adapter';
import {
  MongoOfferCatalogueReadAdapter,
  OFFER_CATALOGUE_READ_PORT_PROVIDER,
} from './offer-catalogue-read.mongo.adapter';
import { OfferCatalogueReadPort } from './offer-catalogue-read.port';
import { PostgresOfferCatalogueReadAdapter } from './offer-catalogue-read.postgres.adapter';
import {
  MongoOfferCouponWriteAdapter,
  OFFER_COUPON_WRITE_PORT_PROVIDER,
} from './offer-coupon-write.mongo.adapter';
import { OfferCouponWritePort } from './offer-coupon-write.port';
import { PostgresOfferCouponWriteAdapter } from './offer-coupon-write.postgres.adapter';
import {
  MongoOfferCreateAdapter,
  OFFER_CREATE_PORT_PROVIDER,
} from './offer-create.mongo.adapter';
import { OfferCreatePort } from './offer-create.port';
import { PostgresOfferCreateAdapter } from './offer-create.postgres.adapter';
import { Coupon } from './schemas/coupon.schema';
import { MissionOrder } from './schemas/missing-order.schema';
import { Offer } from './schemas/offer.schema';

const PORTS = [
  {
    name: 'OfferCashbackAllowedPort',
    token: OfferCashbackAllowedPort,
    provider: OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
    MongoAdapter: MongoOfferCashbackAllowedAdapter,
    PostgresAdapter: PostgresOfferCashbackAllowedAdapter,
  },
  {
    name: 'OfferCreatePort',
    token: OfferCreatePort,
    provider: OFFER_CREATE_PORT_PROVIDER,
    MongoAdapter: MongoOfferCreateAdapter,
    PostgresAdapter: PostgresOfferCreateAdapter,
  },
  {
    name: 'OfferCouponWritePort',
    token: OfferCouponWritePort,
    provider: OFFER_COUPON_WRITE_PORT_PROVIDER,
    MongoAdapter: MongoOfferCouponWriteAdapter,
    PostgresAdapter: PostgresOfferCouponWriteAdapter,
  },
  {
    name: 'OfferCatalogueReadPort',
    token: OfferCatalogueReadPort,
    provider: OFFER_CATALOGUE_READ_PORT_PROVIDER,
    MongoAdapter: MongoOfferCatalogueReadAdapter,
    PostgresAdapter: PostgresOfferCatalogueReadAdapter,
  },
  {
    name: 'MissingOrderClaimPort',
    token: MissingOrderClaimPort,
    provider: MISSING_ORDER_CLAIM_PORT_PROVIDER,
    MongoAdapter: MongoMissingOrderClaimAdapter,
    PostgresAdapter: PostgresMissingOrderClaimAdapter,
  },
] as const;

const MODEL_TOKENS = [
  Offer.name,
  Coupon.name,
  MissionOrder.name,
  User.name,
  TrackingTap.name,
  Conversion.name,
  Quest.name,
  Deeplink.name,
];

describe('Wave 3D-4b offer port DI wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) {
      delete process.env.DATA_STORE;
    } else {
      process.env.DATA_STORE = originalDataStore;
    }
    if (originalPostgresUrl === undefined) {
      delete process.env.POSTGRES_URL;
    } else {
      process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });

  it('wires DataAccessModule and all five port providers on OfferModule', () => {
    const imports: unknown[] =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, OfferModule) ?? [];
    const providers: unknown[] =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OfferModule) ?? [];

    expect(imports).toContain(DataAccessModule);
    for (const entry of PORTS) {
      expect(providers).toContain(entry.provider);
    }
  });

  it('resolves Mongo adapters for all five ports by default when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...PORTS.map((entry) => entry.provider),
        { provide: POSTGRES_POOL, useValue: null },
        ...MODEL_TOKENS.map((name) => ({
          provide: getModelToken(name),
          useValue: {},
        })),
      ],
    }).compile();

    for (const entry of PORTS) {
      expect(moduleRef.get(entry.token)).toBeInstanceOf(entry.MongoAdapter);
    }

    await moduleRef.close();
  });

  it('resolves Postgres adapters for all five ports when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=verify-full';
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
    } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...PORTS.map((entry) => entry.provider),
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    for (const entry of PORTS) {
      expect(moduleRef.get(entry.token)).toBeInstanceOf(entry.PostgresAdapter);
    }

    await moduleRef.close();
  });

  it.each(PORTS.map((entry) => [entry.name, entry] as const))(
    'fails closed on %s when DATA_STORE=postgres and POSTGRES_POOL is missing',
    async (_name, entry) => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=verify-full';
      await expect(
        Test.createTestingModule({
          providers: [
            entry.provider,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );
});
