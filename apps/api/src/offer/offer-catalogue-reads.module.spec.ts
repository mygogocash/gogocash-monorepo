import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  MongoOfferCatalogueReadAdapter,
  OFFER_CATALOGUE_READ_PORT_PROVIDER,
} from './offer-catalogue-read.mongo.adapter';
import { OfferCatalogueReadPort } from './offer-catalogue-read.port';
import {
  MongoOfferCategoryReadAdapter,
  OFFER_CATEGORY_READ_PORT_PROVIDER,
} from './offer-category-read.mongo.adapter';
import { OfferCategoryReadPort } from './offer-category-read.port';
import { OfferModule } from './offer.module';
import { Category } from './schemas/category.schema';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 9: OfferModule provides the two read ports OfferService reads
 * through. CI boots no Nest app against a database, so the wiring is pinned
 * here: a dropped provider would leave the service's port undefined.
 */
describe('Offer read ports wiring (#6463 Part 9)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapters as the port providers in OfferModule', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS);
    expect(providers).toContain(OFFER_CATEGORY_READ_PORT_PROVIDER);
    expect(providers).toContain(OFFER_CATALOGUE_READ_PORT_PROVIDER);
    expect(OFFER_CATEGORY_READ_PORT_PROVIDER).toEqual({
      provide: OfferCategoryReadPort,
      useClass: MongoOfferCategoryReadAdapter,
    });
    expect(OFFER_CATALOGUE_READ_PORT_PROVIDER).toEqual({
      provide: OfferCatalogueReadPort,
      useClass: MongoOfferCatalogueReadAdapter,
    });
  });

  it('registers the two models the adapters inject', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Category.name));
  });

  it('resolves both ports from the module providers without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_CATEGORY_READ_PORT_PROVIDER,
        OFFER_CATALOGUE_READ_PORT_PROVIDER,
        { provide: getModelToken(Category.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferCategoryReadPort)).toBeInstanceOf(
        MongoOfferCategoryReadAdapter,
      );
      expect(moduleRef.get(OfferCatalogueReadPort)).toBeInstanceOf(
        MongoOfferCatalogueReadAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
