import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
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
 * The tokens a class asks for in its constructor, in parameter order. Nest
 * lists them last parameter first (the parameter decorators run in that
 * order), so the list is sorted by `index`. Compared as stored, a pair that
 * was exchanged would read as the right one and the right one as wrong.
 */
const injectedTokensOf = (cls: unknown): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
      index: number;
      param: unknown;
    }[]
  )
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((dep) => dep.param);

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

  // #6463 Part 11, review L1: the adapter takes two models, the favorite model
  // first and the offer model second. Every contract builds the adapter by
  // hand, so only Nest's own injection sees a pair exchanged (X1), the
  // favorite token twice (X2) or the offer token twice (X3). This test pins
  // the tokens and the next one pins what Nest hands each field. A failure
  // prints the token it found where the other belongs.
  it('injects the FavoriteOffer model token first and the Offer model token second into the favorites adapter', () => {
    expect(injectedTokensOf(MongoOfferFavoriteAdapter)).toEqual([
      getModelToken(FavoriteOffer.name),
      getModelToken(Offer.name),
    ]);
  });

  it('resolves the port from the module provider without a database', async () => {
    // One stub per model name, so a field that receives the wrong model (or
    // the same one as the other field) can be told apart.
    const favoriteStub = { __model: FavoriteOffer.name };
    const offerStub = { __model: Offer.name };
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_FAVORITE_PORT_PROVIDER,
        { provide: getModelToken(FavoriteOffer.name), useValue: favoriteStub },
        { provide: getModelToken(Offer.name), useValue: offerStub },
      ],
    }).compile();

    try {
      const port = moduleRef.get(OfferFavoritePort);
      expect(port).toBeInstanceOf(MongoOfferFavoriteAdapter);
      // Not exchanged, and not one model twice: each field holds its own stub.
      const held = port as unknown as {
        favoriteOfferModel?: unknown;
        offerModel?: unknown;
      };
      expect(held.favoriteOfferModel).toBe(favoriteStub);
      expect(held.offerModel).toBe(offerStub);
    } finally {
      await moduleRef.close();
    }
  });
});
