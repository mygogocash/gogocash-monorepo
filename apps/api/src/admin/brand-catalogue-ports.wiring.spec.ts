import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { Brand } from 'src/brand/schemas/brand.schema';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { OptimiseService } from 'src/optimise/optimise.service';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminModule } from './admin.module';
import { AffiliateCatalogAdminService } from './affiliate-catalog/affiliate-catalog-admin.service';
import {
  AFFILIATE_CATALOG_PORT_PROVIDER,
  MongoAffiliateCatalogAdapter,
} from './affiliate-catalog/affiliate-catalog.mongo.adapter';
import { AffiliateCatalogPort } from './affiliate-catalog/affiliate-catalog.port';
import { PostgresAffiliateCatalogAdapter } from './affiliate-catalog/affiliate-catalog.postgres.adapter';
import {
  BRAND_MATCH_PORT_PROVIDER,
  MongoBrandMatchAdapter,
} from './brand-match/brand-match.mongo.adapter';
import { BrandMatchPort } from './brand-match/brand-match.port';
import { BrandMatchService } from './brand-match/brand-match.service';
import {
  COMMISSION_MANAGEMENT_PORT_PROVIDER,
  MongoCommissionManagementAdapter,
} from './commission-management/commission-management.mongo.adapter';
import { CommissionManagementPort } from './commission-management/commission-management.port';
import { PostgresCommissionManagementAdapter } from './commission-management/commission-management.postgres.adapter';
import { CommissionManagementService } from './commission-management/commission-management.service';
import {
  FIND_CAMPAIGN_PORT_PROVIDER,
  MongoFindCampaignAdapter,
} from './find-campaign/find-campaign.mongo.adapter';
import { FindCampaignPort } from './find-campaign/find-campaign.port';
import { FindCampaignService } from './find-campaign/find-campaign.service';
import { fakeCatalogueModels } from './testing/fake-catalogue-models';

/**
 * #6402 Part 41: the brand match, Find a campaign, catalogue coverage and
 * commission management ports are wired as production wires them.
 * `AdminModule` lists each provider; each service takes its port first and
 * injects no model; each adapter declares exactly its own model tokens and,
 * built by Nest with a stand-in of its own per token, sends each call to the
 * model of that token. A crossed or doubled `@InjectModel` fails here.
 */
const tokensOf = (target: object, key: string) =>
  (
    (Reflect.getMetadata(key, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.param);

async function wired() {
  const models = fakeCatalogueModels();
  const moduleRef = await Test.createTestingModule({
    providers: [
      BRAND_MATCH_PORT_PROVIDER,
      FIND_CAMPAIGN_PORT_PROVIDER,
      AFFILIATE_CATALOG_PORT_PROVIDER,
      COMMISSION_MANAGEMENT_PORT_PROVIDER,
      { provide: getModelToken(Offer.name), useValue: models.offers },
      { provide: getModelToken(Brand.name), useValue: models.brands },
      { provide: getModelToken(FeeRate.name), useValue: models.feeRates },
    ],
  }).compile();
  return { moduleRef, models };
}

/** The models each call reached, in order. */
const reached = (models: ReturnType<typeof fakeCatalogueModels>) =>
  models.calls.map((call) => call.model);

describe('the brand and catalogue ports wiring (#6402 Part 41)', () => {
  const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';
  const saved = process.env[SWITCH];
  afterEach(() => {
    if (saved === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = saved;
  });

  it('lists each service and its port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as unknown[];
    for (const provider of [
      BrandMatchService,
      BRAND_MATCH_PORT_PROVIDER,
      FindCampaignService,
      FIND_CAMPAIGN_PORT_PROVIDER,
      AffiliateCatalogAdminService,
      AFFILIATE_CATALOG_PORT_PROVIDER,
      CommissionManagementService,
      COMMISSION_MANAGEMENT_PORT_PROVIDER,
    ]) {
      expect(providers).toContain(provider);
    }
  });

  it.each([
    [BrandMatchService, BrandMatchPort, [BrandMatchPort]],
    [
      FindCampaignService,
      FindCampaignPort,
      [FindCampaignPort, OptimiseService],
    ],
    [
      AffiliateCatalogAdminService,
      AffiliateCatalogPort,
      [
        AffiliateCatalogPort,
        AffiliateProviderRegistry,
        OfferPendingReviewAlertService,
      ],
    ],
    [
      CommissionManagementService,
      CommissionManagementPort,
      [
        CommissionManagementPort,
        AffiliateProviderRegistry,
        AdminActivityService,
      ],
    ],
  ] as const)(
    '%p takes its port first and injects no model',
    (service, port, params) => {
      expect(Reflect.getMetadata('design:paramtypes', service)).toEqual(params);
      expect(
        (Reflect.getMetadata('design:paramtypes', service) as unknown[])[0],
      ).toBe(port);
      expect(tokensOf(service, SELF_DECLARED_DEPS_METADATA)).toEqual([]);
    },
  );

  it.each([
    [MongoBrandMatchAdapter, [Offer.name, Brand.name]],
    [MongoFindCampaignAdapter, [Offer.name, Brand.name]],
    [MongoAffiliateCatalogAdapter, [Offer.name]],
    [MongoCommissionManagementAdapter, [Offer.name, FeeRate.name]],
  ] as const)(
    '%p declares exactly its own model tokens, in order',
    (adapter, names) => {
      expect(tokensOf(adapter, SELF_DECLARED_DEPS_METADATA)).toEqual(
        names.map((name) => getModelToken(name)),
      );
    },
  );

  it('keeps the Fee Structure model optional on the commission adapter, as it was on the service', () => {
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        MongoCommissionManagementAdapter,
      ),
    ).toEqual([1]);
  });

  /**
   * The four folders are on the data-access layer's lint list, so a model
   * injected into a service again fails `lint:ci`. Read as the stage-1 audit
   * reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists the four folders on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toEqual(
      expect.arrayContaining([
        'admin/brand-match',
        'admin/find-campaign',
        'admin/affiliate-catalog',
        'admin/commission-management',
      ]),
    );
  });

  it('provides each port by its MongoDB adapter', async () => {
    const { moduleRef } = await wired();
    expect(moduleRef.get(BrandMatchPort)).toBeInstanceOf(
      MongoBrandMatchAdapter,
    );
    expect(moduleRef.get(FindCampaignPort)).toBeInstanceOf(
      MongoFindCampaignAdapter,
    );
    expect(moduleRef.get(AffiliateCatalogPort)).toBeInstanceOf(
      MongoAffiliateCatalogAdapter,
    );
    expect(moduleRef.get(CommissionManagementPort)).toBeInstanceOf(
      MongoCommissionManagementAdapter,
    );
  });

  it('switches AffiliateCatalogPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildCatalog = (poolValue?: Pool | null) =>
      Test.createTestingModule({
        providers: [
          AFFILIATE_CATALOG_PORT_PROVIDER,
          ...(poolValue === undefined
            ? []
            : [{ provide: POSTGRES_POOL, useValue: poolValue }]),
          { provide: getModelToken(Offer.name), useValue: {} },
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await buildCatalog(null);
      expect(mongoRef.get(AffiliateCatalogPort)).toBeInstanceOf(
        MongoAffiliateCatalogAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      const pgRef = await buildCatalog(fakePool);
      expect(pgRef.get(AffiliateCatalogPort)).toBeInstanceOf(
        PostgresAffiliateCatalogAdapter,
      );

      await expect(buildCatalog(undefined)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
      await expect(buildCatalog(null)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });

  it.each([
    [
      'brand match: the campaign',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref.get(BrandMatchPort).findCampaignRows('involve', 1),
      ['Offer'],
    ],
    [
      'brand match: the brand names',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref.get(BrandMatchPort).findBrandsByName('synthetic alpha'),
      ['Brand', 'Brand'],
    ],
    [
      'brand match: the programmes',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref.get(BrandMatchPort).findProgrammesOfBrands([]),
      ['Offer'],
    ],
    [
      'Find: the partner rows',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref.get(FindCampaignPort).findPartnerRows('involve'),
      ['Offer'],
    ],
    [
      'Find: the manual holders',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref
          .get(FindCampaignPort)
          .findManualHolders('https://shop.example.invalid/x'),
      ['Offer'],
    ],
    [
      'Find: the brand',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref.get(FindCampaignPort).findBrand('640241040000000000000001'),
      ['Brand'],
    ],
    [
      'the catalogue coverage',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref.get(AffiliateCatalogPort).coverageBySource(),
      ['Offer'],
    ],
    [
      'commission: the brand list',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref.get(CommissionManagementPort).findBrandRows(null, 'all'),
      ['Offer'],
    ],
    [
      'commission: the programme',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref
          .get(CommissionManagementPort)
          .findProgramme('640241060000000000000001'),
      ['Offer'],
    ],
    [
      'commission: Save link',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref
          .get(CommissionManagementPort)
          .saveAppLink('640241060000000000000001', 'x'),
      ['Offer'],
    ],
    [
      'commission: Fee Structure',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref.get(CommissionManagementPort).manualFeePercent(),
      ['FeeRate'],
    ],
    [
      'commission: the read before the write',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref
          .get(CommissionManagementPort)
          .manualFeeBefore('640241060000000000000001', 30),
      ['Offer'],
    ],
    [
      'commission: the partner refresh',
      (ref: Awaited<ReturnType<typeof wired>>['moduleRef']) =>
        ref
          .get(CommissionManagementPort)
          .savePartnerRefresh('640241060000000000000001', { max_cap: 1 }),
      ['Offer'],
    ],
  ] as const)('sends %s to its own model', async (_name, call, models) => {
    process.env[SWITCH] = '1';
    const built = await wired();
    await call(built.moduleRef);
    expect(reached(built.models)).toEqual(models);
  });

  describe('CommissionManagementPort DATA_STORE=postgres switching', () => {
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;

    afterEach(() => {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    });

    it('resolves PostgresCommissionManagementAdapter when DATA_STORE=postgres and pool is present', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      const moduleRef = await Test.createTestingModule({
        providers: [
          COMMISSION_MANAGEMENT_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(moduleRef.get(CommissionManagementPort)).toBeInstanceOf(
        PostgresCommissionManagementAdapter,
      );
    });

    it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      await expect(
        Test.createTestingModule({
          providers: [COMMISSION_MANAGEMENT_PORT_PROVIDER],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    });
  });
});
