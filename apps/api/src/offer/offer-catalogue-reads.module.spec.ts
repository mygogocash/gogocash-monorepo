import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Quest } from 'src/point/schemas/quest.schema';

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
 *
 * #6463 Part 18: the catalogue adapter takes three models, in this order:
 * `Offer`, `Quest`, `Deeplink`. A pair of them swapped hands the adapter the
 * wrong collection and still compiles and boots, so the constructor's tokens
 * are compared as written, and the resolve test reads which stub each field
 * of the adapter holds (the lesson of #6770's review, L1).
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

  it('registers the four models the adapters inject', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Category.name));
    expect(tokens).toContain(getModelToken(Quest.name));
    expect(tokens).toContain(getModelToken(Deeplink.name));
  });

  it('injects the offers, quests and links models into the catalogue adapter in that order, each once', () => {
    const injected = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoOfferCatalogueReadAdapter,
      ) ?? []) as { index: number; param: unknown }[]
    )
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((dep) => dep.param);

    expect(injected).toEqual([
      getModelToken(Offer.name),
      getModelToken(Quest.name),
      getModelToken(Deeplink.name),
    ]);
  });

  it('resolves both ports from the module providers without a database, each catalogue model in its own field', async () => {
    const stubs = {
      offerModel: { stub: 'Offer' },
      questModel: { stub: 'Quest' },
      deeplinkModel: { stub: 'Deeplink' },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_CATEGORY_READ_PORT_PROVIDER,
        OFFER_CATALOGUE_READ_PORT_PROVIDER,
        { provide: getModelToken(Category.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: stubs.offerModel },
        { provide: getModelToken(Quest.name), useValue: stubs.questModel },
        {
          provide: getModelToken(Deeplink.name),
          useValue: stubs.deeplinkModel,
        },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferCategoryReadPort)).toBeInstanceOf(
        MongoOfferCategoryReadAdapter,
      );
      const catalogue = moduleRef.get(OfferCatalogueReadPort);
      expect(catalogue).toBeInstanceOf(MongoOfferCatalogueReadAdapter);
      const held = catalogue as unknown as Record<string, unknown>;
      for (const [field, stub] of Object.entries(stubs)) {
        expect(held[field]).toBe(stub);
      }
    } finally {
      await moduleRef.close();
    }
  });
});
