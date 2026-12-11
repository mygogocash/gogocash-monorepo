import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { FeaturedSearchTerm } from 'src/admin/search/schemas/featured-term.schema';
import { SearchBlacklist } from 'src/admin/search/schemas/blacklist.schema';
import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { BrandReadPort } from 'src/brand/brand-read.port';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { OfferModule } from './offer.module';
import {
  MongoOfferDeleteAdapter,
  OFFER_DELETE_PORT_PROVIDER,
} from './offer-delete.mongo.adapter';
import { OfferDeletePort } from './offer-delete.port';
import { PostgresOfferDeleteAdapter } from './offer-delete.postgres.adapter';
import {
  MongoOfferFavoriteAdapter,
  OFFER_FAVORITE_PORT_PROVIDER,
} from './offer-favorite.mongo.adapter';
import { OfferFavoritePort } from './offer-favorite.port';
import { PostgresOfferFavoriteAdapter } from './offer-favorite.postgres.adapter';
import {
  MongoOfferPublicCmsReadAdapter,
  OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
} from './offer-public-cms-read.mongo.adapter';
import { OfferPublicCmsReadPort } from './offer-public-cms-read.port';
import { PostgresOfferPublicCmsReadAdapter } from './offer-public-cms-read.postgres.adapter';
import {
  MongoOfferSearchCatalogueReadAdapter,
  OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
} from './offer-search-catalogue-read.mongo.adapter';
import { OfferSearchCatalogueReadPort } from './offer-search-catalogue-read.port';
import { PostgresOfferSearchCatalogueReadAdapter } from './offer-search-catalogue-read.postgres.adapter';
import { ALL_BRAND_BANNER_MODEL, Banner } from './schemas/banner.schema';
import { FavoriteOffer } from './schemas/favorite-offer.schema';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import { MissionOrder } from './schemas/missing-order.schema';
import { Offer } from './schemas/offer.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';

const PORTS = [
  {
    name: 'OfferFavoritePort',
    token: OfferFavoritePort,
    provider: OFFER_FAVORITE_PORT_PROVIDER,
    mongoAdapter: MongoOfferFavoriteAdapter,
    pgAdapter: PostgresOfferFavoriteAdapter,
  },
  {
    name: 'OfferSearchCatalogueReadPort',
    token: OfferSearchCatalogueReadPort,
    provider: OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
    mongoAdapter: MongoOfferSearchCatalogueReadAdapter,
    pgAdapter: PostgresOfferSearchCatalogueReadAdapter,
  },
  {
    name: 'OfferPublicCmsReadPort',
    token: OfferPublicCmsReadPort,
    provider: OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
    mongoAdapter: MongoOfferPublicCmsReadAdapter,
    pgAdapter: PostgresOfferPublicCmsReadAdapter,
  },
  {
    name: 'OfferDeletePort',
    token: OfferDeletePort,
    provider: OFFER_DELETE_PORT_PROVIDER,
    mongoAdapter: MongoOfferDeleteAdapter,
    pgAdapter: PostgresOfferDeleteAdapter,
  },
] as const;

const MONGO_DEPENDENCY_TOKENS = [
  getModelToken(FavoriteOffer.name),
  getModelToken(Offer.name),
  getModelToken(SearchBlacklist.name),
  getModelToken(SearchBoostRule.name),
  getModelToken(FeaturedSearchTerm.name),
  getModelToken(Banner.name),
  getModelToken(ALL_BRAND_BANNER_MODEL),
  getModelToken(TopBrandConfig.name),
  getModelToken(LandingRailConfig.name),
  getModelToken(Conversion.name),
  getModelToken(SPECIFIC_PAGE_BANNER_MODEL),
  getModelToken(TrackingTap.name),
  getModelToken(Deeplink.name),
  getModelToken(MissionOrder.name),
  BrandReadPort,
] as const;

describe('Wave 3D-4a OfferModule Postgres wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) {
      delete process.env.DATA_STORE;
    } else {
      process.env.DATA_STORE = originalDataStore;
    }
    if (originalPostgresUrl === undefined) {
      delete process.env.POSTGRES_URL;
    } else {
      process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });

  it('imports DataAccessModule and registers all four Wave 3D-4a providers in OfferModule', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, OfferModule) as
        unknown[] | undefined) ?? [];
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OfferModule) as
        unknown[] | undefined) ?? [];

    expect(imports).toContain(DataAccessModule);
    for (const entry of PORTS) {
      expect(providers).toContain(entry.provider);
    }
  });

  it('defaults to Mongo adapters when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_FAVORITE_PORT_PROVIDER,
        OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
        OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
        OFFER_DELETE_PORT_PROVIDER,
        ...MONGO_DEPENDENCY_TOKENS.map((token) => ({
          provide: token,
          useValue: {},
        })),
      ],
    }).compile();

    try {
      for (const entry of PORTS) {
        expect(moduleRef.get(entry.token)).toBeInstanceOf(entry.mongoAdapter);
      }
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves all four Postgres adapters when DATA_STORE=postgres with zero Mongoose models registered', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    const fakePool = { query: jest.fn() } as unknown as Pool;

    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_FAVORITE_PORT_PROVIDER,
        OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER,
        OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
        OFFER_DELETE_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    try {
      for (const entry of PORTS) {
        expect(moduleRef.get(entry.token)).toBeInstanceOf(entry.pgAdapter);
      }
    } finally {
      await moduleRef.close();
    }
  });

  it.each(PORTS)(
    '$name fails closed with POSTGRES_POOL_MISSING_MESSAGE when DATA_STORE=postgres and POSTGRES_POOL is missing',
    async ({ provider }) => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
      await expect(
        Test.createTestingModule({
          providers: [provider],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );
});
