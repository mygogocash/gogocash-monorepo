import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  MongoOfferBrowseReadAdapter,
  OFFER_BROWSE_READ_PORT_PROVIDER,
} from './offer-browse-read.mongo.adapter';
import { OfferBrowseReadPort } from './offer-browse-read.port';
import { OfferModule } from './offer.module';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 10: OfferModule provides the browse read port OfferService reads
 * through. CI boots no Nest app against a database, so the wiring is pinned
 * here: a dropped provider would leave the service's port undefined.
 */
describe('Offer browse read port wiring (#6463 Part 10)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_BROWSE_READ_PORT_PROVIDER,
    );
    expect(OFFER_BROWSE_READ_PORT_PROVIDER).toEqual({
      provide: OfferBrowseReadPort,
      useClass: MongoOfferBrowseReadAdapter,
    });
  });

  it('registers the model the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
  });

  it('resolves the port from the module provider without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_BROWSE_READ_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferBrowseReadPort)).toBeInstanceOf(
        MongoOfferBrowseReadAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
