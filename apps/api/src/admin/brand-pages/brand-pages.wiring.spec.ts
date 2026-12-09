import { readFileSync } from 'node:fs';
import path from 'node:path';

import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Brand } from 'src/brand/schemas/brand.schema';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  BRAND_PAGES_PORT_PROVIDER,
  MongoBrandPagesAdapter,
} from './brand-pages.mongo.adapter';
import { BrandPagesPort } from './brand-pages.port';
import { PostgresBrandPagesAdapter } from './brand-pages.postgres.adapter';
import { ADAPTER_CASES } from './testing/brand-pages-adapter-calls';
import { FakeBrandPagesStore } from './testing/fake-brand-pages-models';

/**
 * #6402 Part 40a: the wiring of `BrandPagesPort`. Nest builds the adapter
 * from its provider, each of the four model tokens answered by its own
 * stand-in (the fake store's four models, which name themselves in its log),
 * so an adapter whose `@InjectModel` tokens are crossed reaches the wrong
 * model and fails here: every method must reach exactly the models its calls
 * name, and no other.
 */
describe('BrandPagesPort wiring (#6402 Part 40a)', () => {
  let store: FakeBrandPagesStore;
  let port: BrandPagesPort;

  beforeEach(async () => {
    store = FakeBrandPagesStore.working();
    const moduleRef = await Test.createTestingModule({
      providers: [
        BRAND_PAGES_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: store.offerModel },
        { provide: getModelToken(Brand.name), useValue: store.brandModel },
        { provide: getModelToken(Coupon.name), useValue: store.couponModel },
        {
          provide: getModelToken(FeeRate.name),
          useValue: store.feeRateModel,
        },
      ],
    }).compile();
    port = moduleRef.get(BrandPagesPort);
  });

  it('provides the MongoDB adapter for the port by default', () => {
    expect(port).toBeInstanceOf(MongoBrandPagesAdapter);
    expect(BRAND_PAGES_PORT_PROVIDER).toMatchObject({
      provide: BrandPagesPort,
      useFactory: expect.any(Function),
    });
  });

  describe('DATA_STORE=postgres switching', () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;

    afterEach(() => {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    });

    it('provides PostgresBrandPagesAdapter when DATA_STORE=postgres and pool is present', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      const pgRef = await Test.createTestingModule({
        providers: [
          BRAND_PAGES_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(pgRef.get(BrandPagesPort)).toBeInstanceOf(
        PostgresBrandPagesAdapter,
      );
    });

    it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      await expect(
        Test.createTestingModule({
          providers: [BRAND_PAGES_PORT_PROVIDER],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  });

  it("lists admin/brand-pages on the data-access layer's lint list", () => {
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
    expect(entries).toContain('admin/brand-pages');
  });

  it.each(ADAPTER_CASES.map((c) => [c.name, c] as const))(
    '%s reaches the models its calls name, and no other',
    async (_name, c) => {
      if (c.inRun) {
        await new MongoTransactionAdapter(store.connection as never).run((tx) =>
          c.run(port, tx).then(() => undefined),
        );
      } else {
        await c.run(port, null);
      }

      const reached = [...new Set(store.calls.map((call) => call.model))];
      const named = [...new Set(c.calls().map((call) => call.model))];
      expect(reached.sort()).toEqual(named.sort());
      expect(reached.length).toBeGreaterThan(0);
    },
  );
});
