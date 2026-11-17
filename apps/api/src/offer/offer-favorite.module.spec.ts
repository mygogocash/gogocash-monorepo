import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { UserDataModule } from 'src/user/user-data.module';

import {
  MongoOfferFavoriteAdapter,
  OFFER_FAVORITE_PORT_PROVIDER,
} from './offer-favorite.mongo.adapter';
import { OfferFavoritePort } from './offer-favorite.port';
import { OfferModule } from './offer.module';
import { FavoriteOffer } from './schemas/favorite-offer.schema';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 11: OfferModule provides the favorites port and the member read
 * port OfferService reads through. CI boots no Nest app against a database, so
 * the wiring is pinned here: a dropped provider or a dropped import would
 * leave the service's port undefined and the three member routes would fail.
 */
describe('Offer favorites and member read wiring (#6463 Part 11)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the favorites port provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_FAVORITE_PORT_PROVIDER,
    );
    expect(OFFER_FAVORITE_PORT_PROVIDER).toEqual({
      provide: OfferFavoritePort,
      useClass: MongoOfferFavoriteAdapter,
    });
  });

  it('imports UserDataModule, which provides the read port the member check uses', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(UserDataModule);
  });

  it('registers the two models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(FavoriteOffer.name));
  });

  it('resolves the port from the module provider without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_FAVORITE_PORT_PROVIDER,
        { provide: getModelToken(FavoriteOffer.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferFavoritePort)).toBeInstanceOf(
        MongoOfferFavoriteAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
