import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';

import { AttributionEvent } from './schemas/attribution-event.schema';
import { SponsorAccount } from './schemas/sponsor-account.schema';
import { SponsorCampaign } from './schemas/sponsor-campaign.schema';
import { SponsorInvoice } from './schemas/sponsor-invoice.schema';
import { SponsorLink } from './schemas/sponsor-link.schema';
import { SponsoredMission } from './schemas/sponsored-mission.schema';
import { MongoSponsorAdminAdapter } from './sponsor-admin.mongo.adapter';
import { SponsorAdminPort } from './sponsor-admin.port';
import { PostgresSponsorAdminAdapter } from './sponsor-admin.postgres.adapter';
import { SponsorAttributionModule } from './sponsor-attribution.module';
import { MongoSponsorAttributionAdapter } from './sponsor-attribution.mongo.adapter';
import { SponsorAttributionPort } from './sponsor-attribution.port';
import { PostgresSponsorAttributionAdapter } from './sponsor-attribution.postgres.adapter';
import { MongoSponsorGoAdapter } from './sponsor-go.mongo.adapter';
import { SponsorGoPort } from './sponsor-go.port';
import { PostgresSponsorGoAdapter } from './sponsor-go.postgres.adapter';
import { SponsorMissionsController } from './sponsor-missions.controller';
import { MongoSponsorPartnerEventsAdapter } from './sponsor-partner-events.mongo.adapter';
import { SponsorPartnerEventsPort } from './sponsor-partner-events.port';
import { PostgresSponsorPartnerEventsAdapter } from './sponsor-partner-events.postgres.adapter';
import { SponsorAdminController } from './sponsor.admin.controller';
import { SponsorModule } from './sponsor.module';
import { SponsorService } from './sponsor.service';

/**
 * #6397 Part 5 + store-port wiring: SponsorModule and SponsorAttributionModule
 * provide MongoDB adapters by default and switch to Postgres adapters when
 * DATA_STORE=postgres via createStorePortProvider.
 */
describe('SponsorModule wiring (#6397 Part 5)', () => {
  const originalStore = process.env.DATA_STORE;
  const originalUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalStore;
    if (originalUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalUrl;
  });

  const providersOf = (mod: unknown): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as
      unknown[] | undefined) ?? [];
  const importsOf = (mod: unknown): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as
      unknown[] | undefined) ?? [];
  const controllers = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, SponsorModule) as
      unknown[] | undefined) ?? [];

  it('imports DataAccessModule and provides all sponsor ports and adapters', () => {
    expect(importsOf(SponsorModule)).toContain(DataAccessModule);
    expect(importsOf(SponsorAttributionModule)).toContain(DataAccessModule);

    const sponsorProviders = providersOf(SponsorModule);
    expect(sponsorProviders).toEqual(
      expect.arrayContaining([
        MongoSponsorAdminAdapter,
        MongoSponsorGoAdapter,
        MongoSponsorPartnerEventsAdapter,
        SponsorService,
      ]),
    );
    const providedTokens = sponsorProviders.map((entry) =>
      typeof entry === 'object' && entry !== null && 'provide' in entry
        ? (entry as { provide: unknown }).provide
        : entry,
    );
    expect(providedTokens).toEqual(
      expect.arrayContaining([
        SponsorAdminPort,
        SponsorGoPort,
        SponsorPartnerEventsPort,
      ]),
    );

    const attrProviders = providersOf(SponsorAttributionModule);
    expect(attrProviders).toContain(MongoSponsorAttributionAdapter);
    expect(
      attrProviders.map((entry) =>
        typeof entry === 'object' && entry !== null && 'provide' in entry
          ? (entry as { provide: unknown }).provide
          : entry,
      ),
    ).toContain(SponsorAttributionPort);
  });

  it('serves the admin routes and the live feed from the service', () => {
    expect(controllers()).toEqual(
      expect.arrayContaining([
        SponsorAdminController,
        SponsorMissionsController,
      ]),
    );
  });

  it('registers the six models the adapter injects', () => {
    const imported = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      SponsorModule,
    ) ?? []) as Array<{
      providers?: Array<{ provide?: unknown }>;
    }>;
    const tokens = imported
      .flatMap((entry) => entry?.providers ?? [])
      .map((provider) => provider?.provide);
    for (const model of [
      SponsorAccount,
      SponsorCampaign,
      SponsoredMission,
      SponsorLink,
      AttributionEvent,
      SponsorInvoice,
    ]) {
      expect(tokens).toContain(getModelToken(model.name));
    }
  });

  it('resolves ports to MongoDB adapters by default and builds SponsorService', async () => {
    delete process.env.DATA_STORE;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ...createStorePortProvider(
          SponsorAdminPort,
          MongoSponsorAdminAdapter,
          (pool) => new PostgresSponsorAdminAdapter(pool),
        ),
        ...createStorePortProvider(
          SponsorGoPort,
          MongoSponsorGoAdapter,
          (pool) => new PostgresSponsorGoAdapter(pool),
        ),
        ...createStorePortProvider(
          SponsorPartnerEventsPort,
          MongoSponsorPartnerEventsAdapter,
          (pool) => new PostgresSponsorPartnerEventsAdapter(pool),
        ),
        ...createStorePortProvider(
          SponsorAttributionPort,
          MongoSponsorAttributionAdapter,
          (pool) => new PostgresSponsorAttributionAdapter(pool),
        ),
        SponsorService,
        { provide: AdminActivityService, useValue: { append: jest.fn() } },
        ...[
          SponsorAccount,
          SponsorCampaign,
          SponsoredMission,
          SponsorLink,
          AttributionEvent,
          SponsorInvoice,
        ].map((model) => ({
          provide: getModelToken(model.name),
          useValue: {},
        })),
      ],
    }).compile();
    try {
      expect(moduleRef.get(SponsorAdminPort)).toBeInstanceOf(
        MongoSponsorAdminAdapter,
      );
      expect(moduleRef.get(SponsorGoPort)).toBeInstanceOf(
        MongoSponsorGoAdapter,
      );
      expect(moduleRef.get(SponsorPartnerEventsPort)).toBeInstanceOf(
        MongoSponsorPartnerEventsAdapter,
      );
      expect(moduleRef.get(SponsorAttributionPort)).toBeInstanceOf(
        MongoSponsorAttributionAdapter,
      );
      expect(moduleRef.get(SponsorService)).toBeInstanceOf(SponsorService);
    } finally {
      await moduleRef.close();
    }
  });

  it('resolves ports to Postgres adapters when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=require';
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
    } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: fakePool },
        ...createStorePortProvider(
          SponsorAdminPort,
          MongoSponsorAdminAdapter,
          (pool) => new PostgresSponsorAdminAdapter(pool),
        ),
        ...createStorePortProvider(
          SponsorGoPort,
          MongoSponsorGoAdapter,
          (pool) => new PostgresSponsorGoAdapter(pool),
        ),
        ...createStorePortProvider(
          SponsorPartnerEventsPort,
          MongoSponsorPartnerEventsAdapter,
          (pool) => new PostgresSponsorPartnerEventsAdapter(pool),
        ),
        ...createStorePortProvider(
          SponsorAttributionPort,
          MongoSponsorAttributionAdapter,
          (pool) => new PostgresSponsorAttributionAdapter(pool),
        ),
        ...[
          SponsorAccount,
          SponsorCampaign,
          SponsoredMission,
          SponsorLink,
          AttributionEvent,
          SponsorInvoice,
        ].map((model) => ({
          provide: getModelToken(model.name),
          useValue: {},
        })),
      ],
    }).compile();
    try {
      expect(moduleRef.get(SponsorAdminPort)).toBeInstanceOf(
        PostgresSponsorAdminAdapter,
      );
      expect(moduleRef.get(SponsorGoPort)).toBeInstanceOf(
        PostgresSponsorGoAdapter,
      );
      expect(moduleRef.get(SponsorPartnerEventsPort)).toBeInstanceOf(
        PostgresSponsorPartnerEventsAdapter,
      );
      expect(moduleRef.get(SponsorAttributionPort)).toBeInstanceOf(
        PostgresSponsorAttributionAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
