import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';

import { AttributionEvent } from './schemas/attribution-event.schema';
import { SponsorAccount } from './schemas/sponsor-account.schema';
import { SponsorCampaign } from './schemas/sponsor-campaign.schema';
import { SponsorInvoice } from './schemas/sponsor-invoice.schema';
import { SponsorLink } from './schemas/sponsor-link.schema';
import { SponsoredMission } from './schemas/sponsored-mission.schema';
import {
  MongoSponsorAdminAdapter,
  SPONSOR_ADMIN_PORT_PROVIDER,
} from './sponsor-admin.mongo.adapter';
import { SponsorAdminPort } from './sponsor-admin.port';
import { SponsorMissionsController } from './sponsor-missions.controller';
import { SponsorAdminController } from './sponsor.admin.controller';
import { SponsorModule } from './sponsor.module';
import { SponsorService } from './sponsor.service';

/**
 * #6397 Part 5. SponsorService no longer injects a model, so a dropped port
 * provider would leave Nest unable to build the admin routes and the live
 * feed. CI boots no Nest app and the real module needs a database, so the
 * wiring is pinned two ways: the module's own metadata names the provider,
 * the service and the two controllers, and a testing module built from the
 * module's providers resolves the service over the MongoDB adapter.
 */
describe('SponsorModule wiring (#6397 Part 5)', () => {
  const providers = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, SponsorModule) as
      unknown[] | undefined) ?? [];
  const controllers = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, SponsorModule) as
      unknown[] | undefined) ?? [];

  it('provides the sponsor admin port on MongoDB, and the service that reads it', () => {
    expect(providers()).toContain(SPONSOR_ADMIN_PORT_PROVIDER);
    expect(providers()).toContain(SponsorService);
    expect(SPONSOR_ADMIN_PORT_PROVIDER).toMatchObject({
      provide: SponsorAdminPort,
      useClass: MongoSponsorAdminAdapter,
    });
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

  it('resolves the port to the MongoDB adapter and builds the service over it, without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        SPONSOR_ADMIN_PORT_PROVIDER,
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
      expect(moduleRef.get(SponsorService)).toBeInstanceOf(SponsorService);
    } finally {
      await moduleRef.close();
    }
  });
});
