import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { BrandReadModule } from 'src/brand/brand-read.module';
import { BrandReadPort } from 'src/brand/brand-read.port';
import {
  BRAND_NAME_LOOKUP_PORT_PROVIDER,
  MongoBrandNameLookupAdapter,
} from './brand-name-lookup.mongo.adapter';
import { BrandNameLookupPort } from './brand-name-lookup.port';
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

  it('binds each port to its MongoDB adapter', () => {
    expect(OFFER_CASHBACK_ALLOWED_PORT_PROVIDER).toEqual({
      provide: OfferCashbackAllowedPort,
      useClass: MongoOfferCashbackAllowedAdapter,
    });
    expect(BRAND_NAME_LOOKUP_PORT_PROVIDER).toEqual({
      provide: BrandNameLookupPort,
      useClass: MongoBrandNameLookupAdapter,
    });
  });

  it('imports the module that exports BrandReadPort', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, OfferModule)).toContain(
      BrandReadModule,
    );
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

    expect(moduleRef.get(OfferCashbackAllowedPort)).toBeInstanceOf(
      MongoOfferCashbackAllowedAdapter,
    );
    expect(moduleRef.get(BrandNameLookupPort)).toBeInstanceOf(
      MongoBrandNameLookupAdapter,
    );
  });
});
