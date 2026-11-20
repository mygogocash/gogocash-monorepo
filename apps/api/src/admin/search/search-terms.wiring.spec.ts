import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Offer } from 'src/offer/schemas/offer.schema';

import { AdminModule } from '../admin.module';
import { AdminActivityService } from '../activity/admin-activity.service';
import { SearchBlacklist } from './schemas/blacklist.schema';
import { SearchBoostRule } from './schemas/boost-rule.schema';
import { FeaturedSearchTerm } from './schemas/featured-term.schema';
import {
  MongoSearchTermsAdapter,
  SEARCH_TERMS_PORT_PROVIDER,
} from './search-terms.mongo.adapter';
import { SearchTermsPort } from './search-terms.port';
import { SearchService } from './search.service';
import { FakeTermsStore } from './testing/fake-search-terms-store';

/**
 * #6402 Part 25a: the search terms port is wired as production wires it.
 * `AdminModule` lists the provider, the service takes the port first and no
 * longer injects the featured term or blacklist model, and the adapter gets
 * the model of its own token: each token has its own stand-in, which logs its
 * own model's name, so a crossed `@InjectModel` sends a call to the other
 * model and fails here.
 */
async function wired() {
  const store = new FakeTermsStore();
  const moduleRef = await Test.createTestingModule({
    providers: [
      SEARCH_TERMS_PORT_PROVIDER,
      {
        provide: getModelToken(FeaturedSearchTerm.name),
        useValue: store.featuredModel,
      },
      {
        provide: getModelToken(SearchBlacklist.name),
        useValue: store.blacklistModel,
      },
    ],
  }).compile();
  return { port: moduleRef.get(SearchTermsPort), store };
}

const ID = '6425c3000000000000000001';

describe("the search terms port's wiring (#6402 Part 25a)", () => {
  it('lists the service and the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(SearchService);
    expect(providers).toContain(SEARCH_TERMS_PORT_PROVIDER);
  });

  it('gives the service the port first, and no featured term or blacklist model', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      SearchService,
    ) as unknown[];
    expect(params).toEqual([
      SearchTermsPort,
      expect.any(Function),
      expect.any(Function),
      AdminActivityService,
    ]);
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, SearchService) ??
        []) as Array<{ index: number; param: unknown }>
    )
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.param);
    // The two models Part 25b moves.
    expect(declared).toEqual([
      getModelToken(SearchBoostRule.name),
      getModelToken(Offer.name),
    ]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoSearchTermsAdapter);
  });

  it.each([
    [
      'listFeaturedTerms',
      (port: SearchTermsPort) => port.listFeaturedTerms(),
      'FeaturedSearchTerm',
    ],
    [
      'addFeaturedTerm',
      (port: SearchTermsPort) => port.addFeaturedTerm({ term: 'synthetic' }),
      'FeaturedSearchTerm',
    ],
    [
      'featuredTerm',
      (port: SearchTermsPort) => port.featuredTerm(ID),
      'FeaturedSearchTerm',
    ],
    [
      'updateFeaturedTerm',
      (port: SearchTermsPort) => port.updateFeaturedTerm(ID, {}),
      'FeaturedSearchTerm',
    ],
    [
      'deleteFeaturedTerm',
      (port: SearchTermsPort) => port.deleteFeaturedTerm(ID),
      'FeaturedSearchTerm',
    ],
    [
      'reorderFeaturedTerms',
      (port: SearchTermsPort) => port.reorderFeaturedTerms([ID]),
      'FeaturedSearchTerm',
    ],
    [
      'listBlacklist',
      (port: SearchTermsPort) => port.listBlacklist(),
      'SearchBlacklist',
    ],
    [
      'addBlacklistEntry',
      (port: SearchTermsPort) => port.addBlacklistEntry({ term: 'synthetic' }),
      'SearchBlacklist',
    ],
    [
      'blacklistEntry',
      (port: SearchTermsPort) => port.blacklistEntry(ID),
      'SearchBlacklist',
    ],
    [
      'deleteBlacklistEntry',
      (port: SearchTermsPort) => port.deleteBlacklistEntry(ID),
      'SearchBlacklist',
    ],
    [
      'importBlacklist',
      (port: SearchTermsPort) =>
        port.importBlacklist(['synthetic'], 'bulk import'),
      'SearchBlacklist',
    ],
  ])('%s reaches only its own model', async (_name, call, model) => {
    const { port, store } = await wired();
    await call(port);
    expect(store.calls.map((entry) => entry.model)).toEqual([model]);
  });
});
