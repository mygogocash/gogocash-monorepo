import { readFileSync } from 'node:fs';
import path from 'node:path';

import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Offer } from 'src/offer/schemas/offer.schema';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { AdminModule } from '../admin.module';
import { SearchBoostRule } from './schemas/boost-rule.schema';
import {
  MongoSearchRulesAdapter,
  SEARCH_RULES_PORT_PROVIDER,
} from './search-rules.mongo.adapter';
import { SearchRulesPort } from './search-rules.port';
import { PostgresSearchRulesAdapter } from './search-rules.postgres.adapter';
import { SearchService } from './search.service';
import { FakeRulesStore } from './testing/fake-search-rules-store';

/**
 * #6402 Part 25b: the search rules port is wired as production wires it.
 * `AdminModule` lists the provider (the service's constructor is pinned in
 * `search-terms.wiring.spec.ts`), and the adapter gets the model of its own
 * token: each token has its own stand-in, which logs its own model's name,
 * so a crossed `@InjectModel` sends a call to the other model and fails here.
 */
async function wired() {
  const store = new FakeRulesStore();
  const moduleRef = await Test.createTestingModule({
    providers: [
      SEARCH_RULES_PORT_PROVIDER,
      {
        provide: getModelToken(SearchBoostRule.name),
        useValue: store.ruleModel,
      },
      { provide: getModelToken(Offer.name), useValue: store.offerModel },
    ],
  }).compile();
  return { port: moduleRef.get(SearchRulesPort), store };
}

const ID = '6425f7000000000000000001';

describe("the search rules port's wiring (#6402 Part 25b)", () => {
  it('lists the service and the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(SearchService);
    expect(providers).toContain(SEARCH_RULES_PORT_PROVIDER);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into the service again fails `lint:ci`. Read as the stage-1 audit reads
   * the list (`audit/stage-1-modules.ts`).
   */
  it("lists admin/search on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/search');
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoSearchRulesAdapter);
  });

  it('switches to PostgresSearchRulesAdapter when DATA_STORE=postgres and fails closed without pool', async () => {
    const savedDataStore = process.env.DATA_STORE;
    const savedPostgresUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/db?sslmode=require';
      const pgModule = await Test.createTestingModule({
        providers: [
          SEARCH_RULES_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(pgModule.get(SearchRulesPort)).toBeInstanceOf(
        PostgresSearchRulesAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            SEARCH_RULES_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (savedDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedDataStore;
      if (savedPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedPostgresUrl;
    }
  });

  it.each([
    [
      'listRules',
      (port: SearchRulesPort) => port.listRules(),
      'SearchBoostRule',
    ],
    [
      'activeRules',
      (port: SearchRulesPort) => port.activeRules(),
      'SearchBoostRule',
    ],
    [
      'listBoostRules',
      (port: SearchRulesPort) => port.listBoostRules(),
      'SearchBoostRule',
    ],
    ['rule', (port: SearchRulesPort) => port.rule(ID), 'SearchBoostRule'],
    [
      'ruleOfferId',
      (port: SearchRulesPort) => port.ruleOfferId(ID),
      'SearchBoostRule',
    ],
    [
      'addRule',
      (port: SearchRulesPort) => port.addRule({ offer_id: 'synthetic' }),
      'SearchBoostRule',
    ],
    [
      'updateRule',
      (port: SearchRulesPort) => port.updateRule(ID, {}),
      'SearchBoostRule',
    ],
    [
      'deleteRule',
      (port: SearchRulesPort) => port.deleteRule(ID),
      'SearchBoostRule',
    ],
    ['offerMarkets', (port: SearchRulesPort) => port.offerMarkets(ID), 'Offer'],
    [
      'offersWithNamesAndMarkets',
      (port: SearchRulesPort) => port.offersWithNamesAndMarkets([ID]),
      'Offer',
    ],
    ['offerNames', (port: SearchRulesPort) => port.offerNames([ID]), 'Offer'],
    [
      'offerMarketsOf',
      (port: SearchRulesPort) => port.offerMarketsOf([ID]),
      'Offer',
    ],
  ])('%s reaches only its own model', async (_name, call, model) => {
    const { port, store } = await wired();
    await call(port);
    expect(store.calls.map((entry) => entry.model)).toEqual([model]);
  });
});
