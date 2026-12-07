import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { BrandReadModule } from 'src/brand/brand-read.module';
import { BrandReadPort } from 'src/brand/brand-read.port';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  BRAND_NAME_LOOKUP_PORT_PROVIDER,
  MongoBrandNameLookupAdapter,
} from './brand-name-lookup.mongo.adapter';
import { BrandNameLookupPort } from './brand-name-lookup.port';
import { PostgresBrandNameLookupAdapter } from './brand-name-lookup.postgres.adapter';
import { OfferModule } from './offer.module';
import {
  MongoOfferCashbackAllowedAdapter,
  OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
} from './offer-cashback-allowed.mongo.adapter';
import { OfferCashbackAllowedPort } from './offer-cashback-allowed.port';
import { Offer } from './schemas/offer.schema';

describe('OfferModule guard providers', () => {
  it('registers every guard used by coupon insight routes', () => {
    const providers =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OfferModule) ?? [];

    expect(providers).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard, RateLimitGuard]),
    );
  });
});

/*
 * #6463 Part 5: no service in the module injects these two ports yet (the
 * cashback-allowed and brand-name helpers still take the model their callers
 * hold, until #6398 and #6403), so a dropped provider would not stop the
 * module from booting. Hence this pin.
 */
describe('OfferModule data-access ports (#6463 Part 5)', () => {
  it('registers the cashback-allowed port and the brand-name port', () => {
    const providers =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OfferModule) ?? [];

    expect(providers).toEqual(
      expect.arrayContaining([
        OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
        BRAND_NAME_LOOKUP_PORT_PROVIDER,
      ]),
    );
  });

  it('binds cashback-allowed and brand-name lookup to DataAccess factory providers', () => {
    expect(OFFER_CASHBACK_ALLOWED_PORT_PROVIDER).toEqual({
      provide: OfferCashbackAllowedPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: getModelToken(Offer.name), optional: true },
      ],
    });
    expect(BRAND_NAME_LOOKUP_PORT_PROVIDER).toEqual({
      provide: BrandNameLookupPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: BrandReadPort, optional: true },
      ],
    });
  });

  it('imports DataAccessModule and BrandReadModule', () => {
    const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, OfferModule);
    expect(imports).toContain(DataAccessModule);
    expect(imports).toContain(BrandReadModule);
  });

  it('resolves each port from the Offer model and the Brand read port', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
        BRAND_NAME_LOOKUP_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: BrandReadPort, useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferCashbackAllowedPort)).toBeInstanceOf(
        MongoOfferCashbackAllowedAdapter,
      );
      expect(moduleRef.get(BrandNameLookupPort)).toBeInstanceOf(
        MongoBrandNameLookupAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves PostgresBrandNameLookupAdapter when DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      const pgModule = await Test.createTestingModule({
        providers: [
          BRAND_NAME_LOOKUP_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      try {
        expect(pgModule.get(BrandNameLookupPort)).toBeInstanceOf(
          PostgresBrandNameLookupAdapter,
        );
      } finally {
        await pgModule.close();
      }

      await expect(
        Test.createTestingModule({
          providers: [
            BRAND_NAME_LOOKUP_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });
});
