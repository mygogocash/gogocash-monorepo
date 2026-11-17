import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { OfferModule } from './offer.module';
import { Offer } from './schemas/offer.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';
import {
  MongoTopBrandMembershipAdapter,
  TOP_BRAND_MEMBERSHIP_PORT_PROVIDER,
} from './top-brand-membership.mongo.adapter';
import { TopBrandMembershipPort } from './top-brand-membership.port';

/**
 * #6463 Part 6: the offer module provides `TopBrandMembershipPort` on MongoDB
 * and exports it, for `AdminService` to take once #6402 moves it off the
 * model-first bridge. CI boots no Nest app against a database, so the wiring
 * is pinned here by metadata and by a small compiled module; the recorded
 * route specs compile the real `OfferModule` on a real MongoDB.
 */
describe('TopBrandMembershipPort wiring (#6463 Part 6)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('lists the Mongo adapter as the port provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      TOP_BRAND_MEMBERSHIP_PORT_PROVIDER,
    );
    expect(TOP_BRAND_MEMBERSHIP_PORT_PROVIDER).toEqual({
      provide: TopBrandMembershipPort,
      useClass: MongoTopBrandMembershipAdapter,
    });
  });

  it('exports the port so another module can inject it', () => {
    expect(metadata(MODULE_METADATA.EXPORTS)).toContain(TopBrandMembershipPort);
  });

  it('registers both models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(TopBrandConfig.name));
    expect(tokens).toContain(getModelToken(Offer.name));
  });

  it('resolves the port to the Mongo adapter from the two model tokens, without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        TOP_BRAND_MEMBERSHIP_PORT_PROVIDER,
        { provide: getModelToken(TopBrandConfig.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(TopBrandMembershipPort)).toBeInstanceOf(
        MongoTopBrandMembershipAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
