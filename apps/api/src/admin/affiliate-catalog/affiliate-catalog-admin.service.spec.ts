import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';

import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { AffiliateCatalogAdminService } from './affiliate-catalog-admin.service';
import { AFFILIATE_CATALOG_PORT_PROVIDER } from './affiliate-catalog.mongo.adapter';

describe('AffiliateCatalogAdminService', () => {
  let service: AffiliateCatalogAdminService;
  let offerModel: { aggregate: jest.Mock };
  let registry: {
    providerFor: jest.Mock;
    registeredProviders: jest.Mock;
    enabledProviders: jest.Mock;
  };
  let alerts: { sweepAndAlert: jest.Mock };

  beforeEach(async () => {
    offerModel = { aggregate: jest.fn().mockResolvedValue([]) };
    registry = {
      providerFor: jest.fn().mockReturnValue(null),
      registeredProviders: jest.fn().mockReturnValue([]),
      enabledProviders: jest.fn().mockReturnValue([]),
    };
    alerts = {
      sweepAndAlert: jest
        .fn()
        .mockResolvedValue({ alerted: 0, status: 'noop' }),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        AffiliateCatalogAdminService,
        AFFILIATE_CATALOG_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: AffiliateProviderRegistry, useValue: registry },
        { provide: OfferPendingReviewAlertService, useValue: alerts },
      ],
    }).compile();

    service = moduleRef.get(AffiliateCatalogAdminService);
  });

  it('coverage > given an empty store > then still returns involve/optimise/accesstrade/impact/manual at zero', async () => {
    registry.providerFor.mockImplementation((source: string) =>
      source === 'involve' ? { isEnabled: () => true } : null,
    );

    await expect(service.coverage()).resolves.toEqual({
      sources: [
        {
          source: 'involve',
          enabled: true,
          total: 0,
          approved: 0,
          pending_review: 0,
          rejected: 0,
          last_synced_at: null,
        },
        {
          source: 'optimise',
          enabled: false,
          total: 0,
          approved: 0,
          pending_review: 0,
          rejected: 0,
          last_synced_at: null,
        },
        {
          source: 'accesstrade',
          enabled: false,
          total: 0,
          approved: 0,
          pending_review: 0,
          rejected: 0,
          last_synced_at: null,
        },
        {
          source: 'impact',
          enabled: false,
          total: 0,
          approved: 0,
          pending_review: 0,
          rejected: 0,
          last_synced_at: null,
        },
        {
          source: 'manual',
          enabled: false,
          total: 0,
          approved: 0,
          pending_review: 0,
          rejected: 0,
          last_synced_at: null,
        },
      ],
    });
  });

  it('coverage > given pending accesstrade rows > then they count as pending_review, not customer-visible', async () => {
    offerModel.aggregate.mockResolvedValue([
      {
        _id: 'accesstrade',
        total: 3,
        approved: 0,
        pending_review: 3,
        rejected: 0,
        last_synced_at: new Date('2026-09-01T12:00:00.000Z'),
      },
    ]);
    registry.providerFor.mockImplementation((source: string) =>
      source === 'accesstrade' ? { isEnabled: () => true } : null,
    );

    const result = await service.coverage();
    const accesstrade = result.sources.find((s) => s.source === 'accesstrade');
    expect(accesstrade).toEqual({
      source: 'accesstrade',
      enabled: true,
      total: 3,
      approved: 0,
      pending_review: 3,
      rejected: 0,
      last_synced_at: '2026-09-01T12:00:00.000Z',
    });
  });

  it('coverage > given duplicate groups that map to involve > merges counts and max last_synced_at (#6844)', async () => {
    offerModel.aggregate.mockResolvedValue([
      {
        _id: 'involve',
        total: 4,
        approved: 3,
        pending_review: 1,
        rejected: 0,
        last_synced_at: new Date('2026-09-01T12:00:00.000Z'),
      },
      {
        _id: null,
        total: 2,
        approved: 1,
        pending_review: 0,
        rejected: 1,
        last_synced_at: new Date('2026-09-02T12:00:00.000Z'),
      },
    ]);

    const result = await service.coverage();
    const involve = result.sources.find((s) => s.source === 'involve');
    expect(involve).toEqual({
      source: 'involve',
      enabled: false,
      total: 6,
      approved: 4,
      pending_review: 1,
      rejected: 1,
      last_synced_at: '2026-09-02T12:00:00.000Z',
    });
  });
});
