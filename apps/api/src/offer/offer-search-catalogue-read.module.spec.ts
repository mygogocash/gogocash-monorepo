import { readFileSync } from 'node:fs';
import path from 'node:path';

import 'reflect-metadata';
import {
  MODULE_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { FeaturedSearchTerm } from 'src/admin/search/schemas/featured-term.schema';
import { SearchBlacklist } from 'src/admin/search/schemas/blacklist.schema';
import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { BrandReadPort } from 'src/brand/brand-read.port';

import {
  MongoOfferSearchCatalogueReadAdapter,
  OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
} from './offer-search-catalogue-read.mongo.adapter';
import { OfferSearchCatalogueReadPort } from './offer-search-catalogue-read.port';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';

/**
 * #6463: OfferModule provides the search-catalogue read port OfferService
 * reads through. CI boots no Nest app against a database, so the wiring is
 * pinned here: a dropped provider would leave the service's port undefined.
 *
 * The adapter takes three models and the Brand read port. The three search collections hold rows of
 * nearly the same shape (a term and a flag), so a pair swapped, or one named
 * twice, hands the adapter the wrong collection and still compiles and boots.
 * The constructor's tokens are compared as written, and the resolve test
 * gives each token its own stub and reads which stub each field holds.
 */
describe('Search-catalogue read port wiring (#6463)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  /** The tokens a class asks for in its constructor, in parameter order. */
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

  /** Each field of the adapter and the model token it is given. */
  const FIELDS: Array<[string, string | typeof BrandReadPort]> = [
    ['searchBlacklistModel', getModelToken(SearchBlacklist.name)],
    ['searchBoostModel', getModelToken(SearchBoostRule.name)],
    ['featuredSearchModel', getModelToken(FeaturedSearchTerm.name)],
    ['brandRead', BrandReadPort],
  ];

  it('lists the Mongo adapter as the search-catalogue read port provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
    );
    expect(OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER).toEqual({
      provide: OfferSearchCatalogueReadPort,
      useClass: MongoOfferSearchCatalogueReadAdapter,
    });
  });

  it('registers every model the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const [, token] of FIELDS) {
      if (token !== BrandReadPort) expect(tokens).toContain(token);
    }
  });

  it('injects the three model tokens and the Brand read port in order', () => {
    expect(injectedTokensOf(MongoOfferSearchCatalogueReadAdapter)).toEqual(
      FIELDS.map(([, token]) => token),
    );
  });

  it('asks for the port by type, as a property of OfferService', () => {
    const properties = (
      (Reflect.getMetadata(PROPERTY_DEPS_METADATA, OfferService) ??
        []) as Array<{ key: string; type: unknown }>
    ).map((dep) => [dep.key, dep.type]);

    expect(properties).toContainEqual([
      'searchCatalogue',
      OfferSearchCatalogueReadPort,
    ]);
  });

  it('resolves the port from the module provider without a database, each model in its own field', async () => {
    const stubs = Object.fromEntries(
      FIELDS.map(([field]) => [field, { stub: field }]),
    );
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
        ...FIELDS.map(([field, token]) => ({
          provide: token,
          useValue: stubs[field],
        })),
      ],
    }).compile();

    try {
      const port = moduleRef.get(OfferSearchCatalogueReadPort);
      expect(port).toBeInstanceOf(MongoOfferSearchCatalogueReadAdapter);
      const held = port as unknown as Record<string, unknown>;
      for (const [field, stub] of Object.entries(stubs)) {
        expect(held[field]).toBe(stub);
      }
    } finally {
      await moduleRef.close();
    }
  });

  describe("OfferService's source", () => {
    const source = readFileSync(
      path.join(__dirname, 'offer.service.ts'),
      'utf8',
    );

    it('holds no call on the search blacklist, boost rule or featured term model', () => {
      for (const field of [
        'searchBlacklistModel',
        'searchBoostModel',
        'featuredSearchModel',
      ]) {
        expect(source).not.toMatch(new RegExp(`\\bthis\\.${field}\\b`));
      }
    });
  });
});
