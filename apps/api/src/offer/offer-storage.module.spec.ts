import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import {
  MongoOfferStorageAdapter,
  OFFER_STORAGE_PORT_PROVIDER,
} from './offer-storage.mongo.adapter';
import { OfferStoragePort } from './offer-storage.port';
import { OfferModule } from './offer.module';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import { Offer } from './schemas/offer.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';

/**
 * #6463 Part 7: OfferModule provides the storage port the two reporters and
 * OfferService read at boot. CI boots no Nest app against a database, so the
 * wiring is pinned here.
 */
describe('OfferStoragePort wiring (#6463 Part 7)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_STORAGE_PORT_PROVIDER,
    );
    expect(OFFER_STORAGE_PORT_PROVIDER).toEqual({
      provide: OfferStoragePort,
      useClass: MongoOfferStorageAdapter,
    });
  });

  it('registers the three models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(LandingRailConfig.name));
    expect(tokens).toContain(getModelToken(SPECIFIC_PAGE_BANNER_MODEL));
    expect(tokens).toContain(getModelToken(Offer.name));
  });

  it('resolves the reporters from the port without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_STORAGE_PORT_PROVIDER,
        LandingRailMarketIndexReporter,
        SpecificPageBannerMarketIndexReporter,
        { provide: getModelToken(LandingRailConfig.name), useValue: {} },
        { provide: getModelToken(SPECIFIC_PAGE_BANNER_MODEL), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferStoragePort)).toBeInstanceOf(
        MongoOfferStorageAdapter,
      );
      expect(moduleRef.get(LandingRailMarketIndexReporter)).toBeInstanceOf(
        LandingRailMarketIndexReporter,
      );
      expect(
        moduleRef.get(SpecificPageBannerMarketIndexReporter),
      ).toBeInstanceOf(SpecificPageBannerMarketIndexReporter);
    } finally {
      await moduleRef.close();
    }
  });
});
